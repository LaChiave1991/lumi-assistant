const test=require('node:test'),assert=require('node:assert/strict');
function fixture({blocked=false,actualFails=false,disabled=false}={}){
 let open=true,submits=0,keys=0,time=0;const order=[];
 const close={isVisible:async()=>open,click:async()=>{order.push('close');open=false;},waitFor:async()=>{assert.equal(open,false);}};
 const run={waitFor:async()=>{},isEnabled:async()=>!disabled,click:async opts=>{if(opts?.trial){order.push('trial');assert.equal(open,false);if(blocked)throw Error('Edit JSON schema intercepts pointer events');return;}order.push('click');submits++;if(actualFails)throw Error('click delivery uncertain');}};
 return{page:{getByRole:(r,o)=>o.name==='Close run settings panel'?close:run},input:{press:async key=>{assert.equal(key,'Control+Enter');keys++;order.push('key');}},clock:()=>time,delay:async ms=>time+=ms,get submits(){return submits;},get keys(){return keys;},order};
}
test('submission closes the run settings panel then trials and clicks exactly once',async()=>{
 const {submitPrompt}=require('../lib/gemini-submit.cjs');const f=fixture();await submitPrompt(f.page,f.input,f);assert.deepEqual(f.order,['close','trial','click']);assert.equal(f.submits,1);assert.equal(f.keys,0);
});
test('only pointer-blocked trial can use Ctrl+Enter without any prior real click',async()=>{
 const {submitPrompt}=require('../lib/gemini-submit.cjs');const f=fixture({blocked:true});let focused=false;f.input.focus=async()=>{focused=true;};await submitPrompt(f.page,f.input,f);assert.equal(f.submits,0);assert.equal(f.keys,1);assert.equal(focused,true);
});
test('Run button role regex accepts leading icon ligatures without matching Rerun',async()=>{
 const {submitPrompt}=require('../lib/gemini-submit.cjs');let seenName=null;
 const run={waitFor:async()=>{},isEnabled:async()=>true,click:async()=>{}};
 const page={getByRole:(r,o)=>{if(o.name==='Close run settings panel')return{isVisible:async()=>false};seenName=o.name;return run;}};
 await submitPrompt(page,{});assert.ok(seenName.test('Run\nCtrl\nkeyboard_return'));assert.ok(seenName.test('play_arrow\nRun'));assert.ok(seenName.test('spark\nRun'));assert.equal(seenName.test('Rerun this turn'),false);
});
test('an uncertain real click never triggers a second submission',async()=>{
 const {submitPrompt}=require('../lib/gemini-submit.cjs');const f=fixture({actualFails:true});await assert.rejects(submitPrompt(f.page,f.input,f),/uncertain|不重复/);assert.equal(f.submits,1);assert.equal(f.keys,0);
});
test('keyboard fallback stops if Run becomes disabled during the trial',async()=>{
 const {submitPrompt}=require('../lib/gemini-submit.cjs');let enabled=true,keys=0;
 const run={waitFor:async()=>{},isEnabled:async()=>enabled,click:async()=>{enabled=false;throw Error('overlay intercepts pointer events');}};
 const page={getByRole:(r,o)=>o.name==='Close run settings panel'?{isVisible:async()=>false}:run};
 await assert.rejects(submitPrompt(page,{press:async()=>keys++}),/状态已改变/);assert.equal(keys,0);
});
test('disabled Run and cancellation never submit',async()=>{
 const {submitPrompt}=require('../lib/gemini-submit.cjs');const f=fixture({disabled:true});await assert.rejects(submitPrompt(f.page,f.input,{...f,readyTimeoutMs:1000}),/未启用/);assert.equal(f.submits+f.keys,0);
 const c=new AbortController();c.abort();const a=fixture();await assert.rejects(submitPrompt(a.page,a.input,{signal:c.signal}),/abort/i);assert.equal(a.order.length,0);
});
test('process failure keeps the root error line and strips terminal ANSI from logs and errors',async()=>{
 const {runProcess}=require('../lib/task-adapters.cjs');const logs=[];
 await assert.rejects(runProcess(process.execPath,['-e',"console.error('\\x1b[2mlocator.click: Timeout 30000ms exceeded.\\x1b[22m'); console.error('long retry detail '.repeat(200)); process.exit(1)"],{onLine:l=>logs.push(l)}),error=>{assert.match(error.message,/locator.click: Timeout/);assert.ok(!error.message.includes('\x1b'));return true;});assert.ok(logs.every(l=>!l.includes('\x1b')));
});
