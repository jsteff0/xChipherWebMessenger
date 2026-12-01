(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.NonstopProgress=factory();})(typeof globalThis!=='undefined'?globalThis:this,function(){
const routes={Bass:41,Vocal:40,'Back Vocal':49,Piano:29,Keys:106,Synth:88,Strings:52,Guitar:31,'Lead Guitar':101,'Rhythm Guitar':101,Brass:107,Other:63,Drums:44,Kick:37,Snare:37,Toms:37,'Hi-hat':37,Crash:37,Ride:37};
function jobProgress(job,now=Date.now()){
 const checkpoints=job.checkpoints||{},isDownload=job.plan?.stage==='download';
 const stale=job.state==='running'&&Number(job.lease_until)>0&&Number(job.lease_until)<=now;
 const steps=(job.plan?.steps||[]).map(step=>{
  const cp=checkpoints[step.key]||{},names=(job.plan.instruments||[]).filter(n=>Number(routes[n])===Number(step.sep_type));
  const state=cp.phase==='downloaded'?'done':cp.hash?'processing':cp.phase==='intent'?'sending':'pending';
  return {key:step.key,names,state,files:cp.files?.length||0};
 });
 const complete=steps.filter(s=>s.state==='done').length,total=steps.length;
 const active=steps.find(s=>['processing','sending'].includes(s.state));
 const labels={done:'Скачано',processing:'Отправлено в MVSEP',sending:'Отправка аудио',pending:'Ожидает'};
 const rows=(job.plan?.instruments||[]).map(name=>{const step=steps.find(s=>s.names.includes(name));let state=step?.state||'pending';let label=step?labels[state]:'Модель не назначена';if(job.state==='attention'&&['processing','sending'].includes(state)){state='attention';label='Нужна проверка';}else if(stale&&['processing','sending'].includes(state)){state='attention';label='Ожидает восстановления';}return {name,state,label,step:step?.key};});
 let headline='Ждёт запуска';
 if(job.state==='done')headline=checkpoints.project?'Готово · Stems сохранены в проект':'Готово';
 else if(job.state==='attention')headline='Нужна проверка';
 else if(stale)headline='Связь с обработчиком прервалась';
 else if(job.state==='running')headline=isDownload?'Скачивание исходника':active?(active.state==='sending'?'Отправка: ':'MVSEP: ')+(active.names.join(', ')||'разделение'):complete===total&&total?'Сохранение Stems в папку проекта':checkpoints.input?'Подготовка следующей обработки':'Проверка исходника';
 return {steps,rows,complete,total,percent:total?Math.round(100*complete/total):job.state==='done'?100:0,headline,files:steps.reduce((n,s)=>n+s.files,0),stale,isDownload,finished:job.state==='done',elapsedMs:Math.max(0,now-Number(job.created||now))};
}
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function render(job,now=Date.now()){const p=jobProgress(job,now);const minutes=Math.floor(p.elapsedMs/60000),seconds=Math.floor(p.elapsedMs/1000)%60;
 return `<div class="job-progress"><div class="progress-summary"><b>${escape(p.headline)}</b><span>${p.isDownload?'Исходник':`${p.complete} из ${p.total} обработок · ${p.percent}%`}</span></div><progress max="100" value="${p.percent}" aria-label="Завершённые обработки MVSEP"></progress><div class="progress-meta">${p.files?`Скачано файлов: ${p.files} · `:''}С добавления: ${minutes} мин ${seconds} с</div><div class="stem-grid">${p.rows.map(r=>`<div class="stem-row ${r.state}"><span class="stem-icon" aria-hidden="true">${r.state==='done'?'✓':r.state==='attention'?'!':['processing','sending'].includes(r.state)?'◌':'○'}</span><b>${escape(r.name)}</b><span>${escape(r.label)}</span></div>`).join('')}</div>${p.steps.some(x=>x.names.length>1)?'<p class="progress-note">Некоторые инструменты выделяются одним общим запросом MVSEP.</p>':''}${!p.isDownload&&!p.finished?'<p class="progress-note">Полоса показывает завершённые обработки. Точный процент внутри MVSEP недоступен. После всех шагов файлы сохранятся в Stems.</p>':''}</div>`;}
return {routes,jobProgress,render};
});
