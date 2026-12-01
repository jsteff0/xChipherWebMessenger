const http=require('node:http');
const crypto=require('node:crypto');
const path=require('node:path');
const {Store}=require('./store.cjs');

async function createServer({file,token,host='127.0.0.1',port=0,seed,allowRemote=false}) {
  if(typeof token!=='string'||token.length<32)throw new Error('Для сервера нужен ключ не короче 32 символов');
  if(!['127.0.0.1','::1'].includes(host)&&!allowRemote)throw new Error('Внешний доступ включается только за HTTPS-прокси');
  const store=await Store.open(file,{seed});
  const routes={
    '/queue':a=>store.queue(a.trackId,a.stage),'/queue/clear':()=>store.clearQueue(),'/claim':a=>store.claim(a.worker),'/heartbeat':a=>store.heartbeat(a),
    '/checkpoint':a=>store.checkpoint(a),'/finish':a=>store.finish(a),'/fail':a=>store.fail(a),
    '/retry':a=>store.retry(a.jobId),'/recover':a=>store.recover(a),'/track':a=>store.updateTrack(a),
    '/import':a=>store.importTracks(a.tracks),'/payment':a=>store.addPayment(a),
    '/revision':a=>store.recordRevision(a),'/revision/done':a=>store.closeRevision(a),
    '/effect/begin':a=>({reserved:store.beginEffect(String(a.key).slice(0,300))}),
    '/effect/done':a=>{store.completeEffect(String(a.key),a.result);return {ok:true};},
    '/event':a=>store.tx(()=>{if(!['gmail_notice','gmail_reviewed','notion_export'].includes(a.kind))throw new Error('Неизвестный тип события');
      store.event(a.kind,a.trackId||null,a.body,String(a.id||crypto.randomUUID()).slice(0,150));return {ok:true};})
  };
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');
    try{
      const offered=Buffer.from(String(req.headers.authorization||''));const expected=Buffer.from('Bearer '+token);
      if(req.headers.origin||offered.length!==expected.length||!crypto.timingSafeEqual(offered,expected)){res.writeHead(401);return res.end(JSON.stringify({error:'Нет доступа'}));}
      const url=new URL(req.url,'http://localhost');
      if(req.method==='GET'&&url.pathname==='/snapshot')return res.end(JSON.stringify(store.snapshot()));
      if(req.method!=='POST'||!Object.hasOwn(routes,url.pathname)){res.writeHead(404);return res.end('{}');}
      let chunks=[],size=0;for await(const c of req){size+=c.length;if(size>1000000)throw new Error('Слишком большой запрос');chunks.push(c);}
      const a=JSON.parse(Buffer.concat(chunks).toString()||'{}');
      if(!a||typeof a!=='object'||Array.isArray(a))throw new Error('Некорректный запрос');
      const result=await routes[url.pathname](a);res.end(JSON.stringify(result===undefined?{ok:true}:result));
    }catch(e){if(!res.headersSent)res.writeHead(400);res.end(JSON.stringify({error:e.message}));}
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);}).catch(e=>{store.close();throw e;});
  return {server,store,url:`http://${host==='::1'?'[::1]':host}:${server.address().port}`,close:()=>new Promise(resolve=>server.close(()=>{store.close();resolve();}))};
}
class Client {
  constructor(url,token){const u=new URL(url);if(u.username||u.password||u.search||u.hash)throw new Error('Укажи адрес API без параметров');
    if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))throw new Error('Для удалённого сервера нужен HTTPS');
    this.url=u.origin+u.pathname.replace(/\/$/,'');this.token=token;
  }
  async call(route,args){const r=await fetch(this.url+route,{method:args===undefined?'GET':'POST',headers:{Authorization:'Bearer '+this.token,'Content-Type':'application/json'},body:args===undefined?undefined:JSON.stringify(args),signal:AbortSignal.timeout(15000),redirect:'error'});
    const data=await r.json();if(!r.ok)throw new Error(data.error||`Сервер: ${r.status}`);return data;}
}
if(require.main===module) {
  const token=process.env.NONSTOP_TOKEN;
  createServer({file:path.join(process.env.NONSTOP_DATA||'./state','queue.sqlite'),token,host:process.env.NONSTOP_HOST||'127.0.0.1',port:Number(process.env.PORT||43127),allowRemote:process.env.NONSTOP_ALLOW_REMOTE==='1'})
    .then(s=>{console.log('Nonstop2k coordinator listening');for(const sig of ['SIGINT','SIGTERM'])process.on(sig,async()=>{await s.close();process.exit(0);});}).catch(e=>{console.error(e.message);process.exit(1);});
}
module.exports={createServer,Client};
