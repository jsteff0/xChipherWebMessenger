const {contextBridge,ipcRenderer}=require('electron');
const calls=['snapshot','settings','saveSettings','connectServer','copyServerKey','openWorkspace','localServer','pickRoot','pickProjectRoot','pickAudio','pickYtdlp','updateTrack','queue','clearQueue','runWorker','stopWorker','retry','recover','importTrello','previewTrello','applyTrello','getPlan','exportPlan','appendNotion','payment','recordRevision','closeRevision','connectGoogle','gmail','openLink','openProjects','reviewEvent'];
contextBridge.exposeInMainWorld('nonstop',Object.fromEntries(calls.map(name=>[name,arg=>ipcRenderer.invoke('nonstop:'+name,arg)])));
contextBridge.exposeInMainWorld('nonstopEvents',{status:fn=>{ipcRenderer.on('nonstop:status',(_e,message)=>fn(message));}});
