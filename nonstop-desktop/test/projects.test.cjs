const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {publishStems,folderName}=require('../src/projects.cjs');const {sha256}=require('../src/files.cjs');
test('Stems are saved inside the existing project; resume preserves audio and FL Studio files',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'n2k-project-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const root=path.join(dir,'downloads'),projectRoot=path.join(dir,'projects');await fs.mkdir(root);await fs.mkdir(path.join(projectRoot,'С418 - Far'),{recursive:true});
 const flp=path.join(projectRoot,'С418 - Far','song.flp');await fs.writeFile(flp,'existing-project');await fs.writeFile(path.join(root,'bass.wav'),'stem');
 const opts={root,projectRoot,job:{id:'job-1',track:{title:'С418 - Far'}},files:[{path:'bass.wav',sha256:await sha256(path.join(root,'bass.wav')),bytes:4,algorithm:41}]};
 const result=await publishStems(opts);assert.equal(result.stems,'С418 - Far/Stems');assert.equal(await fs.readFile(path.join(projectRoot,result.files[0].path),'utf8'),'stem');
 await publishStems(opts);assert.equal(await fs.readFile(flp,'utf8'),'existing-project');
 await fs.writeFile(path.join(projectRoot,result.files[0].path),'user-edited');await assert.rejects(publishStems(opts),/существует и отличается/);assert.equal(await fs.readFile(path.join(projectRoot,result.files[0].path),'utf8'),'user-edited');
});
test('project paths are compatible with Windows and reject links outside the project root',async t=>{
 assert.equal(folderName('A/B: song.'),'A_B_ song');assert.equal(folderName('CON'),'_CON');assert.throws(()=>folderName('..'));
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'n2k-link-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const root=path.join(dir,'downloads'),projectRoot=path.join(dir,'projects'),outside=path.join(dir,'outside');await fs.mkdir(root);await fs.mkdir(projectRoot);await fs.mkdir(outside);await fs.symlink(outside,path.join(projectRoot,'Song'));await fs.writeFile(path.join(root,'s.wav'),'s');await assert.rejects(publishStems({root,projectRoot,job:{id:'job',track:{title:'Song'}},files:[{path:'s.wav',algorithm:29,sha256:await sha256(path.join(root,'s.wav'))}]}),/за пределы/);
});
