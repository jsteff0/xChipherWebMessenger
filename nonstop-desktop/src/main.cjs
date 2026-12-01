const {app,BrowserWindow,ipcMain,dialog,shell,safeStorage,clipboard}=require('electron');
const fs=require('node:fs');const fsp=require('node:fs/promises');const path=require('node:path');const crypto=require('node:crypto');const os=require('node:os');
const {createServer,Client}=require('./server.cjs');const {Worker}=require('./worker.cjs');const {Trello}=require('./trello.cjs');const {Notion,document}=require('./notion.cjs');const {schedule,models,BOARD}=require('./domain.cjs');const {rootedPath,sha256}=require('./files.cjs');const {connectGoogle,readNotices}=require('./gmail.cjs');
const progressView=process.argv.includes('--progress-view');if(progressView)app.setPath('userData',path.join(app.getPath('userData'),'ProgressViewer'));
const smoke=process.argv.includes('--smoke-test');if(smoke)app.setPath('userData',path.resolve(process.env.NONSTOP_SMOKE_DIR||'./.smoke'));
if(!app.requestSingleInstanceLock()){app.quit();}else app.whenReady().then(progressView?startProgress:start).catch(e=>{console.error(e.message);app.exit(1);});
let win,local,client,settings,secrets={},worker,lastPreview,lastPlan,loopTimer,mailTimer,mailBusy=false;
const configFile=()=>path.join(app.getPath('userData'),'settings.json'),secretFile=()=>path.join(app.getPath('userData'),'credentials.enc');
function status(message){if(win&&!win.isDestroyed())win.webContents.send('nonstop:status',String(message));}
function safeSettings(){return {...settings,local:client.url===local.url,coordinatorUrl:client.url,connected:Object.fromEntries(['mvsepToken','trelloKey','trelloToken','notionToken','coordinatorToken','googleRefreshToken'].map(k=>[k,!!secrets[k]])),instruments:Object.keys(models)};}
async function saveSecrets(patch){for(const [k,v]of Object.entries(patch))if(v!==undefined)secrets[k]=v;if(smoke)return;
  if(!safeStorage.isEncryptionAvailable())throw new Error('Системное хранилище ключей недоступно. Ключи не сохранены.');
  const tmp=secretFile()+'.tmp';await fsp.writeFile(tmp,safeStorage.encryptString(JSON.stringify(secrets)),{mode:0o600});await fsp.rename(tmp,secretFile());}
async function persistSettings(){await fsp.writeFile(configFile(),JSON.stringify(settings,null,2),{mode:0o600});}
function trello(){return new Trello({key:secrets.trelloKey,token:secrets.trelloToken,client,root:settings.root});}
async function currentPlan(options){const snapshot=await client.call('/snapshot');lastPlan=schedule(snapshot.tracks,{...(options||settings.schedule),revisions:snapshot.revisions||[]});return lastPlan;}
function setupLoops(){clearInterval(loopTimer);clearInterval(mailTimer);
  if(settings.autoWorker)loopTimer=setInterval(()=>{if(!worker?.running)runWorker(false).catch(e=>status(e.message));},10000);
  if(settings.autoGmail)mailTimer=setInterval(async()=>{if(mailBusy)return;mailBusy=true;try{const r=await readNotices(secrets,saveSecrets,client);status(`Gmail: ${r.count} уведомлений проверено`);}catch(e){status(e.message);}finally{mailBusy=false;}},300000);
}
async function runWorker(confirm=true){if(worker?.running)throw new Error('Этот компьютер уже обрабатывает песню');
  const snap=await client.call('/snapshot');const next=snap.jobs.find(j=>j.state==='queued'||j.state==='running'&&j.lease_until<=snap.serverTime);if(!next){status('Очередь пуста');return null;}
  if(confirm){const t=snap.tracks.find(t=>t.id===next.track_id);const d=await dialog.showMessageBox(win,{type:'question',message:next.plan.stage==='download'?'Скачать песню?':'Запустить разделение?',detail:`${t?.title}\n${next.plan.stage==='download'?'Будет скачан только исходник.':`Шагов MVSEP: ${next.plan.steps.length}. Сервис может списать кредиты.`}\nФайлы будут сохранены в выбранную папку проектов.`,buttons:['Запустить','Отмена'],defaultId:1,cancelId:1});if(d.response!==0)return {cancelled:true};}
  worker=new Worker({client,root:settings.root,projectRoot:settings.projectRoot,workerId:settings.workerId,token:secrets.mvsepToken,allowedHosts:settings.allowedHosts,ytDlp:settings.ytDlp,onStatus:status});
  worker.runOnce().then(async result=>{if(result&&settings.autoTrello&&secrets.trelloToken&&secrets.trelloKey){const snap=await client.call('/snapshot');const job=snap.jobs.find(j=>j.id===result.jobId);const preview=await trello().preview(result.trackId,job);await trello().apply(preview,job);}status(result?'Обработка завершена. Обнови очередь для результата.':'Очередь пуста');}).catch(e=>status(e.message));return {started:true};}
