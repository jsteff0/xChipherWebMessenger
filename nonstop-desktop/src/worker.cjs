const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {rootedPath,sha256,atomicJson,publicUrl,download,verifyManifest}=require('./files.cjs');
const {publishStems}=require('./projects.cjs');
const MVSEP='https://mvsep.com/api';
class MVSEPClient {
  constructor(token,{fetchImpl=fetch}={}){this.token=token;this.fetch=fetchImpl;}
  async create(file,step,signal){const data=new FormData();for(const [k,v]of Object.entries(step))if(k!=='key')data.set(k,String(v));
    data.set('api_token',this.token);data.set('audiofile',new Blob([await fs.readFile(file)]),path.basename(file));
    const r=await this.fetch(MVSEP+'/separation/create',{method:'POST',body:data,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(600000)])});
    if(!r.ok)throw new Error(`MVSEP HTTP ${r.status}. Проверь историю разделений перед повтором.`);const d=await r.json();
    if(!d.success||!d.data?.hash)throw new Error('MVSEP не подтвердил задачу. Проверь историю разделений.');return d.data.hash;}
  async status(hash,signal){const r=await this.fetch(MVSEP+'/separation/get?'+new URLSearchParams({hash}),{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:'error'});
    if(!r.ok)throw new Error(`MVSEP HTTP ${r.status}`);return r.json();}
}
const sleep=(ms,signal)=>new Promise((resolve,reject)=>{if(signal.aborted)return reject(signal.reason);const onAbort=()=>{clearTimeout(timer);reject(signal.reason);};const timer=setTimeout(()=>{signal.removeEventListener('abort',onAbort);resolve();},ms);signal.addEventListener('abort',onAbort,{once:true});});
async function mediaDownload(url,targetDir,ytDlp,signal){
  await publicUrl(url,['youtube.com','youtu.be','soundcloud.com']);
  if(!ytDlp)throw new Error('Для YouTube/SoundCloud укажи путь к yt-dlp в настройках.');
  await fs.mkdir(targetDir,{recursive:true});
  await new Promise((resolve,reject)=>{const child=spawn(ytDlp,['--ignore-config','--no-playlist','--restrict-filenames','--max-filesize','500M','--js-runtimes','node:'+process.execPath,'-f','bestaudio[ext=m4a]/bestaudio','-o',path.join(targetDir,'original.%(ext)s'),'--',url],{shell:false,signal,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:['ignore','ignore','pipe']});
    child.stderr.resume();child.on('error',()=>reject(new Error('Не удалось запустить yt-dlp')));child.on('exit',code=>code===0?resolve():reject(new Error('yt-dlp не скачал аудио. Проверь ссылку и доступ к ней.')));});
  const files=(await fs.readdir(targetDir)).filter(x=>/^original\.(m4a|mp3|wav|flac|ogg|opus|webm|aac)$/i.test(x));if(files.length!==1)throw new Error('Не найден единственный исходник');return path.join(targetDir,files[0]);
}
class Worker {
  constructor({client,root,projectRoot,workerId,token,allowedHosts=[],ytDlp='',onStatus=()=>{},mvsep,downloadImpl=download,pollMs=15000}){Object.assign(this,{client,root,projectRoot:projectRoot||path.join(root,'Projects'),workerId,token,allowedHosts,ytDlp,onStatus,mvsep:mvsep||new MVSEPClient(token),download:downloadImpl,pollMs});this.running=false;}
  async runOnce(){if(this.running)throw new Error('Обработка уже запущена');
    if(!this.root)throw new Error('Выбери папку проектов');await fs.mkdir(this.root,{recursive:true});
    this.running=true;let job,heartbeat,leaseBusy=false;const controller=new AbortController();this.controller=controller;
    try{job=await this.client.call('/claim',{worker:this.workerId});if(!job){this.onStatus('Очередь пуста');return null;}
      if(job.plan.stage!=='download'&&!this.token)throw new Error('Сначала сохрани API-ключ MVSEP в настройках');
      const auth={jobId:job.id,worker:this.workerId,fence:job.fence};
      heartbeat=setInterval(async()=>{if(leaseBusy)return;leaseBusy=true;try{await this.client.call('/heartbeat',auth);}catch{controller.abort(new Error('Потеряна связь с общей очередью'));}finally{leaseBusy=false;}},15000);
      const checkpoint=async(key,value)=>{controller.signal.throwIfAborted();await this.client.call('/checkpoint',{...auth,key,value});job.checkpoints[key]=value;};
      const attempt=`Projects/${job.track_id}/${job.id}/attempt-${job.fence}`;
      let input,meta=job.checkpoints.input;
      if(meta){input=await rootedPath(this.root,meta.path);if(await sha256(input)!==meta.sha256)throw new Error('Исходник не синхронизирован или изменён. Дождись Google Drive.');}
      else if(/^https:\/\//.test(job.source)){
        const u=new URL(job.source);const dir=await rootedPath(this.root,attempt+'/source');
        if(['youtube.com','www.youtube.com','music.youtube.com','youtu.be','soundcloud.com','www.soundcloud.com'].includes(u.hostname)) input=await mediaDownload(job.source,dir,this.ytDlp,controller.signal);
        else {const ext=path.extname(u.pathname);input=path.join(dir,'original'+(/^\.(wav|mp3|flac|m4a|ogg|opus|webm|aac)$/i.test(ext)?ext:'.audio'));await this.download(job.source,input,this.allowedHosts,controller.signal);}
        await checkpoint('input',{path:path.relative(this.root,input).split(path.sep).join('/'),sha256:await sha256(input)});
      } else {input=await rootedPath(this.root,job.source);await checkpoint('input',{path:job.source,sha256:await sha256(input)});}
      const all=[];
      if(job.plan.stage==='download')all.push({...job.checkpoints.input,bytes:(await fs.stat(input)).size,algorithm:null});
      for(const step of job.plan.steps){
        this.onStatus(`${job.track.title} · ${step.key}`);let cp=job.checkpoints[step.key];
        if(cp?.phase==='intent'&&!cp.hash)throw new Error('MVSEP мог принять запрос. Укажи hash из истории MVSEP в восстановлении задачи.');
        if(!cp){await this.client.call('/heartbeat',auth);await checkpoint(step.key,{phase:'intent'});
          const hash=await this.mvsep.create(input,step,controller.signal);await checkpoint(step.key,{phase:'submitted',hash});cp=job.checkpoints[step.key];}
        if(cp.phase==='downloaded'){await verifyManifest(this.root,{files:cp.files});all.push(...cp.files);continue;}
        let result;for(let i=0;i<2880;i++){controller.signal.throwIfAborted();const d=await this.mvsep.status(cp.hash,controller.signal);
          if(!d.success||['failed','not_found'].includes(d.status))throw new Error('MVSEP не вернул результат. Сохранённый hash можно проверить в MVSEP.');
          if(d.status==='done'){result=d;break;}await sleep(this.pollMs,controller.signal);}
        if(!result)throw new Error('Время ожидания MVSEP истекло. Hash сохранён.');
        const files=result.data?.files;if(!Array.isArray(files)||!files.length)throw new Error('Неизвестный формат ответа MVSEP: отсутствует data.files');
        const saved=[];let n=0;
        for(const f of files){const url=f.url||f.link;if(typeof url!=='string')throw new Error('Неизвестный формат файла MVSEP');const u=new URL(url);const raw=String(f.name||f.filename||path.basename(u.pathname));
          const base=raw.replace(/[^\p{L}\p{N}._ -]/gu,'_').slice(-150)||'stem.wav';const rel=`${attempt}/${step.key}/${++n}-${base}`;const file=await rootedPath(this.root,rel);
          const info=await this.download(url,file,['mvsep.com'],controller.signal);saved.push({path:rel,sha256:info.sha256,bytes:info.bytes,algorithm:step.sep_type});}
        await checkpoint(step.key,{phase:'downloaded',hash:cp.hash,files:saved});all.push(...saved);
      }
      const manifest={schemaVersion:1,jobId:job.id,trackId:job.track_id,fence:job.fence,stage:job.plan.stage||'separate',files:all,instruments:job.plan.instruments};
      await verifyManifest(this.root,manifest);if(job.plan.stage!=='download'){await this.client.call('/heartbeat',auth);manifest.project=await publishStems({root:this.root,projectRoot:this.projectRoot,job,files:all,signal:controller.signal});await checkpoint('project',manifest.project);}
      await atomicJson(await rootedPath(this.root,attempt+'/manifest.json'),manifest);
      await checkpoint('manifest',{...manifest,path:attempt+'/manifest.json'});await this.client.call('/finish',auth);this.onStatus(job.plan.stage==='download'?'Исходник скачан и проверен. Теперь можно запустить разделение.':'Готово: '+manifest.project.stems);return manifest;
    }catch(e){if(job&&!controller.signal.aborted)try{await this.client.call('/fail',{jobId:job.id,worker:this.workerId,fence:job.fence,error:e.message});}catch{}throw e;
    }finally{clearInterval(heartbeat);this.running=false;this.controller=null;}
  }
  stop(){this.controller?.abort(new Error('Обработка остановлена. Задача продолжится после освобождения блокировки.'));}
}
module.exports={Worker,MVSEPClient,mediaDownload};
