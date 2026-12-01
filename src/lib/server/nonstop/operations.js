// @ts-nocheck
// Shared implementation with the desktop coordinator.
import {schedule} from './domain.js';
async function dispatch(store,method,route,a={}){
  if(method==='GET'&&route==='/snapshot')return store.snapshot();
  if(method!=='POST')throw new Error('Неизвестный адрес');
  const routes={
    '/plan':async()=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(a.start||'')||!/^\d{4}-\d{2}-\d{2}$/.test(a.end||'')||a.end<a.start||Date.parse(a.end)-Date.parse(a.start)>32*86400000)throw new Error('Проверь период до 32 дней');const s=await store.snapshot();return schedule(s.tracks,{...a,revisions:s.revisions});},
    '/revision':()=>store.recordRevision(a),'/revision/done':()=>store.closeRevision(a),
    '/queue':()=>store.queue(a.trackId,a.stage),'/queue/clear':()=>store.clearQueue(),'/claim':()=>store.claim(a.worker),'/heartbeat':()=>store.heartbeat(a),'/checkpoint':()=>store.checkpoint(a),'/finish':()=>store.finish(a),'/fail':()=>store.fail(a),'/retry':()=>store.retry(a.jobId),'/recover':()=>store.recover(a),'/track':()=>store.updateTrack(a),'/import':()=>store.importTracks(a.tracks),'/payment':()=>store.addPayment(a),'/event':()=>store.recordEvent(a),
    '/effect/begin':async()=>({reserved:await store.beginEffect(String(a.key).slice(0,300))}),'/effect/done':async()=>{await store.completeEffect(String(a.key),a.result);return {ok:true};}
  };
  if(!Object.hasOwn(routes,route))throw new Error('Неизвестный адрес');return routes[route]();
}
export {dispatch};
