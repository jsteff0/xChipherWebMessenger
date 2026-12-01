const fs=require('node:fs/promises');const path=require('node:path');const crypto=require('node:crypto');
const version='2026.11.23';const base=`https://github.com/yt-dlp/yt-dlp/releases/download/${version}/`;
async function get(url){const r=await fetch(url,{signal:AbortSignal.timeout(300000)});if(!r.ok)throw new Error('Download HTTP '+r.status);return Buffer.from(await r.arrayBuffer());}
(async()=>{if(!['darwin','win32','linux'].includes(process.platform))throw new Error('Unsupported platform');const dir=path.join(__dirname,'../bin');await fs.mkdir(dir,{recursive:true});
 const name=process.platform==='darwin'?'yt-dlp_macos':process.platform==='win32'?'yt-dlp.exe':'yt-dlp_linux';
 const sums=(await get(base+'SHA2-256SUMS')).toString();const expected=sums.split('\n').map(x=>x.trim().split(/\s+/)).find(x=>x[1]===name)?.[0];if(!expected)throw new Error('Missing official checksum');
 const data=await get(base+name);if(crypto.createHash('sha256').update(data).digest('hex')!==expected)throw new Error('Checksum mismatch');await fs.writeFile(path.join(dir,name),data,{mode:0o755});
 for(const license of ['LICENSE','THIRD_PARTY_LICENSES.txt'])await fs.writeFile(path.join(dir,license==='LICENSE'?'LICENSE-yt-dlp':license),await get(`https://raw.githubusercontent.com/yt-dlp/yt-dlp/${version}/${license}`));
 console.log('Official yt-dlp '+version+' verified and installed for '+process.platform);
})().catch(e=>{console.error(e.message);process.exit(1);});
