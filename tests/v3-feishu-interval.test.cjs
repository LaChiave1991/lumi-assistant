const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {EventEmitter} = require('node:events');
const {normalizeProgressInterval, validProgressInterval, MAX_INTERVAL_SECONDS} = require('../lib/feishu-progress-policy.cjs');
const {FeishuBridge} = require('../lib/feishu-bridge.cjs');

function fixture(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-interval-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const queue = new EventEmitter();
  queue.tasks = [];
  queue.snapshot = () => ({tasks:queue.tasks});
  queue.enqueue = inputs => {
    const id = 'task-1';
    queue.tasks.push({...inputs[0], id, title:'作者原题', status:'running', stage:'下载', outputs:[], outputDir:root});
    return {taskIds:[id]};
  };
  const active = new Map(), scheduled = [], cleared = [], sent = [], files = [];
  let sequence = 0, listens = 0, closes = 0;
  const cli = {
    check:async()=>({ready:true,ownerOpenId:'ou_owner',botOpenId:'ou_bot'}),
    listen:()=>{listens++;return {ready:Promise.resolve(),close:async()=>{closes++;}};},
    sendText:async value=>{sent.push(value);}, sendFile:async value=>{files.push(value);}
  };
  const timers = {setInterval:(fn,ms)=>{const id=++sequence;active.set(id,fn);scheduled.push(ms);return id;},
    clearInterval:id=>{cleared.push(id);active.delete(id);},setTimeout,clearTimeout};
  const bridge = new FeishuBridge({queue,cli,stateDir:path.join(root,'state'),getConfig:()=>config,timers});
  t.after(()=>bridge.stop());
  return {bridge,config,cli,queue,active,scheduled,cleared,sent,files,root,listens:()=>listens,closes:()=>closes};
}
const event = {message_id:'om_link',chat_id:'oc_owner',sender_id:'ou_owner',chat_type:'p2p',message_type:'text',content:'https://www.bilibili.com/video/BV1aThi6AEAC/'};

test('interval defaults to five seconds and accepts integer values not divisible by five',()=>{
  assert.equal(normalizeProgressInterval(undefined),5);
  for(const value of [5,8,10,30,60,MAX_INTERVAL_SECONDS]) {assert.equal(validProgressInterval(value),true);assert.equal(normalizeProgressInterval(value),value);}
  assert.equal(normalizeProgressInterval('8'),8);
});
test('invalid and overflowing timer values are rejected and damaged configuration falls back safely',()=>{
  for(const value of ['',null,true,false,NaN,Infinity,0,-1,4,5.5,'not-a-number',MAX_INTERVAL_SECONDS+1]) {
    assert.equal(validProgressInterval(value),false,String(value));assert.equal(normalizeProgressInterval(value),5);
  }
});
test('default listening interval is 5000 milliseconds',async t=>{const f=fixture(t);await f.bridge.start();assert.deepEqual(f.scheduled,[5000]);assert.equal(f.bridge.status().intervalSeconds,5);});
test('saved eight-second interval drives timer, receipt and progress message',async t=>{
  const f=fixture(t,{feishuProgressIntervalSeconds:8});await f.bridge.start();await f.bridge.receive(event);
  assert.deepEqual(f.scheduled,[8000]);assert.match(f.sent[0].text,/每 8 秒/);
  await f.bridge.tick();assert.match(f.sent[1].text,/8 秒进度同步/);
});
test('hot save replaces just the timer and preserves consumer, active task and events',async t=>{
  const f=fixture(t);await f.bridge.start();await f.bridge.receive(event);const task=f.queue.tasks[0],consumer=f.bridge.consumer;
  f.config.feishuProgressIntervalSeconds=8;await f.bridge.configure();
  assert.deepEqual(f.scheduled,[5000,8000]);assert.equal(f.cleared.length,1);assert.equal(f.active.size,1);
  assert.equal(f.listens(),1);assert.equal(f.closes(),0);assert.equal(f.bridge.consumer,consumer);assert.equal(f.queue.tasks[0],task);
  assert.equal(f.queue.listenerCount('update'),1);assert.equal(f.bridge.status().intervalSeconds,8);
  await f.bridge.configure();assert.equal(f.scheduled.length,2);
});
test('disabled configuration does not create a timer or start a consumer',async t=>{
  const f=fixture(t,{feishuProgressIntervalSeconds:30});await f.bridge.configure();assert.equal(f.active.size,0);assert.equal(f.listens(),0);
  await f.bridge.start();await f.bridge.stop();f.config.feishuProgressIntervalSeconds=60;await f.bridge.configure();
  assert.equal(f.active.size,0);assert.equal(f.listens(),1);assert.equal(f.bridge.status().intervalSeconds,60);
});
test('configuration changed during connection is used once readiness completes',async t=>{
  const f=fixture(t);let resolve;f.cli.check=()=>new Promise(r=>{resolve=r;});const started=f.bridge.start();
  f.config.feishuProgressIntervalSeconds=8;await f.bridge.configure();assert.equal(f.active.size,0);
  resolve({ready:true,ownerOpenId:'ou_owner',botOpenId:'ou_bot'});await started;assert.deepEqual(f.scheduled,[8000]);
});
test('long progress interval never delays immediate completed documents and task notifications',async t=>{
  const f=fixture(t,{feishuProgressIntervalSeconds:3600});await f.bridge.start();await f.bridge.receive(event);
  const file=path.join(f.root,'作者原题_原文.md');fs.writeFileSync(file,'完整原文');f.queue.tasks[0].outputs.push(file);f.queue.tasks[0].status='success';
  await f.bridge._refresh();assert.equal(f.files.length,1);assert.ok(f.sent.some(value=>value.text.includes('任务完成')));
  assert.equal(f.sent.filter(value=>value.text.includes('秒进度同步')).length,0);
});

test('real Node timer sends at five seconds then applies eight seconds without reconnecting', {timeout:25000}, async t=>{
  const f=fixture(t);f.bridge.timers=globalThis;let resolveNext;
  f.cli.sendText=async value=>{f.sent.push(value);if(value.text.includes('秒进度同步'))resolveNext?.(performance.now());};
  const next=()=>new Promise(resolve=>{resolveNext=resolve;});
  const first=next(),startedAt=performance.now();await f.bridge.start();await f.bridge.receive(event);
  const firstAt=await first;assert.ok(firstAt-startedAt>=4700&&firstAt-startedAt<8000,`first=${firstAt-startedAt}ms`);
  const second=next();f.config.feishuProgressIntervalSeconds=8;const savedAt=performance.now();await f.bridge.configure();
  const secondAt=await second;assert.ok(secondAt-savedAt>=7700&&secondAt-savedAt<11000,`second=${secondAt-savedAt}ms`);
  assert.equal(f.listens(),1);assert.equal(f.closes(),0);assert.match(f.sent.at(-1).text,/8 秒进度同步/);
});
