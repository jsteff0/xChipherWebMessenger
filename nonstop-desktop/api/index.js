const crypto=require('node:crypto');
const {PgStore}=require('../src/pg-store.cjs');
let store;
module.exports=async function handler(req,res){
  res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');
  try{
    const token=process.env.NONSTOP_TOKEN;if(!token||token.length<32||!process.env.DATABASE_URL){res.statusCode=503;return res.end(JSON.stringify({error:'Сервер ещё не настроен'}));}
    const got=Buffer.from(String(req.headers.authorization||'')),want=Buffer.from('Bearer '+token);
    // Desktop/worker clients authenticate outside the browser. No cross-origin browser API.
    if(req.headers.origin||got.length!==want.length||!crypto.timingSafeEqual(got,want)){res.statusCode=401;return res.end(JSON.stringify({error:'Нет доступа'}));}
    store??=PgStore.open(process.env.DATABASE_URL);
    const u=new URL(req.url,'http://localhost'),route=u.searchParams.get('route')||u.pathname.replace(/^\/api/,'');
    if(req.method==='GET'&&route==='/snapshot')return res.end(JSON.stringify(await store.snapshot()));
    if(req.method!=='POST'){res.statusCode=404;return res.end('{}');}
    const a=typeof req.body==='string'?JSON.parse(req.body):req.body||{};if(JSON.stringify(a).length>1000000||!a||typeof a!=='object'||Array.isArray(a))throw new Error('Некорректный запрос');
    const routes={
      '/revision':()=>store.recordRevision(a),'/revision/done':()=>store.closeRevision(a),
      '/queue':()=>store.queue(a.trackId,a.stage),'/queue/clear':()=>store.clearQueue(),'/claim':()=>store.claim(a.worker),'/heartbeat':()=>store.heartbeat(a),'/checkpoint':()=>store.checkpoint(a),'/finish':()=>store.finish(a),'/fail':()=>store.fail(a),'/retry':()=>store.retry(a.jobId),'/recover':()=>store.recover(a),'/track':()=>store.updateTrack(a),'/import':()=>store.importTracks(a.tracks),'/payment':()=>store.addPayment(a),'/event':()=>store.recordEvent(a),
      '/effect/begin':async()=>({reserved:await store.beginEffect(String(a.key).slice(0,300))}),'/effect/done':async()=>{await store.completeEffect(String(a.key),a.result);return {ok:true};}
    };
    if(!Object.hasOwn(routes,route)){res.statusCode=404;return res.end('{}');}res.end(JSON.stringify(await routes[route]()));
  }catch(e){res.statusCode=400;res.end(JSON.stringify({error:/^([а-яА-ЯЁё])/.test(e.message)?e.message:'Ошибка сервера. Проверь подключение базы и журнал Vercel.'}));}
};
