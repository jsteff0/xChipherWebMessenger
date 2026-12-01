const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('nonstopProgress',{snapshot:()=>ipcRenderer.invoke('nonstop:progress-snapshot')});
