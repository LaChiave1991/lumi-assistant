const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {selectUploadFile}=require('../lib/qianwen-upload.cjs');
const MiB=1024*1024;
function fixture(t,size,{missing=false,fail=false}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-local-file-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'large.mp3');const fd=fs.openSync(file,'w');fs.ftruncateSync(fd,size);fs.closeSync(fd);
 const attrs={},calls=[];let detached=0,transferred=0;
 const el={files:[],setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k]};
 const input={evaluate:async(fn,arg)=>fn(el,arg)};
 const client={send:async(method,args)=>{calls.push({method,args});if(method==='DOM.getDocument')return{root:{nodeId:10}};if(method==='DOM.querySelector'){assert.equal(Object.keys(attrs).length,1,'bind exactly the chooser input');const [key,value]=Object.entries(attrs)[0];assert.ok(args.selector.includes(key)&&args.selector.includes(value));assert.notEqual(args.selector,'input[type=file]');return{nodeId:missing?0:27};}if(method==='DOM.setFileInputFiles'){assert.equal(args.nodeId,27);assert.deepEqual(args.files,[path.resolve(file)]);if(fail)throw Error('CDP selection failed');el.files=[{name:path.basename(file),size}];}return{};},detach:async()=>detached++};
 const chooser={element:()=>input,setFiles:async()=>{transferred++;if(size>=50*MiB)throw Error('old 50MiB transfer limit');el.files=[{name:path.basename(file),size}];}};
 const page={getByRole:()=>({count:async()=>1,click:async()=>{}}),waitForEvent:async()=>chooser,context:()=>({newCDPSession:async()=>client})};
 return{page,file,attrs,calls,get detached(){return detached},get transferred(){return transferred}};
}
for(const size of [MiB,50*MiB-1,50*MiB,148*MiB])test('local file '+size+' bytes bypasses the transport cap and cleans the exact chooser binding',async t=>{const f=fixture(t,size);const result=await selectUploadFile(f.page,f.file);assert.equal(result.size,size);assert.equal(f.transferred,0);assert.ok(f.calls.some(c=>c.method==='DOM.setFileInputFiles'));assert.equal(f.detached,1);assert.deepEqual(f.attrs,{});});
test('small files below 1MiB retain the proven chooser route',async t=>{const f=fixture(t,MiB-1);await selectUploadFile(f.page,f.file);assert.equal(f.transferred,1);assert.equal(f.calls.length,0);});
test('a missing bound file input is not replaced by a different input',async t=>{const f=fixture(t,50*MiB,{missing:true});await assert.rejects(selectUploadFile(f.page,f.file),/上传.*控件|文件.*控件/);assert.ok(!f.calls.some(c=>c.method==='DOM.setFileInputFiles'));assert.equal(f.detached,1);assert.deepEqual(f.attrs,{});});
test('CDP selection errors propagate and still clean marker and session',async t=>{const f=fixture(t,50*MiB,{fail:true});await assert.rejects(selectUploadFile(f.page,f.file),/CDP selection failed/);assert.equal(f.detached,1);assert.deepEqual(f.attrs,{});});
test('Qianwen scan accepts exact audio 500MiB/video 6GiB and rejects larger files',t=>{
 const vm=require('node:vm'),{createRequire}=require('node:module'),root=path.resolve(__dirname,'..'),file=path.join(root,'qianwen-audioread-auto.js'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw-limit-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const sizes={'audio.mp3':500*MiB,'audio-over.mp3':500*MiB+1,'video.mp4':6*1024*MiB,'video-over.mp4':6*1024*MiB+1};for(const n of Object.keys(sizes))fs.writeFileSync(path.join(dir,n),'x');
 const actual=createRequire(file),mockFs=Object.create(fs);mockFs.statSync=p=>{const s=fs.statSync(p);return sizes[path.basename(p)]===undefined?s:{...s,size:sizes[path.basename(p)]};};
 const box=vm.createContext({require:id=>id==='fs'?mockFs:actual(id),__dirname:root,process:{env:{QW_TARGET_DIR:dir,QW_V2_TASK_MODE:'1'},argv:['node',file],platform:process.platform},console:{log(){}},Buffer,URL,AbortController,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(file,'utf8').split('\nmain().catch')[0],box);
 const result=vm.runInContext('scanAudioFiles()',box);assert.deepEqual(Array.from(result.candidates,c=>path.basename(c.filePath)).sort(),['audio.mp3','video.mp4']);assert.deepEqual(Array.from(result.skipped,c=>path.basename(c.filePath)).sort(),['audio-over.mp3','video-over.mp4']);
});
