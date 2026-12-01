const {Worker}=require('./worker.cjs');const {Client}=require('./server.cjs');
const os=require('node:os');
let stopping=false;const worker=new Worker({client:new Client(process.env.NONSTOP_URL,process.env.NONSTOP_TOKEN),root:process.env.NONSTOP_PROJECTS,projectRoot:process.env.NONSTOP_OUTPUT_PROJECTS,workerId:process.env.NONSTOP_WORKER||os.hostname(),token:process.env.MVSEP_TOKEN,allowedHosts:(process.env.NONSTOP_AUDIO_HOSTS||'').split(',').filter(Boolean),ytDlp:process.env.YTDLP_PATH||'',onStatus:console.log});
for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{stopping=true;worker.stop();});
(async()=>{while(!stopping){try{await worker.runOnce();}catch(e){console.error(e.message);}if(!stopping)await new Promise(r=>setTimeout(r,5000));}})();
