const fs=require('node:fs/promises');
const path=require('node:path');
const {rootedPath,sha256,atomicJson}=require('./files.cjs');
function folderName(title){let name=String(title).normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').trim();name=[...name].slice(0,120).join('');if(!name||name==='.'||name==='..')throw new Error('Не задано имя проекта');if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))name='_'+name;return name;}
async function publishStems({root,projectRoot,job,files,signal}){
 await fs.mkdir(projectRoot,{recursive:true});
 const folder=folderName(job.track.title),published=[];
 for(const item of files){
  signal?.throwIfAborted();
  const source=await rootedPath(root,item.path);if(await sha256(source)!==item.sha256)throw new Error('Исходные stems изменились перед сохранением проекта');
  // Each job owns a subfolder. Never replace existing user audio or FL Studio files.
  const rel=path.posix.join(folder,'Stems',job.id,'mvsep-'+item.algorithm,path.basename(item.path));
  const target=await rootedPath(projectRoot,rel);await fs.mkdir(path.dirname(target),{recursive:true});
  try{await fs.copyFile(source,target,require('node:fs').constants.COPYFILE_EXCL);}catch(e){if(e.code!=='EEXIST')throw e;}
  if(await sha256(target)!==item.sha256)throw new Error('Файл в Stems уже существует и отличается: '+path.basename(target));
  published.push({...item,path:rel});
 }
 const result={folder,stems:folder+'/Stems',files:published};
 await atomicJson(await rootedPath(projectRoot,folder+'/Stems/'+job.id+'/manifest.json'),result);
 return result;
}
module.exports={folderName,publishStems};
