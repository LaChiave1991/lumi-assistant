const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createAdapters}=require('../lib/task-adapters.cjs');
function fixture(t,input,error,signal){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-title-fallback-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const calls=[];const app=createAdapters({rootDir:dir,browserReuse:false,resolveSource:async()=>{throw error;},runProcess:async(cmd,args)=>{
  calls.push({cmd,args});fs.writeFileSync(args[args.indexOf('-o')+1].replace('%(ext)s','mp3'),'fixture');return{stdout:''};
 }});t.after(()=>app.close());
 return {app,calls,task:{id:'sample',input,kind:'url',type:'download-transcribe',mode:'audio',outputDir:dir,config:{}},ctx:{signal}};
}
test('failed title query proceeds to the original URL download, preserving its part',async t=>{
 const input='https://www.bilibili.com/video/BV1qatf6YEj7/?p=2',f=fixture(t,input,Error('Bilibili metadata HTTP 412'));
 Object.assign(f.task,await f.app.metadata(f.task,f.ctx));
 assert.equal(f.task.sourceInfo.rawTitle,null);assert.equal(f.task.sourceInfo.titlePending,true);
 const result=await f.app.download(f.task,f.ctx);
 assert.equal(f.calls[0].args.at(-1),input);assert.equal(f.calls[0].cmd,'yt-dlp');assert.match(result.mediaPath,/BV1qatf6YEj7.*\.mp3$/);
});
test('cannot skip cancelled, explicitly invalid or unverified cid metadata',async t=>{
 const abort=AbortSignal.abort(Error('stopped'));
 for(const [url,error,signal] of [
 ['https://youtu.be/test12345',Error('stopped'),abort],
 ['https://www.bilibili.com/video/BV1qatf6YEj7/?p=2',Object.assign(Error('invalid part'),{code:'LUMI-INVALID-PART'})],
 ['https://www.bilibili.com/video/BV1qatf6YEj7/?cid=99',Error('HTTP 412')],
 ['https://fs.blog/knowledge-project-podcast/example/',Error('audio source unknown')],
 ['https://youtu.be/test12345',Error('YouTube 登录文件格式不正确')]
 ]){
  const f=fixture(t,url,error,signal);await assert.rejects(f.app.metadata(f.task,f.ctx),e=>e===(signal?.reason||error));assert.equal(f.calls.length,0);
 }
});
