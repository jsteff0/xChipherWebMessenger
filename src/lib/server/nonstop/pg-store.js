// @ts-nocheck
// Shared implementation with the desktop coordinator.
import pg from 'pg'; import crypto from 'node:crypto'; const {Pool}=pg;
import {plan,jobKey,id,requireText} from './domain.js';
class PgStore {
  constructor(pool){this.pool=pool;}
  static open(connectionString){return new PgStore(new Pool({connectionString,max:2,idleTimeoutMillis:10000,connectionTimeoutMillis:10000,allowExitOnIdle:true}));}
  async tx(fn){const c=await this.pool.connect();try{await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
  async event(c,kind,track,body,eventId=crypto.randomUUID()){await c.query('INSERT INTO n2k_events(id,kind,track_id,body) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[eventId,kind,track,body]);}
  decode(j){if(!j)return null;return {...j,lease_until:j.lease_until?Number(j.lease_until):null,created:Number(j.created),updated:Number(j.updated),fence:Number(j.fence)};}
  async track(trackId,c=this.pool,lock=false){const t=(await c.query('SELECT * FROM n2k_tracks WHERE id=$1'+(lock?' FOR UPDATE':''),[id(trackId)])).rows[0];if(!t)throw new Error('Трек не найден');return t;}
  async importTracks(tracks){if(!Array.isArray(tracks)||tracks.length>1000)throw new Error('Некорректный импорт');return this.tx(async c=>{for(const t of tracks){id(t.id);requireText(t.title,500);if(!Array.isArray(t.labels))throw new Error('Некорректные метки');
    await c.query(`INSERT INTO n2k_tracks(id,title,url,status,labels,due,source) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,url=EXCLUDED.url,status=EXCLUDED.status,labels=EXCLUDED.labels,due=EXCLUDED.due,source=CASE WHEN EXCLUDED.source<>'' THEN EXCLUDED.source ELSE n2k_tracks.source END,version=n2k_tracks.version+1`,[t.id,t.title,t.url||'',t.status||'В очереди',JSON.stringify(t.labels),t.due||null,t.source||'']);}
    await this.event(c,'trello_import',null,{count:tracks.length});return {count:tracks.length};});}
  async updateTrack({trackId,version,source,labels}){return this.tx(async c=>{
    const t=await this.track(trackId,c,true);if(t.version!==version)throw new Error('Карточка изменилась. Обнови окно.');
    if(typeof source!=='string'||source.length>2000||!Array.isArray(labels)||labels.length>40||labels.some(x=>typeof x!=='string'||x.length>80))throw new Error('Некорректные настройки трека');
    const active=(await c.query("SELECT state,checkpoints FROM n2k_jobs WHERE track_id=$1 AND state IN ('queued','running') FOR UPDATE",[trackId])).rows;
    if(active.some(j=>j.state==='running'||Object.keys(j.checkpoints||{}).some(k=>k!=='input')))throw new Error('Задача уже запущена. Измени метки после её завершения.');
    await c.query('UPDATE n2k_tracks SET source=$1,labels=$2,version=version+1 WHERE id=$3',[source,JSON.stringify(labels),trackId]);
    return this.track(trackId,c);
  });}
  async queue(trackId,stage='separate'){return this.tx(async c=>{
    const t=await this.track(trackId,c,true);
    if(!['download','separate'].includes(stage))throw new Error('Неизвестный этап');
    const p=stage==='download'?{stage,instruments:[],steps:[]}:{...plan(t.labels),stage};
    if(!t.source||(stage==='separate'&&!p.steps.length))throw new Error('Укажи источник и инструменты');
    let source=t.source;
    if(stage==='separate'&&/^https:\/\//.test(source)){
      const downloaded=(await c.query("SELECT * FROM n2k_jobs WHERE track_id=$1 AND state='done' ORDER BY created DESC",[trackId])).rows.find(j=>j.plan.stage==='download'&&j.source===source&&j.checkpoints.input);
      if(!downloaded)throw new Error('Сначала скачай исходник отдельной кнопкой');
      source=downloaded.checkpoints.input.path;
    }
    const key=jobKey(t,stage),safe=j=>['queued','attention'].includes(j.state)&&Object.keys(j.checkpoints||{}).every(k=>k==='input');
    const old=(await c.query('SELECT * FROM n2k_jobs WHERE job_key=$1 FOR UPDATE',[key])).rows[0];
    const retryDownload=stage==='download'&&old&&(old.state==='done'||(old.state==='attention'&&safe(old)));
    if(old&&!retryDownload){
      if(stage==='separate'&&safe(old)){
        const refreshed=(await c.query("UPDATE n2k_jobs SET state='queued',plan=$1,source=$2,checkpoints='{}'::jsonb,error=NULL,worker=NULL,lease_until=NULL,updated=floor(extract(epoch from clock_timestamp())*1000) WHERE id=$3 AND state IN ('queued','attention') RETURNING *",[p,source,old.id])).rows[0];
        await this.event(c,'queued',trackId,{job:old.id,refreshed:true});
        return this.decode(refreshed);
      }
      return this.decode(old);
    }
    const active=(await c.query("SELECT id FROM n2k_jobs WHERE track_id=$1 AND state IN ('queued','running') FOR UPDATE",[trackId])).rowCount;
    if(active)throw new Error('У трека уже есть активная задача. Открой «Очередь».');
    if(stage==='separate'){
      const stale=(await c.query("SELECT * FROM n2k_jobs WHERE track_id=$1 AND state IN ('queued','attention') ORDER BY updated DESC FOR UPDATE",[trackId])).rows.find(j=>j.plan.stage===stage&&safe(j));
      if(stale){
        const refreshed=(await c.query("UPDATE n2k_jobs SET job_key=$1,state='queued',plan=$2,source=$3,checkpoints='{}'::jsonb,error=NULL,worker=NULL,lease_until=NULL,updated=floor(extract(epoch from clock_timestamp())*1000) WHERE id=$4 AND state IN ('queued','attention') RETURNING *",[key,p,source,stale.id])).rows[0];
        await this.event(c,'queued',trackId,{job:stale.id,refreshed:true});
        return this.decode(refreshed);
      }
    }
    const jobId=crypto.randomUUID();
    const newKey=retryDownload?crypto.createHash('sha256').update(key+':'+jobId).digest('hex'):key;
    const j=(await c.query("INSERT INTO n2k_jobs(id,track_id,job_key,state,plan,source) VALUES($1,$2,$3,'queued',$4,$5) RETURNING *",[jobId,trackId,newKey,JSON.stringify(p),source])).rows[0];
    await this.event(c,'queued',trackId,{job:j.id});
    return this.decode(j);
  });}
  async clearQueue(){return this.tx(async c=>{
    const queued=(await c.query("SELECT id,checkpoints FROM n2k_jobs WHERE state='queued' FOR UPDATE")).rows;
    const removable=queued.filter(j=>Object.keys(j.checkpoints||{}).every(k=>k==='input'));
    if(removable.length)await c.query("DELETE FROM n2k_jobs WHERE id=ANY($1::text[]) AND state='queued'",[removable.map(j=>j.id)]);
    return {removed:removable.length,protected:queued.length-removable.length};
  });}
  async claim(worker){requireText(worker,100);return this.tx(async c=>{
    // The database clock and row locks decide ownership across all Vercel instances.
    const j=(await c.query(`WITH candidate AS (
      SELECT id FROM n2k_jobs WHERE state='queued' OR (state='running' AND lease_until<=floor(extract(epoch from clock_timestamp())*1000))
      ORDER BY created,id FOR UPDATE SKIP LOCKED LIMIT 1)
      UPDATE n2k_jobs j SET state='running',worker=$1,lease_until=floor(extract(epoch from clock_timestamp())*1000)+60000,fence=j.fence+1,updated=floor(extract(epoch from clock_timestamp())*1000)
      FROM candidate WHERE j.id=candidate.id RETURNING j.*`,[worker])).rows[0];
    if(!j)return null;await this.event(c,'claimed',j.track_id,{job:j.id,worker,fence:j.fence});return {...this.decode(j),track:await this.track(j.track_id,c)};});}
  async owned(c,a){const j=(await c.query(`SELECT * FROM n2k_jobs WHERE id=$1 AND state='running' AND worker=$2 AND fence=$3 AND lease_until>floor(extract(epoch from clock_timestamp())*1000) FOR UPDATE`,[id(a.jobId),a.worker,a.fence])).rows[0];if(!j)throw new Error('Задача больше не принадлежит этому компьютеру');return j;}
  async heartbeat(a){return this.tx(async c=>{await this.owned(c,a);await c.query('UPDATE n2k_jobs SET lease_until=floor(extract(epoch from clock_timestamp())*1000)+60000 WHERE id=$1',[a.jobId]);return {ok:true};});}
  async checkpoint(a){return this.tx(async c=>{const j=await this.owned(c,a);requireText(a.key,100);const cp={...j.checkpoints,[a.key]:a.value};if(JSON.stringify(cp).length>600000)throw new Error('Слишком много данных');await c.query('UPDATE n2k_jobs SET checkpoints=$1,updated=floor(extract(epoch from clock_timestamp())*1000) WHERE id=$2',[JSON.stringify(cp),a.jobId]);return {ok:true};});}
  async finish(a){return this.tx(async c=>{const j=await this.owned(c,a);if(!j.checkpoints.manifest?.files?.length)throw new Error('Не подтверждены файлы');await c.query("UPDATE n2k_jobs SET state='done',lease_until=NULL,updated=floor(extract(epoch from clock_timestamp())*1000) WHERE id=$1",[a.jobId]);await c.query("UPDATE n2k_tracks SET status=$1,version=version+1 WHERE id=$2 AND status IN ('В очереди','Скачены')",[j.plan.stage==='download'?'Скачены':'Разделенны',j.track_id]);await this.event(c,j.plan.stage==='download'?'download_complete':'separation_complete',j.track_id,{job:j.id,checklist:j.plan.instruments});return {ok:true};});}
  async fail(a){return this.tx(async c=>{const j=await this.owned(c,a);const message=String(a.error||'Нужна проверка').slice(0,1000);await c.query("UPDATE n2k_jobs SET state='attention',error=$1,lease_until=NULL WHERE id=$2",[message,a.jobId]);await this.event(c,'attention',j.track_id,{job:j.id,message});return {ok:true};});}
  async retry(jobId){return this.tx(async c=>{const j=(await c.query('SELECT * FROM n2k_jobs WHERE id=$1 FOR UPDATE',[id(jobId)])).rows[0];if(j?.state!=='attention')throw new Error('Повтор доступен после ошибки');if(Object.values(j.checkpoints).some(x=>x?.phase==='intent'&&!x.hash))throw new Error('Сначала восстанови hash из истории MVSEP');await c.query("UPDATE n2k_jobs SET state='queued',error=NULL WHERE id=$1",[jobId]);return {ok:true};});}
  async recover({jobId,key,hash}){return this.tx(async c=>{const j=(await c.query('SELECT * FROM n2k_jobs WHERE id=$1 FOR UPDATE',[id(jobId)])).rows[0];if(j?.state!=='attention'||j.checkpoints[key]?.phase!=='intent'||j.checkpoints[key]?.hash||!/^[a-zA-Z0-9_.-]{5,500}$/.test(hash||''))throw new Error('Проверь задачу и hash');const cp={...j.checkpoints,[key]:{phase:'submitted',hash}};await c.query('UPDATE n2k_jobs SET checkpoints=$1 WHERE id=$2',[JSON.stringify(cp),jobId]);return {ok:true};});}
  async addPayment(a){if(!['earned','paid','adjustment'].includes(a.kind)||!Number.isSafeInteger(a.minor)||!a.minor||Math.abs(a.minor)>1000000000||!/^[A-Z]{3}$/.test(a.currency||'')||(a.kind!=='adjustment'&&a.minor<0))throw new Error('Проверь сумму и валюту');await this.track(a.trackId);await this.pool.query('INSERT INTO n2k_payments(id,track_id,kind,minor,currency,note,external_key) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(external_key) DO NOTHING',[crypto.randomUUID(),a.trackId,a.kind,a.minor,a.currency,String(a.note||'').slice(0,1000),a.externalKey||crypto.randomUUID()]);return {ok:true};}
  async beginEffect(key){return (await this.pool.query("INSERT INTO n2k_effects(key,status) VALUES($1,'intent') ON CONFLICT DO NOTHING",[key])).rowCount===1;}
  async completeEffect(key,result){await this.pool.query("UPDATE n2k_effects SET status='done',result=$1 WHERE key=$2",[JSON.stringify(result),key]);}
  async recordRevision(a){requireText(a.note,12000);await this.track(a.trackId);return this.tx(async c=>{await c.query("INSERT INTO n2k_revisions(id,track_id,note,source_event) VALUES($1,$2,$3,$4) ON CONFLICT(source_event) DO NOTHING",[crypto.randomUUID(),a.trackId,a.note,a.sourceEvent||crypto.randomUUID()]);await this.event(c,'revision_recorded',a.trackId,{note:a.note,source:a.sourceEvent||null});return {ok:true};});}
  async closeRevision(a){await this.pool.query("UPDATE n2k_revisions SET status='done' WHERE id=$1",[id(a.id)]);return {ok:true};}
  async recordEvent(a){if(!['gmail_notice','gmail_reviewed','notion_export'].includes(a.kind))throw new Error('Неизвестный тип события');return this.tx(async c=>{await this.event(c,a.kind,a.trackId||null,a.body,String(a.id||crypto.randomUUID()).slice(0,150));return {ok:true};});}
  async snapshot(){return this.tx(async c=>{await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');const tracks=(await c.query('SELECT * FROM n2k_tracks ORDER BY due,title')).rows;const jobs=(await c.query('SELECT * FROM n2k_jobs ORDER BY created DESC')).rows.map(j=>this.decode(j));const events=(await c.query('SELECT * FROM n2k_events ORDER BY created DESC LIMIT 100')).rows.map(e=>({...e,created:Number(e.created)}));const payments=(await c.query('SELECT * FROM n2k_payments ORDER BY created DESC')).rows.map(p=>({...p,minor:Number(p.minor),created:Number(p.created)}));const revisions=(await c.query('SELECT * FROM n2k_revisions ORDER BY created')).rows;const effects=(await c.query('SELECT key,status FROM n2k_effects')).rows;return {tracks,jobs,events,payments,revisions,effects,serverTime:Date.now()};});}
}
export {PgStore};
