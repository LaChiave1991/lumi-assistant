const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaskQueue } = require('../lib/task-queue.cjs');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(fn) { for (let i=0;i<200;i++) { if(fn()) return; await pause(5); } throw Error('condition timeout'); }
function fixture(t, overrides={}, options={}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-queue-'));
 const adapters={metadata:async task=>({title:task.input,sourceInfo:{title:task.input}}),
   download:async(task,ctx)=>{const file=path.join(task.outputDir,'audio.mp3');fs.writeFileSync(file,'audio');ctx.publishOutput(file);return {mediaPath:file};},
   transcribe:async(task,ctx)=>{const file=path.join(task.outputDir,'原文.md');fs.writeFileSync(file,'complete');ctx.publishOutput(file);return {originalPath:file};},
   ai:async()=>({}),...overrides};
 const queue=new TaskQueue({stateDir:path.join(root,'state'),rootDir:root,adapters,...options});
 t.after(async()=>{await queue.close();fs.rmSync(root,{recursive:true,force:true});});
 return {queue,root,adapters};
}
const enqueue=(q,input,type='download-transcribe-ai')=>q.enqueue([{input,kind:'url',type}],{outputDir:q.rootDir,downloadConcurrency:2});
test('a new submission after completion creates a fresh task instead of replaying old artifacts',async t=>{
 const {queue}=fixture(t);const first=enqueue(queue,'same-source','download').taskIds[0];await queue.whenIdle();
 const second=enqueue(queue,'same-source','download').taskIds[0];assert.notEqual(second,first);await queue.whenIdle();
 assert.equal(queue.snapshot().tasks.length,2);assert.equal(queue.snapshot().tasks.find(t=>t.id===first).status,'success');
});
test('a completed task is published before an unrelated blocked task completes',async t=>{
 const {queue}=fixture(t,{download:async(task,ctx)=>{if(task.input==='slow') await new Promise((resolve,reject)=>ctx.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));return {};} });
 const ids=enqueue(queue,'fast','download').taskIds;enqueue(queue,'slow','download');
 await until(()=>queue.snapshot().tasks.find(x=>x.id===ids[0])?.status==='success');
 assert.equal(queue.snapshot().active.length,1);
});
test('different stages overlap while each stage concurrency stays bounded',async t=>{
 let downloading=0,max=0,overlap=false;
 const {queue}=fixture(t,{download:async()=>{downloading++;max=Math.max(max,downloading);await pause(35);downloading--;return{};},
 transcribe:async()=>{if(downloading)overlap=true;await pause(20);return{};}});
 for(const input of ['a','b','c'])enqueue(queue,input,'download-transcribe');
 await queue.whenIdle();assert.equal(max,2);assert.equal(overlap,true);
});
test('stage outputs are visible while this task is still waiting for AI',async t=>{
 const {queue}=fixture(t,{ai:async(task,ctx)=>new Promise((r,j)=>ctx.signal.addEventListener('abort',()=>j(Error('aborted')),{once:true}))});
 const id=enqueue(queue,'author title').taskIds[0];
 await until(()=>queue.snapshot().tasks.find(t=>t.id===id)?.outputs.length===2);
 const task=queue.snapshot().tasks.find(t=>t.id===id);assert.notEqual(task.status,'success');assert.equal(task.title,'author title');
});
test('failed task does not block successful peers and keeps prior files',async t=>{
 const {queue}=fixture(t,{ai:async task=>{if(task.input==='bad')throw Error('AI failed');return{};}});
 enqueue(queue,'bad');enqueue(queue,'good');await queue.whenIdle();
 const tasks=queue.snapshot().tasks;assert.equal(tasks.find(t=>t.title==='bad').status,'failed');assert.equal(tasks.find(t=>t.title==='good').status,'success');
 assert.equal(tasks.find(t=>t.title==='bad').outputs.length,2);
});
test('cancel addresses only one task and does not delete published results',async t=>{
 const {queue}=fixture(t,{ai:async(task,ctx)=>{if(task.input==='stop')await new Promise((r,j)=>ctx.signal.addEventListener('abort',()=>j(Error('aborted')),{once:true}));return{};}});
 const id=enqueue(queue,'stop').taskIds[0];enqueue(queue,'keep');await until(()=>queue.snapshot().tasks.find(t=>t.id===id)?.outputs.length===2);
 queue.cancel(id);await queue.whenIdle();assert.equal(queue.snapshot().tasks.find(t=>t.id===id).status,'stopped');assert.equal(queue.snapshot().tasks.find(t=>t.title==='keep').status,'success');
});
test('tracking query changes do not enqueue the same BV/part twice',async t=>{
 const {queue}=fixture(t);const a=enqueue(queue,'https://www.bilibili.com/video/BV1aThi6AEAC/?p=1&spm_id_from=foo','download');
 const b=enqueue(queue,'https://www.bilibili.com/video/BV1aThi6AEAC/?p=1&spm_id_from=bar','download');
 assert.deepEqual(a.taskIds,b.taskIds);assert.equal(queue.snapshot().tasks.length,1);
 const c=enqueue(queue,'https://www.bilibili.com/video/BV1aThi6AEAC/?p=2','download');assert.notEqual(c.taskIds[0],a.taskIds[0]);await queue.whenIdle();
});
test('author metadata is required and no fake title fallback is allowed',async t=>{
 const {queue}=fixture(t,{metadata:async()=>({title:''})});enqueue(queue,'https://example.test/video','download');await queue.whenIdle();
 assert.equal(queue.snapshot().tasks[0].status,'failed');assert.equal(queue.snapshot().tasks[0].title,'');
});
test('snapshots and persisted queue do not contain API keys',async t=>{
 const {queue,root}=fixture(t);queue.enqueue([{input:'a',kind:'url',type:'download'}],{outputDir:root,aiApiKey:'VERY_SECRET'});await queue.whenIdle();
 assert.equal(JSON.stringify(queue.snapshot()).includes('VERY_SECRET'),false);assert.equal(fs.readFileSync(path.join(root,'state','queue.json'),'utf8').includes('VERY_SECRET'),false);
});
test('published temporary and incomplete HTML are rejected',async t=>{
 const {queue}=fixture(t,{download:async(task,ctx)=>{const f=path.join(task.outputDir,'file.part');fs.writeFileSync(f,'partial');ctx.publishOutput(f);return{};}});
 enqueue(queue,'a','download');await queue.whenIdle();assert.equal(queue.snapshot().tasks[0].outputs.length,0);assert.equal(queue.snapshot().tasks[0].status,'failed');
});
test('restart restores checkpoints and retries AI without re-downloading',async t=>{
 const {queue,root,adapters}=fixture(t,{ai:async()=>{throw Error('AI failed');}});const id=enqueue(queue,'a').taskIds[0];await queue.whenIdle();await queue.close();
 let downloads=0;const other=new TaskQueue({stateDir:path.join(root,'state'),rootDir:root,adapters:{...adapters,download:async()=>{downloads++;return{};},ai:async()=>({})}});
 t.after(()=>other.close());other.retry(id);await other.whenIdle();assert.equal(downloads,0);assert.equal(other.snapshot().tasks[0].status,'success');
});
test('different cid values cannot silently deduplicate distinct Bili parts',async t=>{
 const {queue}=fixture(t);const a=enqueue(queue,'https://www.bilibili.com/video/BV1aThi6AEAC/?cid=11','download');
 const b=enqueue(queue,'https://www.bilibili.com/video/BV1aThi6AEAC/?cid=22','download');assert.notEqual(a.taskIds[0],b.taskIds[0]);await queue.whenIdle();
});
test('restored task keeps original model and prompt instead of latest global settings',async t=>{
 const {queue,root,adapters}=fixture(t);queue.enqueue([{input:'a',kind:'url',type:'download'}],{outputDir:root,aiProvider:'api',aiApiBaseUrl:'https://old.test/v1',aiApiModel:'OLD',aiSummaryPrompt:'ORIGINAL',aiApiKey:'OLD_SECRET'});
 await queue.whenIdle();await queue.close();const other=new TaskQueue({rootDir:root,stateDir:path.join(root,'state'),adapters,configProvider:()=>({aiProvider:'api',aiApiBaseUrl:'https://new.test/v1',aiApiModel:'NEW',aiSummaryPrompt:'REPLACEMENT',aiApiKey:'NEW_SECRET'})});t.after(()=>other.close());
 assert.equal(other.tasks[0].config.aiApiModel,'OLD');assert.equal(other.tasks[0].config.aiSummaryPrompt,'ORIGINAL');assert.equal(other.tasks[0].config.aiApiKey,undefined);
});
