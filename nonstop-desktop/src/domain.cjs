const crypto = require('node:crypto');
const BOARD = '6b0dcd09dd0d48f1ce3a139e';
const NOTION = '42858de4023481a8b197e11c038ed746';
const aliases = {
  bass:'Bass', бас:'Bass', vocal:'Vocals', vocals:'Vocals', вокал:'Vocals', 'lead vocal':'Lead Vocal', 'lead vocals':'Lead Vocal',
  'back vocal':'Back Vocal', 'back vocals':'Back Vocal', piano:'Piano', пианино:'Piano',
  keys:'Keys', synth:'Synth', strings:'Strings', guitar:'Guitar', гитара:'Guitar',
  'lead guitar':'Lead Guitar', 'rhythm guitar':'Rhythm Guitar', brass:'Brass', other:'Other',
  drums:'Drums', ударные:'Drums', kick:'Kick', snare:'Snare', toms:'Toms',
  'hi-hat':'Hi-hat', hihat:'Hi-hat', 'hi hat':'Hi-hat', crash:'Crash', ride:'Ride'
};
const models = {
  // MVSEP render_id 63 is BS Roformer Multi: it returns vocals, bass, drums,
  // guitar, piano and other in one request. Lead/back vocals use Karaoke.
  Bass:[63,{}], Vocals:[63,{}],
  'Lead Vocal':[49,{add_opt1:'6',add_opt2:'0'}], 'Back Vocal':[49,{add_opt1:'6',add_opt2:'0'}],
  Piano:[63,{}], Keys:[106,{}], Synth:[88,{}], Strings:[52,{add_opt1:'1'}],
  Guitar:[63,{}], 'Lead Guitar':[101,{add_opt1:'0'}], 'Rhythm Guitar':[101,{add_opt1:'0'}],
  Brass:[107,{}], Other:[63,{}], Drums:[63,{}],
  Kick:[37,{add_opt1:'9',add_opt2:'0'}], Snare:[37,{add_opt1:'9',add_opt2:'0'}],
  Toms:[37,{add_opt1:'9',add_opt2:'0'}], 'Hi-hat':[37,{add_opt1:'9',add_opt2:'0'}],
  Crash:[37,{add_opt1:'9',add_opt2:'0'}], Ride:[37,{add_opt1:'9',add_opt2:'0'}]
};
function instruments(labels) {
  return [...new Set(labels.map(x=>aliases[String(x).trim().toLowerCase()]).filter(Boolean))];
}
function plan(labels) {
  const found=instruments(labels), steps=[];
  for(const name of found) {
    const [sep_type,options]=models[name];
    if(!steps.some(x=>x.sep_type===sep_type)) steps.push({key:`mvsep-${sep_type}`,sep_type,...options,output_format:'1',is_demo:'0'});
  }
  return {instruments:found,steps};
}
function digest(value) {return crypto.createHash('sha256').update(value).digest('hex');}
function jobKey(track,stage='separate') {return digest(JSON.stringify([stage,track.id,track.source,stage==='download'?null:plan(track.labels)]));}
function schedule(tracks,{start='2026-12-01',end='2026-12-31',gymDays=[1,3,5],blocked=['2026-12-02','2026-12-09','2026-12-16'],light=['2026-12-01','2026-12-08','2026-12-15'],revisions=[]}={}) {
  const activeRevisions=revisions.filter(r=>r.status==='open').map(r=>({...r,kind:'revision',title:tracks.find(t=>t.id===r.track_id)?.title||r.track_id,url:tracks.find(t=>t.id===r.track_id)?.url||''}));
  const revisionTracks=new Set(activeRevisions.map(r=>r.track_id));
  const days=[], overflow=[], pending=[...activeRevisions,...tracks.filter(x=>!['Принято','Готово','Оплачено','На проверке'].includes(x.status)&&!revisionTracks.has(x.id)).map(x=>({...x,kind:'track'}))];
  let index=0;
  for(let d=new Date(`${start}T12:00:00Z`);d<=new Date(`${end}T12:00:00Z`);d.setUTCDate(d.getUTCDate()+1)) {
    const date=d.toISOString().slice(0,10), gym=gymDays.includes(d.getUTCDay()), capacity=blocked.includes(date)?0:light.includes(date)?1:gym?1:2;
    const selected=pending.slice(index,index+capacity); index+=selected.length;
    days.push({date,gym,study:blocked.includes(date)?'Тест по физике':'Учёба',work:gym?'18:00–19:45':'16:00–19:45',tracks:selected.filter(x=>x.kind==='track').map(x=>({id:x.id,title:x.title,url:x.url})),revisions:selected.filter(x=>x.kind==='revision').map(x=>({id:x.id,trackId:x.track_id,title:x.title,url:x.url,note:x.note,source:x.source_event})),
      // Asia/Nicosia is UTC+2 for this December. General dates use Intl below.
      due:localDeadline(date,'Asia/Nicosia')});
  }
  overflow.push(...pending.slice(index).map(x=>x.id)); return {days,overflow};
}
function localDeadline(date,zone) {
  const target=Date.parse(`${date}T20:00:00Z`);
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(target));
  const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const local=Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  return new Date(target-(local-target)).toISOString();
}
function requireText(v,max=4000) {if(typeof v!=='string'||!v.trim()||v.length>max)throw new Error('Некорректное значение');return v.trim();}
function id(v) {if(!/^[a-zA-Z0-9_-]{1,80}$/.test(v||''))throw new Error('Некорректный ID');return v;}
module.exports={BOARD,NOTION,models,instruments,plan,jobKey,digest,schedule,localDeadline,requireText,id};
