const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {FeishuBridge}=require('../lib/feishu-bridge.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v42-commands-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const sent=[],cancelled=[],retried=[];const queue=new EventEmitter();queue.tasks=[];queue.snapshot=()=>({tasks:queue.tasks});queue.cancel=id=>{const selected=queue.tasks.filter(x=>(!id||x.id===id)&&['queued','running'].includes(x.status));for(const task of selected){cancelled.push(task.id);task.status='stopped';}return{taskIds:selected.map(t=>t.id)};};queue.retry=(id,options)=>{retried.push({id,options});queue.tasks.find(x=>x.id===id).status='queued';return{taskIds:[id]};};const cli={check:async()=>({ready:true,ownerOpenId:'ou_owner',botOpenId:'ou_bot',appId:'app'}),listen:()=>({ready:Promise.resolve(),close:async()=>{}}),sendText:async data=>{sent.push(data);},sendFile:async()=>{}};const make=()=>new FeishuBridge({queue,cli,stateDir:root,getConfig:()=>({feishuProgressIntervalSeconds:5}),timers:{setInterval:()=>1,clearInterval:()=>{},setTimeout,clearTimeout}});const bridge=make();t.after(()=>bridge.stop());return{root,queue,cli,sent,cancelled,retried,bridge,make};}
const event=(content,id='om_command')=>({message_id:id,sender_id:'ou_owner',chat_id:'oc_owner',chat_type:'p2p',message_type:'text',content});
test('stop all cancels queued and running jobs, leaves terminal records and deduplicates command',async t=>{
 const f=fixture(t);f.queue.tasks=[{id:'a',status:'running'},{id:'b',status:'queued'},{id:'c',status:'success'},{id:'d',status:'failed'}];await f.bridge.start();await f.bridge.receive(event('全部停止'));await f.bridge.receive(event('全部停止'));assert.deepEqual(f.cancelled,['a','b']);assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/2.*停止|停止.*2/);assert.equal(f.queue.tasks[2].status,'success');
});
test('retry latest failure preserves checkpoints and does not choose a later successful or stopped task',async t=>{
 const f=fixture(t);f.queue.tasks=[{id:'old',status:'failed',finishedAt:'2026-10-14T01:00:00Z'},{id:'last',title:'原任务',status:'failed',finishedAt:'2026-10-14T03:00:00Z',completedStages:['metadata','download','transcribe'],outputs:[]},{id:'success',status:'success',finishedAt:'2026-10-14T05:00:00Z'},{id:'stopped',status:'stopped',finishedAt:'2026-10-14T06:00:00Z'}];await f.bridge.start();await f.bridge.receive(event('重试上一个任务'));assert.equal(f.retried.length,1);assert.equal(f.retried[0].id,'last');assert.equal(f.retried[0].options.stage,undefined);assert.deepEqual(f.queue.tasks[1].completedStages,['metadata','download','transcribe']);assert.match(f.sent[0].text,/未完成|继续/);
});
test('no failed task is a helpful reply without creating a task',async t=>{const f=fixture(t);await f.bridge.start();await f.bridge.receive(event('重试上一个任务'));assert.equal(f.retried.length,0);assert.match(f.sent[0]?.text||'',/没有.*失败/);});
test('commands require exact text, owner private chat and are not executed for other senders',async t=>{
 const f=fixture(t);f.queue.tasks=[{id:'a',status:'running'}];await f.bridge.start();for(const e of [event('请全部停止'),{...event('全部停止','om_other'),sender_id:'ou_other'},{...event('全部停止','om_group'),chat_type:'group'},{...event('全部停止','om_bot'),sender_id:'ou_bot'}])await f.bridge.receive(e);assert.equal(f.cancelled.length,0);assert.equal(f.sent.length,0);
});
test('persisted commands are not replayed against newly created jobs after restart',async t=>{
 const f=fixture(t);f.queue.tasks=[{id:'a',status:'running'}];await f.bridge.start();await f.bridge.receive(event('全部停止'));await f.bridge.stop();f.queue.tasks.push({id:'new',status:'queued'});const next=f.make();t.after(()=>next.stop());await next.start();await next.receive(event('全部停止'));assert.deepEqual(f.cancelled,['a']);assert.equal(f.queue.tasks[1].status,'queued');
});
test('synchronous queue update during cancel cannot race the final command reply',async t=>{
 const f=fixture(t);f.queue.tasks=[{id:'a',status:'running'}];const cancel=f.queue.cancel;f.queue.cancel=id=>{const result=cancel(id);f.queue.emit('update');return result;};await f.bridge.start();await f.bridge.receive(event('全部停止'));assert.match(f.sent[0].text,/已请求停止全部 1/);assert.equal(f.sent.length,1);
});
test('real queue retry command re-executes only AI after checkpointed download and transcription',async t=>{
 const f=fixture(t);const {TaskQueue}=require('../lib/task-queue.cjs');const calls={download:0,transcribe:0,ai:0};
 const config={outputDir:path.join(f.root,'output'),feishuProgressIntervalSeconds:5};
 const queue=new TaskQueue({rootDir:f.root,stateDir:path.join(f.root,'queue'),configProvider:()=>config,adapters:{
  metadata:async()=>({title:'命令续跑验证'}),
  download:async task=>{calls.download++;const file=path.join(task.workDir,'audio.mp3');fs.writeFileSync(file,'media');return{mediaPath:file};},
  transcribe:async task=>{calls.transcribe++;const file=path.join(task.outputDir,'original.md');fs.writeFileSync(file,'actual fixture transcript');return{originalPath:file};},
  ai:async task=>{calls.ai++;if(calls.ai===1)throw Error('fixture AI failure');const file=path.join(task.outputDir,'article.html');fs.writeFileSync(file,'<!doctype html><html><head></head><body>complete</body></html>');return{htmlPath:file};},close:async()=>{}
 }});t.after(()=>queue.close());queue.enqueue([{input:'https://example.test/source',kind:'url',type:'download-transcribe-ai'}],config);await queue.whenIdle();assert.equal(queue.tasks[0].status,'failed');
 const bridge=new FeishuBridge({queue,cli:f.cli,stateDir:path.join(f.root,'real-bridge'),getConfig:()=>config,timers:{setInterval:()=>1,clearInterval:()=>{},setTimeout,clearTimeout}});t.after(()=>bridge.stop());await bridge.start();await bridge.receive(event('重试上一个任务'));await queue.whenIdle();
 assert.equal(queue.tasks[0].status,'success');assert.deepEqual(calls,{download:1,transcribe:1,ai:2});
});
test('extra link allowlist does not grant owner-only queue control commands',async t=>{
 const f=fixture(t);f.queue.tasks=[{id:'a',status:'running'}];f.bridge.getConfig=()=>({feishuAllowedSenders:['ou_owner','ou_other']});await f.bridge.start();await f.bridge.receive({...event('全部停止'),sender_id:'ou_other'});assert.equal(f.cancelled.length,0);assert.equal(f.sent.length,0);
});
