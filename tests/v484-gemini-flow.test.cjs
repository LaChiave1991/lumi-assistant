const {test}=require('node:test'),assert=require('node:assert/strict');
const {generate}=require('../lib/gemini-web.cjs');
const html='<!DOCTYPE html><html><head></head><body>NEW COMPLETE</body></html>';
function fixture({navigationFailures=0,clickUnknown=false,readFailures=0,failGeneration=false,continuation=false,runNotReady=false,errorWhileGenerating=false}={}){
 let now=0,value='',read=0;const counts={goto:0,submit:0,runWait:0},logs=[];
 const input={waitFor:async()=>{},count:async()=>1,nth:()=>input,isVisible:async()=>true,isEnabled:async()=>true,isEditable:async()=>true,fill:async v=>value=v,inputValue:async()=>value};
 const run={isVisible:async()=>false,isEnabled:async()=>true,waitFor:async()=>{counts.runWait++;if(runNotReady&&counts.submit===1&&counts.runWait===2)throw Error('locator.waitFor: Timeout 120000ms exceeded.');},click:async opts=>{if(opts?.trial)return;counts.submit++;if(clickUnknown)throw Error('receipt lost');}};
 const page={goto:async()=>{if(++counts.goto<=navigationFailures)throw Error('page.goto: net::ERR_CONNECTION_RESET');read=0;},waitForTimeout:async ms=>now+=ms,locator:s=>s==='ms-chat-turn'?{count:async()=>0}:{isVisible:async()=>true,innerText:async()=> 'gemini-3.8-flash'},getByRole:(r,o)=>r==='textbox'?input:r==='combobox'?{isVisible:async()=>true,innerText:async()=> 'High'}:run,evaluate:async()=>{
  read++;
  if(read<=readFailures)throw Error('Execution context was destroyed, most likely because of a navigation.');
  if(failGeneration&&counts.goto===1)return{errors:'Failed to generate content: network error. Please try again.',text:'OLD PARTIAL',generating:false,turnCount:1};
  if(errorWhileGenerating&&read<4)return{errors:'Failed to generate content: network error',text:'',generating:true,turnCount:1};
  if(continuation&&counts.submit===1)return{text:'<!DOCTYPE html><html><head></head><body>',limited:true,generating:false,turnCount:1};
  return{text:continuation?'NEW COMPLETE</body></html>':html,errors:'',generating:false,turnCount:continuation?2:1};
 }};
 return{page,counts,logs,options:{clock:()=>now,delay:async ms=>now+=ms,timeoutMs:200000,log:s=>logs.push(s)},get now(){return now;}};
}
test('real generate recovers two failed navigations before a single successful submission',async()=>{const f=fixture({navigationFailures:2});assert.equal(await generate(f.page,'SOURCE',f.options),html);assert.deepEqual(f.counts,{goto:3,submit:1,runWait:1});assert.ok(f.now>=50000);});
test('real generate restarts only definite failed generation and discards its partial output',async()=>{const f=fixture({failGeneration:true});const result=await generate(f.page,'SOURCE',f.options);assert.equal(result,html);assert.ok(!result.includes('OLD PARTIAL'));assert.equal(f.counts.goto,2);assert.equal(f.counts.submit,2);});
test('real generate retries transient output reads in the same submitted conversation',async()=>{const f=fixture({readFailures:2});assert.equal(await generate(f.page,'SOURCE',f.options),html);assert.equal(f.counts.goto,1);assert.equal(f.counts.submit,1);assert.match(f.logs.join('\n'),/重试读取/);});
test('real generate observes accepted result after ambiguous click without resubmission',async()=>{const f=fixture({clickUnknown:true});assert.equal(await generate(f.page,'SOURCE',f.options),html);assert.equal(f.counts.submit,1);assert.equal(f.counts.goto,1);});
test('real continuation retries only readiness and preserves existing generated prefix',async()=>{const f=fixture({continuation:true,runNotReady:true});assert.equal(await generate(f.page,'SOURCE',f.options),html);assert.equal(f.counts.goto,1);assert.equal(f.counts.submit,2);assert.equal(f.counts.runWait,3);assert.match(f.logs.join('\n'),/续写控件暂未就绪/);});
test('error toast while model is still generating never causes a new conversation',async()=>{const f=fixture({errorWhileGenerating:true});assert.equal(await generate(f.page,'SOURCE',f.options),html);assert.equal(f.counts.goto,1);assert.equal(f.counts.submit,1);});
test('Run readiness has 120 seconds by default and unknown click is explicitly marked',async()=>{const {submitPrompt}=require('../lib/gemini-submit.cjs');let timeout;const page={getByRole:(r,o)=>o.name==='Close run settings panel'?{isVisible:async()=>false}:{waitFor:async opts=>timeout=opts.timeout,isEnabled:async()=>true,click:async opts=>{if(!opts?.trial)throw Error('lost');}}};await assert.rejects(submitPrompt(page,{}),e=>e.code==='GEMINI_SUBMIT_UNKNOWN');assert.equal(timeout,120000);});

