const {test}=require('node:test'),assert=require('node:assert/strict');
const {writePrompt}=require('../lib/gemini-input.cjs');
function field({visible=true,editable=true,fail=false}={}){let value='';return {isVisible:async()=>visible,isEnabled:async()=>true,isEditable:async()=>editable,fill:async text=>{if(fail)throw Error('locator.fill: Timeout\nCall log:\nfill("SECRET_PROMPT")');value=text;},inputValue:async()=>value};}
function fixture(fields){let ticks=0,closed=0;const input={count:async()=>fields().length,nth:i=>fields()[i]};const close={isVisible:async()=>closed===0,click:async()=>{closed++;},waitFor:async()=>{}};const page={getByRole:r=>r==='textbox'?input:close,waitForTimeout:async()=>{ticks++;}};return {page,closed:()=>closed,ticks:()=>ticks};}
test('input readiness re-resolves hidden old fields and waits for editability after closing settings',async()=>{
 const f=fixture(()=>[field({visible:false}),live]);const live=field();let checks=0;live.isEditable=async()=>++checks>=3;
 const logs=[];const result=await writePrompt(f.page,'完整原文最后字符',{delay:f.page.waitForTimeout,clock:()=>f.ticks()*500,log:l=>logs.push(l)});
 assert.equal(await result.inputValue(),'完整原文最后字符');assert.equal(f.closed(),1);assert.ok(checks>=3);assert.ok(!logs.join('').includes('完整原文最后字符'));
});
test('uneditable prompt field times out clearly without emitting submitted text or filling',async()=>{
 const f=fixture(()=>[field({editable:false})]);await assert.rejects(writePrompt(f.page,'SECRET_PROMPT',{timeoutMs:1500,clock:()=>f.ticks()*500,delay:f.page.waitForTimeout}),/输入框.*未就绪/);
});
test('failed pre-submit fill is bounded and does not leak Playwright call arguments',async()=>{
 const f=fixture(()=>[field({fail:true})]);let e;try{await writePrompt(f.page,'SECRET_PROMPT',{clock:()=>f.ticks()*500,delay:f.page.waitForTimeout,timeoutMs:10000});}catch(error){e=error;}assert.ok(e);assert.ok(!e.message.includes('SECRET_PROMPT'));assert.match(e.message,/写入.*失败/);
});
test('ambiguous editable fields are never silently selected',async()=>{
 const f=fixture(()=>[field(),field()]);await assert.rejects(writePrompt(f.page,'prompt',{timeoutMs:1500,clock:()=>f.ticks()*500,delay:f.page.waitForTimeout}),/输入框.*未就绪/);
});
test('large textarea uses one native value update instead of slow keyboard insertion',async()=>{
 const input=field();let native=0;input.evaluate=async(fn,text)=>{native++;await input.fill(text);return true;};const old=input.fill;let keyboard=0;input.fill=async text=>{keyboard++;return old(text);};
 input.evaluate=async(fn,text)=>{native++;await old(text);return true;};
 const f=fixture(()=>[input]);const prompt='中文长原文'.repeat(3000);await writePrompt(f.page,prompt);
 assert.equal(native,1);assert.equal(keyboard,0);assert.equal(await input.inputValue(),prompt);
});
test('CRLF Windows markdown prompts pass verification after browser textarea LF normalization',async()=>{
 let value='';
 const input={
  isVisible:async()=>true,isEnabled:async()=>true,isEditable:async()=>true,
  evaluate:async(_fn,text)=>{value=String(text).replace(/\r\n?/g,'\n');return true;},
  fill:async text=>{value=String(text).replace(/\r\n?/g,'\n');},
  inputValue:async()=>value
 };
 const f=fixture(()=>[input]);
 const crlfPrompt=('第一行内容\r\n第二行内容\r\n').repeat(1000);
 await writePrompt(f.page,crlfPrompt);
 assert.equal(await input.inputValue(),crlfPrompt.replace(/\r\n?/g,'\n'));
});