async function startProgress(){
 const arg=process.argv.find(x=>x.startsWith('--connection-profile='));if(!arg)throw new Error('Не задан файл подключения');
 const profilePath=path.resolve(arg.slice('--connection-profile='.length));if((await fsp.stat(profilePath)).size>8192)throw new Error('Неверный файл подключения');
 const profile=JSON.parse(await fsp.readFile(profilePath,'utf8'));if(typeof profile.token!=='string'||profile.token.length<32||profile.token.length>256)throw new Error('Неверный ключ подключения');
 const remote=new Client(profile.url,profile.token);await remote.call('/snapshot');
 win=new BrowserWindow({width:1060,height:940,minWidth:750,minHeight:600,backgroundColor:'#101315',title:'Nonstop2k · Прогресс разделения',webPreferences:{preload:path.join(__dirname,'progress-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
 ipcMain.handle('nonstop:progress-snapshot',async e=>{if(e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame)throw new Error('Нет доступа');try{return {ok:true,data:await remote.call('/snapshot')}}catch(error){return {ok:false,error:error.message}}});
 await win.loadFile(path.join(__dirname,'../ui/progress-window.html'));
 if(smoke){await new Promise(r=>setTimeout(r,6000));const dir=app.getPath('userData');await fsp.mkdir(dir,{recursive:true});await fsp.writeFile(path.join(dir,'ui-state.json'),JSON.stringify(await win.webContents.executeJavaScript('({body:document.body.innerText,rows:document.querySelectorAll(".stem-row").length,bars:document.querySelectorAll("progress").length,node:typeof require,writeApi:typeof window.nonstop})')));await fsp.writeFile(path.join(dir,'preview.png'),(await win.webContents.capturePage()).toPNG());app.quit();}
}
async function start(){
  const dir=app.getPath('userData');await fsp.mkdir(dir,{recursive:true});
  const bundledDownloader=path.join(__dirname,'../bin',process.platform==='win32'?'yt-dlp.exe':'yt-dlp_macos');
  settings={root:path.join(dir,'Projects'),workerId:os.hostname()+'-'+crypto.randomBytes(3).toString('hex'),allowedHosts:[],ytDlp:fs.existsSync(bundledDownloader)?bundledDownloader:'',autoWorker:false,autoGmail:false,autoTrello:true,schedule:{start:'2026-12-01',end:'2026-12-31',gymDays:[1,3,5],blocked:['2026-12-02','2026-12-09','2026-12-16'],light:['2026-12-01','2026-12-08','2026-12-15']}};
  if(fs.existsSync(configFile()))settings={...settings,...JSON.parse(await fsp.readFile(configFile(),'utf8'))};
  if(!smoke&&fs.existsSync(secretFile())){try{secrets=JSON.parse(safeStorage.decryptString(await fsp.readFile(secretFile())));}catch{dialog.showErrorBox('Ключи недоступны','Введи их заново в настройках.');}}
  const seed=JSON.parse(await fsp.readFile(path.join(__dirname,'../data/trello-snapshot.json'),'utf8'));
  // The local bearer is ephemeral. It never leaves this application process.
  const localToken=crypto.randomBytes(32).toString('hex');local=await createServer({file:path.join(dir,'queue.sqlite'),token:localToken,seed});client=new Client(local.url,localToken);local.client=client;
  const profileArg=process.argv.find(x=>x.startsWith('--connection-profile='));
  if(profileArg){
    const profilePath=path.resolve(profileArg.slice('--connection-profile='.length));
    const stat=await fsp.stat(profilePath);if(stat.size>8192)throw new Error('Файл подключения слишком большой');
    const profile=JSON.parse(await fsp.readFile(profilePath,'utf8'));
    if(typeof profile.token!=='string'||profile.token.length<32||profile.token.length>256)throw new Error('Неверный файл подключения');
    const remote=new Client(profile.url,profile.token);await remote.call('/snapshot');
    if(typeof profile.projectRoot==='string'){const projectRoot=path.resolve(profile.projectRoot);if(!(await fsp.stat(projectRoot)).isDirectory())throw new Error('Папка проектов не найдена');settings.projectRoot=projectRoot;}
    await saveSecrets({coordinatorToken:profile.token});settings.serverUrl=remote.url;await persistSettings();
  }
  if(settings.serverUrl&&secrets.coordinatorToken)client=new Client(settings.serverUrl,secrets.coordinatorToken);
  win=new BrowserWindow({width:1320,height:900,minWidth:1080,minHeight:720,backgroundColor:'#101315',title:'Nonstop2k Manager',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
  const handlers={
    snapshot:()=>client.call('/snapshot'),settings:()=>safeSettings(),
    saveSettings:async a=>{
      if(worker?.running)throw new Error('Дождись завершения текущей задачи');
      const patch={};for(const k of ['trelloKey','trelloToken','mvsepToken','notionToken','coordinatorToken','googleClientId','googleClientSecret'])if(typeof a[k]==='string'&&a[k].trim())patch[k]=a[k].trim();
      if(Object.keys(patch).length)await saveSecrets(patch);
      if(typeof a.allowedHosts==='string')settings.allowedHosts=a.allowedHosts.split(',').map(x=>x.trim().toLowerCase()).filter(x=>/^[a-z0-9.-]+$/.test(x));
      if(typeof a.workerId==='string'&&a.workerId.trim())settings.workerId=a.workerId.trim().slice(0,100);
      settings.autoWorker=!!a.autoWorker;settings.autoGmail=!!a.autoGmail;settings.autoTrello=!!a.autoTrello;await persistSettings();setupLoops();return safeSettings();},
    connectServer:async a=>{if(worker?.running)throw new Error('Дождись завершения задачи');const next=new Client(a.url,a.token||secrets.coordinatorToken);await next.call('/snapshot');await saveSecrets({coordinatorToken:a.token||secrets.coordinatorToken});settings.serverUrl=next.url;client=next;await persistSettings();return safeSettings();},
    copyServerKey:()=>{if(!settings.serverUrl||!secrets.coordinatorToken)throw new Error('Сначала подключись к общей очереди');clipboard.writeText(secrets.coordinatorToken);return {copied:true};},
    openWorkspace:async()=>{if(!settings.serverUrl)throw new Error('Сначала подключись к общей очереди');const url=new URL(settings.serverUrl);url.pathname=url.pathname.replace(/\/api\/?$/,'');await shell.openExternal(url.href);return {ok:true};},
    localServer:async()=>{if(worker?.running)throw new Error('Дождись завершения задачи');settings.serverUrl='';client=local.client;await persistSettings();return safeSettings();},
    pickProjectRoot:async()=>{if(worker?.running)throw new Error('Дождись завершения задачи');const r=await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory']});if(!r.canceled){settings.projectRoot=r.filePaths[0];await persistSettings();}return safeSettings();},
    pickRoot:async()=>{if(worker?.running)throw new Error('Дождись завершения задачи');const r=await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory']});if(!r.canceled){settings.root=r.filePaths[0];await persistSettings();}return safeSettings();},
    pickYtdlp:async()=>{const r=await dialog.showOpenDialog(win,{properties:['openFile']});if(!r.canceled){settings.ytDlp=r.filePaths[0];await persistSettings();}return safeSettings();},
    pickAudio:async a=>{const r=await dialog.showOpenDialog(win,{properties:['openFile'],filters:[{name:'Audio',extensions:['wav','mp3','flac','m4a','ogg','opus','webm','aac']}]});if(r.canceled)return null;
      const stat=await fsp.stat(r.filePaths[0]);if(stat.size>536870912)throw new Error('Файл больше 512 МБ');await fsp.mkdir(settings.root,{recursive:true});
      const hash=await sha256(r.filePaths[0]);const rel=`Inputs/${hash.slice(0,16)}${path.extname(r.filePaths[0]).toLowerCase()}`;const dest=await rootedPath(settings.root,rel);await fsp.mkdir(path.dirname(dest),{recursive:true});if(!fs.existsSync(dest))await fsp.copyFile(r.filePaths[0],dest);return rel;},
    updateTrack:a=>client.call('/track',a),queue:a=>client.call('/queue',a),clearQueue:()=>client.call('/queue/clear',{}),retry:a=>client.call('/retry',a),recover:a=>client.call('/recover',a),
    runWorker:()=>runWorker(true),stopWorker:()=>{worker?.stop();return {ok:true};},
    importTrello:async()=>{const tracks=await trello().readBoard();return client.call('/import',{tracks});},
    previewTrello:async a=>{const snap=await client.call('/snapshot');const job=snap.jobs.find(j=>j.id===a.jobId);lastPreview=await trello().preview(a.trackId,job);return lastPreview;},
    applyTrello:async()=>{if(!lastPreview)throw new Error('Открой предварительный просмотр');const job=(await client.call('/snapshot')).jobs.find(j=>j.id===lastPreview.jobId);const r=await trello().apply(lastPreview,job);lastPreview=null;return r;},
    getPlan:async a=>{if(a){if(!/^\d{4}-\d{2}-\d{2}$/.test(a.start)||!/^\d{4}-\d{2}-\d{2}$/.test(a.end)||a.end<a.start||Date.parse(a.end)-Date.parse(a.start)>32*86400000)throw new Error('Выбери период до 32 дней');settings.schedule={...settings.schedule,start:a.start,end:a.end};await persistSettings();}return currentPlan();},
    exportPlan:async()=>{const p=await currentPlan(),snap=await client.call('/snapshot');const r=await dialog.showSaveDialog(win,{defaultPath:'Nonstop2k-plan.txt',filters:[{name:'Text',extensions:['txt']}]});if(!r.canceled)await fsp.writeFile(r.filePath,document(p,snap));return {saved:!r.canceled};},
    appendNotion:async()=>{const p=await currentPlan(),snap=await client.call('/snapshot');const d=await dialog.showMessageBox(win,{type:'question',message:'Обновить рабочий план Notion?',detail:'Будет создана или обновлена отдельная страница «Nonstop2k · рабочий план (автоматизация)» с песнями и ревизиями. Остальные страницы ежедневника сохранятся.',buttons:['Добавить страницу','Отмена'],defaultId:1,cancelId:1});if(d.response!==0)return {cancelled:true};return new Notion(secrets.notionToken,client).appendPlan(p,snap);},
    payment:a=>client.call('/payment',a),
    recordRevision:async a=>{await client.call('/revision',a);if(secrets.notionToken){try{const p=await currentPlan();return {...await new Notion(secrets.notionToken,client).appendPlan(p,await client.call('/snapshot')),recorded:true};}catch(e){return {recorded:true,warning:e.message};}}return {recorded:true,warning:'Подключи Notion: ревизия сохранена в плане, отправка в Notion пока недоступна.'};},
    closeRevision:async a=>{await client.call('/revision/done',a);if(secrets.notionToken){try{return await new Notion(secrets.notionToken,client).appendPlan(await currentPlan(),await client.call('/snapshot'));}catch(e){return {warning:e.message};}}return {ok:true};},
    connectGoogle:()=>connectGoogle({clientId:secrets.googleClientId,clientSecret:secrets.googleClientSecret,open:u=>shell.openExternal(u),save:saveSecrets}),
    gmail:()=>readNotices(secrets,saveSecrets,client),reviewEvent:a=>client.call('/event',{id:'review:'+a.id,kind:'gmail_reviewed',body:{source:a.id}}),
    openLink:async a=>{const u=new URL(a.url);if(u.protocol!=='https:'||!['trello.com','app.notion.com','www.notion.so','mail.google.com','github.com','mvsep.com','www.mvsep.com'].includes(u.hostname))throw new Error('Эта ссылка не разрешена');await shell.openExternal(u.href);return {ok:true};},
    openProjects:async()=>{const folder=settings.projectRoot||path.join(settings.root,'Projects');await fsp.mkdir(folder,{recursive:true});await shell.openPath(folder);return {ok:true};}
  };
  for(const [name,fn]of Object.entries(handlers))ipcMain.handle('nonstop:'+name,async(e,a)=>{if(e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame)throw new Error('Нет доступа');try{return {ok:true,data:await fn(a)}}catch(error){return {ok:false,error:error.message};}});
  await win.loadFile(path.join(__dirname,'../ui/index.html'),{query:smoke?{view:'queue'}:{}});setupLoops();
  if(smoke){await new Promise(r=>setTimeout(r,Math.min(10000,Number(process.env.NONSTOP_SMOKE_MS)||1500)));const js=`({title:document.title,tracks:document.querySelectorAll('[data-track]').length,body:document.body.innerText,api:typeof window.nonstop.snapshot,node:typeof require})`;const state=await win.webContents.executeJavaScript(js);await fsp.writeFile(path.join(dir,'ui-state.json'),JSON.stringify(state,null,2));await fsp.writeFile(path.join(dir,'preview.png'),(await win.webContents.capturePage()).toPNG());app.quit();}
}
app.on('second-instance',()=>{win?.show();win?.focus();});
app.on('window-all-closed',()=>app.quit());
let quitting=false;app.on('before-quit',e=>{if(quitting)return;e.preventDefault();quitting=true;clearInterval(loopTimer);clearInterval(mailTimer);worker?.stop();(local?local.close():Promise.resolve()).finally(()=>app.quit());});