test('hung read-only DOM evaluation times out so observation can retry',async()=>{const {readOutput}=require('../lib/gemini-web.cjs');await assert.rejects(readOutput({evaluate:()=>new Promise(()=>{})},{timeoutMs:10}),/Timeout.*读取|读取.*Timeout/);});
test('cancellation interrupts an unresponsive DOM read',async()=>{const {readOutput}=require('../lib/gemini-web.cjs');const c=new AbortController();const pending=readOutput({evaluate:()=>new Promise(()=>{})},{signal:c.signal,timeoutMs:50});c.abort();await assert.rejects(pending,/abort/i);});
test('visible icon-only Stop control is recognized, hidden Stop controls are ignored',async()=>{const {readOutput}=require('../lib/gemini-web.cjs'),old=global.document;const button=(visible,label)=>({innerText:'',getAttribute:n=>n==='aria-label'?label:'',getClientRects:()=>visible?[{}]:[],disabled:false});let buttons=[button(true,'Stop generating')];global.document={body:{innerText:''},querySelectorAll:s=>s==='button'?buttons:[]};try{assert.equal((await readOutput({evaluate:async fn=>fn()})).generating,true);buttons=[button(false,'Stop generating')];assert.equal((await readOutput({evaluate:async fn=>fn()})).generating,false);}finally{global.document=old;}});
test('progress_activity Stop button is recognized as generating and user transcript text never triggers limited continuation',async()=>{
 const {readOutput}=require('../lib/gemini-web.cjs'),old=global.document;
 const stopBtn={innerText:'progress_activity\nStop',getAttribute:()=>null,getClientRects:()=>[{}],disabled:false,closest:()=>null};
 const runBtn={innerText:'Run\nCtrl\nkeyboard_return',getAttribute:()=>null,getClientRects:()=>[{}],disabled:false,closest:()=>null};
 const userNode={tagName:'DIV',innerText:'达到百分之百前4，芬妮削弱不影响阵容输出上限，可以接受烈焰纳塔来打输出',getClientRects:()=>[{}],closest:sel=>sel.includes('.chat-turn-container.user')?{}:null};
 const realLimitBanner={tagName:'DIV',innerText:'Reached maximum output tokens',getClientRects:()=>[{}],closest:()=>null};
 let buttons=[stopBtn],alerts=[],bodyNodes=[userNode];
 global.document={
  body:{innerText:userNode.innerText},
  querySelectorAll:s=>s==='button'?buttons:s==='body *'?bodyNodes:s.includes('[role="status"]')?alerts:[]
 };
 try{
  const s1=await readOutput({evaluate:async fn=>fn()});
  assert.equal(s1.generating,true);
  assert.equal(s1.limited,false);
  buttons=[runBtn];alerts=[realLimitBanner];
  const s2=await readOutput({evaluate:async fn=>fn()});
  assert.equal(s2.generating,false);
  assert.equal(s2.limited,true);
 }finally{global.document=old;}
});
