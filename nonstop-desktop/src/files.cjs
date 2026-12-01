const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const dns=require('node:dns/promises');
const net=require('node:net');
const {pipeline}=require('node:stream/promises');
const {Readable,Transform}=require('node:stream');
function safePath(root,rel){if(typeof rel!=='string'||!rel||rel.includes('\\')||path.isAbsolute(rel))throw new Error('Ожидался относительный путь');const full=path.resolve(root,rel);if(!full.startsWith(path.resolve(root)+path.sep))throw new Error('Путь вне папки проектов');return full;}
async function rootedPath(root,rel){const full=safePath(root,rel);const realRoot=await fsp.realpath(root);let cursor=full;while(!fs.existsSync(cursor))cursor=path.dirname(cursor);const real=await fsp.realpath(cursor);if(real!==realRoot&&!real.startsWith(realRoot+path.sep))throw new Error('Символическая ссылка ведёт за пределы папки');return full;}
async function sha256(file){const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function atomicJson(file,data){await fsp.mkdir(path.dirname(file),{recursive:true});const tmp=file+'.part-'+crypto.randomUUID();await fsp.writeFile(tmp,JSON.stringify(data,null,2));await fsp.rename(tmp,file);}
function privateAddress(ip){
  if(net.isIP(ip)===6)return /^(::|fc|fd|fe80|ff)/i.test(ip)||ip.includes('ffff:');
  const p=ip.split('.').map(Number);return p[0]===0||p[0]===10||p[0]===127||p[0]>=224||(p[0]===169&&p[1]===254)||(p[0]===172&&p[1]>=16&&p[1]<=31)||(p[0]===192&&p[1]===168)||(p[0]===100&&p[1]>=64&&p[1]<=127);
}
async function publicUrl(raw,allowed,{resolve=dns.lookup}={}){const u=new URL(raw);if(u.protocol!=='https:'||u.port||u.username||u.password||!allowed.some(h=>u.hostname===h||u.hostname.endsWith('.'+h)))throw new Error('Источник не входит в разрешённые HTTPS-домены');
  const addresses=await resolve(u.hostname,{all:true});if(!addresses.length||addresses.some(a=>privateAddress(a.address)))throw new Error('Адрес источника недоступен');return u;}
async function download(url,file,allowed,signal,{fetchImpl=fetch}={}){
  // Redirects are rejected: an external source must not redirect to private networks.
  await publicUrl(url,allowed);const r=await fetchImpl(url,{redirect:'error',signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(600000)])});
  if(!r.ok||!r.body)throw new Error(`Не удалось скачать аудио: HTTP ${r.status}`);
  if(Number(r.headers.get('content-length'))>536870912)throw new Error('Файл больше 512 МБ');
  const type=r.headers.get('content-type')||'';if(/text\/html|application\/json/.test(type))throw new Error('Ссылка ведёт на страницу, а не аудиофайл');
  await fsp.mkdir(path.dirname(file),{recursive:true});let size=0;const limit=new Transform({transform(chunk,_,cb){size+=chunk.length;cb(size>536870912?new Error('Файл больше 512 МБ'):null,chunk);}});
  const tmp=file+'.part-'+crypto.randomUUID();try{await pipeline(Readable.fromWeb(r.body),limit,fs.createWriteStream(tmp,{flags:'wx'}),{signal});if(!size)throw new Error('Пустой аудиофайл');await fsp.rename(tmp,file);}catch(e){await fsp.rm(tmp,{force:true});throw e;}return {sha256:await sha256(file),bytes:size};
}
async function verifyManifest(root,manifest){if(!Array.isArray(manifest?.files)||!manifest.files.length)throw new Error('Нет списка результатов');for(const x of manifest.files){const file=await rootedPath(root,x.path);if(!fs.existsSync(file)||await sha256(file)!==x.sha256)throw new Error('Drive ещё не синхронизировал файл или файл изменён: '+path.basename(x.path));}return true;}
module.exports={safePath,rootedPath,sha256,atomicJson,publicUrl,privateAddress,download,verifyManifest};
