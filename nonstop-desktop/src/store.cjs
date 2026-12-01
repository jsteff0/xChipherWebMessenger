const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const initSqlJs=require('sql.js');
const {plan,jobKey,requireText,id}=require('./domain.cjs');

class Store {
  static async open(file,{seed,now=()=>Date.now()}={}) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    // Exactly one coordinator process owns the database. Never put it in Drive.
    const lock=file+'.lock';
    try {const fd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(fd,String(process.pid));fs.closeSync(fd);}
    catch(e) {if(e.code==='EEXIST')throw new Error('База уже открыта. Если сервер завершился аварийно, проверь процесс и убери файл .lock вручную.');throw e;}
    try {
      const SQL=await initSqlJs();
      const db=fs.existsSync(file)?new SQL.Database(fs.readFileSync(file)):new SQL.Database();
      const s=new Store(db,file,lock,now);s.migrate();
      if(seed&&s.rows('SELECT id FROM tracks LIMIT 1').length===0) s.importTracks(seed.tracks);
      return s;
    }catch(e){fs.unlinkSync(lock);throw e;}
  }
  constructor(db,file,lock,now){Object.assign(this,{db,file,lock,now});}
  rows(sql,args=[]){const st=this.db.prepare(sql);try{st.bind(args);const out=[];while(st.step())out.push(st.getAsObject());return out;}finally{st.free();}}
  one(sql,args=[]){return this.rows(sql,args)[0];}
  run(sql,args=[]){this.db.run(sql,args);}
  persist(){const tmp=this.file+'.tmp';const fd=fs.openSync(tmp,'w',0o600);try{fs.writeFileSync(fd,Buffer.from(this.db.export()));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,this.file);}
  tx(fn){this.run('BEGIN IMMEDIATE');let result;try{result=fn();this.run('COMMIT');}catch(e){this.run('ROLLBACK');throw e;}this.persist();return result;}
  migrate(){this.db.run(`
    CREATE TABLE IF NOT EXISTS tracks(id TEXT PRIMARY KEY,title TEXT NOT NULL,url TEXT NOT NULL,status TEXT NOT NULL,labels TEXT NOT NULL,due TEXT,source TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,track_id TEXT NOT NULL,job_key TEXT NOT NULL UNIQUE,state TEXT NOT NULL,worker TEXT,lease_until INTEGER,fence INTEGER NOT NULL DEFAULT 0,plan TEXT NOT NULL,source TEXT NOT NULL,checkpoints TEXT NOT NULL DEFAULT '{}',error TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,kind TEXT NOT NULL,track_id TEXT,body TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY,track_id TEXT NOT NULL,kind TEXT NOT NULL,minor INTEGER NOT NULL,currency TEXT NOT NULL,note TEXT NOT NULL,created INTEGER NOT NULL,external_key TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS effects(key TEXT PRIMARY KEY,status TEXT NOT NULL,result TEXT,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY,track_id TEXT NOT NULL,note TEXT NOT NULL,source_event TEXT UNIQUE,status TEXT NOT NULL DEFAULT 'open',created INTEGER NOT NULL);
    PRAGMA user_version=1;`);this.persist();}
  event(kind,trackId,body,eventId=crypto.randomUUID()){this.run('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?)',[eventId,kind,trackId,JSON.stringify(body),this.now()]);}
  importTracks(tracks){if(!Array.isArray(tracks)||tracks.length>1000)throw new Error('Некорректный импорт');return this.tx(()=>{
    for(const t of tracks){id(t.id);requireText(t.title,500);if(!Array.isArray(t.labels))throw new Error('Некорректные метки');
      const existing=this.one('SELECT * FROM tracks WHERE id=?',[t.id]);
      this.run(`INSERT INTO tracks(id,title,url,status,labels,due,source) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,url=excluded.url,status=excluded.status,labels=excluded.labels,due=excluded.due,version=tracks.version+1`,[t.id,t.title,t.url||'',t.status||'В очереди',JSON.stringify(t.labels),t.due||null,existing?.source||t.source||'']);}
    this.event('trello_import',null,{count:tracks.length});return {count:tracks.length};});}
  track(trackId){const t=this.one('SELECT * FROM tracks WHERE id=?',[id(trackId)]);if(!t)throw new Error('Трек не найден');return {...t,labels:JSON.parse(t.labels)};}
  updateTrack({trackId,version,source,labels}){return this.tx(()=>{const t=this.track(trackId);
    if(t.version!==version)throw new Error('Карточка изменилась. Обнови окно.');
    if(this.one("SELECT id FROM jobs WHERE track_id=? AND state IN ('queued','running')",[trackId]))throw new Error('Сначала дождись завершения задачи');
    if(typeof source!=='string'||source.length>2000||!Array.isArray(labels)||labels.length>40||labels.some(x=>typeof x!=='string'||x.length>80))throw new Error('Некорректные настройки трека');
    this.run('UPDATE tracks SET source=?,labels=?,version=version+1 WHERE id=?',[source,JSON.stringify(labels),trackId]);return this.track(trackId);});}
  queue(trackId,stage='separate'){
    return this.tx(()=>{
      const t=this.track(trackId);
      if(!['download','separate'].includes(stage))throw new Error('Неизвестный этап');
      const p=stage==='download'?{stage,instruments:[],steps:[]}:{...plan(t.labels),stage};
      if(!t.source)throw new Error('Укажи аудиофайл или прямую HTTPS-ссылку');
      if(stage==='separate'&&!p.steps.length)throw new Error('Сначала назначь метки инструментов');
      let source=t.source;
      if(stage==='separate'&&/^https:\/\//.test(source)){
        const downloaded=this.rows("SELECT * FROM jobs WHERE track_id=? AND state='done' ORDER BY created DESC",[trackId]).map(j=>this.decodeJob(j)).find(j=>j.plan.stage==='download'&&j.source===source&&j.checkpoints.input);
        if(!downloaded)throw new Error('Сначала скачай исходник отдельной кнопкой');
        source=downloaded.checkpoints.input.path;
      }
      const key=jobKey(t,stage),safeToRebuild=j=>j.state==='attention'&&Object.keys(JSON.parse(j.checkpoints||'{}')).every(k=>k==='input');
      const old=this.one('SELECT * FROM jobs WHERE job_key=?',[key]);
      if(old){
        if(stage==='separate'&&safeToRebuild(old)){
          this.run("UPDATE jobs SET state='queued',plan=?,source=?,checkpoints='{}',error=NULL,worker=NULL,lease_until=NULL,updated=? WHERE id=? AND state='attention'",[JSON.stringify(p),source,this.now(),old.id]);
          this.event('queued',trackId,{job:old.id,refreshed:true});
          return this.decodeJob(this.one('SELECT * FROM jobs WHERE id=?',[old.id]));
        }
        return this.decodeJob(old);
      }
      if(this.one("SELECT id FROM jobs WHERE track_id=? AND state IN ('queued','running')",[trackId]))throw new Error('У трека уже есть активная задача. Открой «Очередь» и продолжи её.');
      if(stage==='separate'){
        const stale=this.rows("SELECT * FROM jobs WHERE track_id=? AND state='attention' ORDER BY updated DESC",[trackId]).map(j=>this.decodeJob(j)).find(j=>j.plan.stage===stage&&Object.keys(j.checkpoints||{}).every(k=>k==='input'));
        if(stale){
          this.run("UPDATE jobs SET job_key=?,state='queued',plan=?,source=?,checkpoints='{}',error=NULL,worker=NULL,lease_until=NULL,updated=? WHERE id=? AND state='attention'",[key,JSON.stringify(p),source,this.now(),stale.id]);
          this.event('queued',trackId,{job:stale.id,refreshed:true});
          return this.decodeJob(this.one('SELECT * FROM jobs WHERE id=?',[stale.id]));
        }
      }
      const job=crypto.randomUUID(),now=this.now();
      this.run('INSERT INTO jobs(id,track_id,job_key,state,plan,source,created,updated) VALUES(?,?,?,?,?,?,?,?)',[job,trackId,key,'queued',JSON.stringify(p),source,now,now]);
      this.event('queued',trackId,{job});
      return this.decodeJob(this.one('SELECT * FROM jobs WHERE id=?',[job]));
    });
  }
  decodeJob(j){return j?{...j,plan:JSON.parse(j.plan),checkpoints:JSON.parse(j.checkpoints)}:null;}
  claim(worker){requireText(worker,100);return this.tx(()=>{
    const now=this.now();
    // Expired leases become queued, but external submission intents remain in checkpoints.
    this.run("UPDATE jobs SET state='queued',worker=NULL,lease_until=NULL WHERE state='running' AND lease_until<=?",[now]);
    const j=this.one("SELECT * FROM jobs WHERE state='queued' ORDER BY created,id LIMIT 1");if(!j)return null;
    this.run("UPDATE jobs SET state='running',worker=?,lease_until=?,fence=fence+1,updated=? WHERE id=?",[worker,now+60000,now,j.id]);
    this.event('claimed',j.track_id,{job:j.id,worker,fence:j.fence+1});return {...this.decodeJob(this.one('SELECT * FROM jobs WHERE id=?',[j.id])),track:this.track(j.track_id)};});}
  owned({jobId,worker,fence}){const j=this.one('SELECT * FROM jobs WHERE id=?',[id(jobId)]);
    if(!j||j.state!=='running'||j.worker!==worker||j.fence!==fence||j.lease_until<=this.now())throw new Error('Задача больше не принадлежит этому компьютеру');return j;}
  heartbeat(a){return this.tx(()=>{const j=this.owned(a);this.run('UPDATE jobs SET lease_until=?,updated=? WHERE id=?',[this.now()+60000,this.now(),j.id]);return {ok:true};});}
  checkpoint(a){return this.tx(()=>{const j=this.owned(a);requireText(a.key,100);const cp=JSON.parse(j.checkpoints);cp[a.key]=a.value;
    if(JSON.stringify(cp).length>600000)throw new Error('Слишком много данных задачи');
    this.run('UPDATE jobs SET checkpoints=?,updated=? WHERE id=?',[JSON.stringify(cp),this.now(),j.id]);return {ok:true};});}
  finish(a){return this.tx(()=>{const j=this.owned(a);const cp=JSON.parse(j.checkpoints);
    if(!cp.manifest||!Array.isArray(cp.manifest.files)||!cp.manifest.files.length)throw new Error('Не подтверждены файлы результата');
    this.run("UPDATE jobs SET state='done',lease_until=NULL,updated=? WHERE id=?",[this.now(),j.id]);
    const p=JSON.parse(j.plan);this.run("UPDATE tracks SET status=?,version=version+1 WHERE id=? AND status IN ('В очереди','Скачены')",[p.stage==='download'?'Скачены':'Разделенны',j.track_id]);
    this.event(p.stage==='download'?'download_complete':'separation_complete',j.track_id,{job:j.id,checklist:p.instruments});return {ok:true};});}
  fail(a){return this.tx(()=>{const j=this.owned(a);const message=String(a.error||'Нужна проверка').slice(0,1000);
    this.run("UPDATE jobs SET state='attention',error=?,lease_until=NULL,updated=? WHERE id=?",[message,this.now(),j.id]);this.event('attention',j.track_id,{job:j.id,message});return {ok:true};});}
  retry(jobId){return this.tx(()=>{const j=this.one('SELECT * FROM jobs WHERE id=?',[id(jobId)]);if(!j||j.state!=='attention')throw new Error('Повтор доступен для задач с ошибкой');
    if(Object.values(JSON.parse(j.checkpoints)).some(x=>x?.phase==='intent'&&!x.hash))throw new Error('MVSEP мог принять запрос. Сначала укажи hash из истории MVSEP через восстановление задачи.');
    this.run("UPDATE jobs SET state='queued',error=NULL,updated=? WHERE id=?",[this.now(),jobId]);return {ok:true};});}
  recover({jobId,key,hash}){return this.tx(()=>{const j=this.one('SELECT * FROM jobs WHERE id=?',[id(jobId)]);if(!j||j.state!=='attention')throw new Error('Задача не ожидает проверки');
    const cp=JSON.parse(j.checkpoints);if(cp[key]?.phase!=='intent'||cp[key]?.hash)throw new Error('Этот шаг не требует восстановления');
    if(!/^[a-zA-Z0-9_.-]{5,500}$/.test(hash||''))throw new Error('Некорректный hash');cp[key]={phase:'submitted',hash};
    this.run('UPDATE jobs SET checkpoints=? WHERE id=?',[JSON.stringify(cp),jobId]);return {ok:true};});}
  addPayment(a){return this.tx(()=>{this.track(a.trackId);if(!['earned','paid','adjustment'].includes(a.kind)||!Number.isSafeInteger(a.minor)||Math.abs(a.minor)>1000000000||a.minor===0||!/^\p{Lu}{3}$/u.test(a.currency||''))throw new Error('Проверь сумму и валюту');
    if(a.kind!=='adjustment'&&a.minor<0)throw new Error('Сумма должна быть положительной');
    this.run('INSERT OR IGNORE INTO payments VALUES(?,?,?,?,?,?,?,?)',[crypto.randomUUID(),a.trackId,a.kind,a.minor,a.currency,String(a.note||'').slice(0,1000),this.now(),a.externalKey||crypto.randomUUID()]);return {ok:true};});}
  // An effect is never automatically repeated after an uncertain network response.
  beginEffect(key){return this.tx(()=>{if(this.one('SELECT key FROM effects WHERE key=?',[key]))return false;this.run('INSERT INTO effects VALUES(?,?,?,?)',[key,'intent',null,this.now()]);return true;});}
  completeEffect(key,result){return this.tx(()=>{this.run("UPDATE effects SET status='done',result=? WHERE key=?",[JSON.stringify(result),key]);});}
  recordRevision(a){return this.tx(()=>{this.track(a.trackId);const note=requireText(a.note,12000);this.run("INSERT OR IGNORE INTO revisions(id,track_id,note,source_event,status,created) VALUES(?,?,?,?,'open',?)",[crypto.randomUUID(),a.trackId,note,a.sourceEvent||crypto.randomUUID(),this.now()]);this.event('revision_recorded',a.trackId,{note,source:a.sourceEvent||null});return {ok:true};});}
  closeRevision(a){return this.tx(()=>{this.run("UPDATE revisions SET status='done' WHERE id=?",[id(a.id)]);return {ok:true};});}
  snapshot(){return {tracks:this.rows('SELECT * FROM tracks ORDER BY due,title').map(t=>({...t,labels:JSON.parse(t.labels)})),jobs:this.rows('SELECT * FROM jobs ORDER BY created DESC').map(j=>this.decodeJob(j)),events:this.rows('SELECT * FROM events ORDER BY created DESC LIMIT 100').map(e=>({...e,body:JSON.parse(e.body)})),payments:this.rows('SELECT * FROM payments ORDER BY created DESC'),revisions:this.rows('SELECT * FROM revisions ORDER BY created'),effects:this.rows('SELECT key,status FROM effects'),serverTime:this.now()};}
  close(){this.persist();this.db.close();fs.unlinkSync(this.lock);}
}
module.exports={Store};
