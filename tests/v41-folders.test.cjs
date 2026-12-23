const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {TaskQueue}=require('../lib/task-queue.cjs');
function temp(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-folders-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
test('folder timestamp uses Beijing first-start time, independent of the host timezone',()=>{
 const {formatStartTime}=require('../lib/task-folder-policy.cjs');assert.equal(formatStartTime('2026-10-14T16:30:05.000Z'),'2026-10-15_00-30-05');assert.throws(()=>formatStartTime('invalid'),/时间/);
});
test('title naming sanitizes Windows characters, bounds long paths, and preserves the time suffix',t=>{
 const {folderName}=require('../lib/task-folder-policy.cjs');const name=folderName('作者: 标题/完整?版','2026-10-14T08:30:05.000Z',temp(t));assert.match(name,/作者_ 标题_完整_版_2026-10-14_16-30-05$/);assert.ok(!/[<>:"/\\|?*]/.test(name));
 const long=folderName('标题'.repeat(200),'2026-10-14T08:30:05.000Z','C:\\out');assert.ok(long.length<=100);assert.ok(long.endsWith('_2026-10-14_16-30-05'));assert.throws(()=>folderName('标题','2026-10-14T08:30:05Z','x'.repeat(200)),/路径过长/);
});
test('same-title same-second tasks allocate distinct directories without overwriting',t=>{
 const {allocateTaskFolder}=require('../lib/task-folder-policy.cjs');const root=temp(t),time='2026-10-14T08:30:05Z';
 const a=allocateTaskFolder(root,'作者标题',time);fs.writeFileSync(path.join(a,'keep'),'original');const b=allocateTaskFolder(root,'作者标题',time);assert.equal(b,a+'_2');assert.equal(fs.readFileSync(path.join(a,'keep'),'utf8'),'original');
 const other=path.join(root,'file-case');fs.mkdirSync(other);const file=path.join(other,require('../lib/task-folder-policy.cjs').folderName('作者标题',time,other));fs.writeFileSync(file,'keep file');assert.equal(allocateTaskFolder(other,'作者标题',time),file+'_2');assert.equal(fs.readFileSync(file,'utf8'),'keep file');
});
test('queue finalizes title directory before source.json and publication, and retry never renames it',async t=>{
 const root=temp(t),stateDir=path.join(root,'state'),out=path.join(root,'out');let fail=true;
 const adapters={metadata:async(task,ctx)=>{ctx.finalizeOutputDir('作者原标题');fs.writeFileSync(path.join(task.outputDir,'source.json'),'metadata');return{title:'作者原标题'};},download:async(task,ctx)=>{const file=path.join(task.outputDir,'audio.mp3');fs.writeFileSync(file,'audio');ctx.publishOutput(file);return{mediaPath:file};},transcribe:async(task,ctx)=>{const file=path.join(task.outputDir,'original.md');fs.writeFileSync(file,'original');ctx.publishOutput(file);return{originalPath:file};},ai:async()=>{if(fail)throw Error('AI unavailable');return{};}};
 const q=new TaskQueue({rootDir:root,stateDir,adapters});t.after(()=>q.close());const id=q.enqueue([{input:'url',kind:'url',type:'download-transcribe-ai'}],{outputDir:out}).taskIds[0];q.tasks[0].createdAt='2000-01-01T00:00:00.000Z';await q.whenIdle();
 const before=q.snapshot().tasks[0];assert.equal(before.status,'failed');assert.match(path.basename(before.outputDir),/^作者原标题_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);assert.ok(!before.startedAt.startsWith('2000'));assert.ok(before.outputs.every(f=>f.startsWith(before.outputDir+path.sep)));assert.ok(fs.existsSync(path.join(before.outputDir,'source.json')));
 fail=false;q.retry(id,{stage:'ai'});await q.whenIdle();const after=q.snapshot().tasks[0];assert.equal(after.outputDir,before.outputDir);assert.equal(after.startedAt,before.startedAt);assert.equal(after.status,'success');assert.equal(fs.existsSync(path.join(out,id)),false);
});
test('old history retains its ID directory and new MD work never moves the input',async t=>{
 const root=temp(t),stateDir=path.join(root,'state');fs.mkdirSync(stateDir);const old=path.join(root,'legacy-id');fs.mkdirSync(old);const media=path.join(old,'keep.mp3');fs.writeFileSync(media,'keep');
 fs.writeFileSync(path.join(stateDir,'queue.json'),JSON.stringify({tasks:[{id:'legacy-id',title:'旧原标题',input:'old',kind:'url',type:'download',status:'success',outputDir:old,workDir:path.join(old,'.work'),outputs:[media],artifacts:{mediaPath:media},completedStages:['metadata','download'],config:{},logs:[]}]}));
 const md=path.join(root,'我的原文.md');fs.writeFileSync(md,'完整原文');const q=new TaskQueue({rootDir:root,stateDir,adapters:{metadata:async()=>({title:'我的原文'}),ai:async task=>{assert.equal(task.artifacts.originalPath,md);return{};}}});t.after(()=>q.close());
 q.enqueue([{input:md,kind:'markdown',type:'summarize-markdown'}],{outputDir:path.join(root,'out')});await q.whenIdle();assert.equal(q.tasks[0].outputDir,old);assert.equal(fs.readFileSync(media,'utf8'),'keep');assert.equal(fs.readFileSync(md,'utf8'),'完整原文');assert.match(path.basename(q.tasks[1].outputDir),/^我的原文_\d/);
});
test('actual metadata adapter writes source.json only into the finalized title directory',async t=>{
 const {createAdapters}=require('../lib/task-adapters.cjs');const root=temp(t);
 const actual=createAdapters({rootDir:path.resolve(__dirname,'..'),resolveSource:async()=>({title:'真实作者标题',sourceInfo:{title:'真实作者标题'}})});
 const q=new TaskQueue({rootDir:root,stateDir:path.join(root,'state'),adapters:{metadata:actual.metadata,download:async()=>({}),close:()=>actual.close()}});t.after(()=>q.close());
 const id=q.enqueue([{input:'https://example.test/video',kind:'url',type:'download'}],{outputDir:path.join(root,'out')}).taskIds[0];await q.whenIdle();const task=q.tasks[0];
 assert.equal(task.status,'success');assert.equal(JSON.parse(fs.readFileSync(path.join(task.outputDir,'source.json'),'utf8')).title,'真实作者标题');assert.equal(fs.existsSync(path.join(root,'state','pending',id)),false);
});
test('restart restores first-start time and finalized folder before retrying',async t=>{
 const root=temp(t),stateDir=path.join(root,'state');const md=path.join(root,'source.md');fs.writeFileSync(md,'original');
 const a=new TaskQueue({rootDir:root,stateDir,adapters:{metadata:async()=>({title:'重启标题'}),ai:async()=>{throw Error('temporary failure');}}});
 const id=a.enqueue([{input:md,kind:'markdown',type:'summarize-markdown'}],{outputDir:path.join(root,'out')}).taskIds[0];await a.whenIdle();const first=a.snapshot().tasks[0];await a.close();
 const b=new TaskQueue({rootDir:root,stateDir,adapters:{ai:async()=>({})}});t.after(()=>b.close());b.retry(id,{stage:'ai'});await b.whenIdle();const last=b.snapshot().tasks[0];assert.equal(last.outputDir,first.outputDir);assert.equal(last.startedAt,first.startedAt);assert.equal(last.status,'success');
});
test('an unassigned pending task can retry with a shorter output root while keeping its first-start time',async t=>{
 const root=temp(t);const q=new TaskQueue({rootDir:root,stateDir:path.join(root,'state'),adapters:{metadata:async()=>({title:'原标题'}),download:async()=>({})}});t.after(()=>q.close());
 const id=q.enqueue([{input:'long-root',kind:'url',type:'download'}],{outputDir:path.join(root,'a'.repeat(180))}).taskIds[0];await q.whenIdle();assert.equal(q.tasks[0].status,'failed');assert.match(q.tasks[0].error,/路径过长/);const first=q.tasks[0].startedAt;
 q.retry(id,{config:{outputDir:path.join(root,'out')}});await q.whenIdle();assert.equal(q.tasks[0].status,'success');assert.equal(q.tasks[0].startedAt,first);assert.equal(path.dirname(q.tasks[0].outputDir),path.join(root,'out'));
});
