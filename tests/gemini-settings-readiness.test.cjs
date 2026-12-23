const test=require('node:test'),assert=require('node:assert/strict');
function fixture({collapsed=false,semanticOnly=false,readyAt=0,never=false}={}){
 let time=0,opens=0;const ready=()=>!never&&!collapsed&&time>=readyAt;
 const model={isVisible:async()=>ready()&&!semanticOnly,innerText:async()=> 'gemini-3.8-flash'};
 const semantic={isVisible:async()=>ready(),innerText:model.innerText};
 const level={isVisible:async()=>ready(),innerText:async()=> 'High'};
 const opener={isVisible:async()=>collapsed,click:async()=>{opens++;collapsed=false;}};
 return{page:{locator:()=>model,getByRole:(role,opts)=>role==='combobox'?level:opts.name.source.includes('gemini-')?semantic:opener},clock:()=>time,delay:async ms=>time+=ms,get opens(){return opens;}};
}
test('collapsed run settings are opened before reading model and High',async()=>{
 const {waitForSettings}=require('../lib/gemini-settings.cjs');const f=fixture({collapsed:true});const state=await waitForSettings(f.page,f);assert.equal(f.opens,1);assert.equal(state.model,'gemini-3.8-flash');assert.equal(state.level,'High');
});
test('semantic model button works when the custom ms-model-selector tag is gone',async()=>{
 const {waitForSettings}=require('../lib/gemini-settings.cjs');const f=fixture({semanticOnly:true});assert.equal((await waitForSettings(f.page,f)).model,'gemini-3.8-flash');
});
test('settings can finish loading after the old 30 second timeout',async()=>{
 const {waitForSettings}=require('../lib/gemini-settings.cjs');const f=fixture({readyAt:45000});assert.equal((await waitForSettings(f.page,f)).level,'High');assert.ok(f.clock()>=45000);
});
test('missing settings stop with explicit bounded diagnostics and respect cancellation',async()=>{
 const {waitForSettings}=require('../lib/gemini-settings.cjs');const f=fixture({never:true});await assert.rejects(waitForSettings(f.page,{...f,timeoutMs:2000}),/运行设置.*未就绪.*2 秒/);assert.ok(f.clock()<=2500);
 const c=new AbortController();c.abort();await assert.rejects(waitForSettings(f.page,{signal:c.signal}),/abort/i);
});
test('page permission failure is preserved instead of being disguised as missing settings',async()=>{
 const {waitForSettings}=require('../lib/gemini-settings.cjs');const f=fixture({never:true});await assert.rejects(waitForSettings(f.page,{...f,checkError:async()=>{throw Error('permission denied');}}),/permission denied/);assert.equal(f.clock(),0);
});
test('article generation uses the semantic fallback and still verifies High before submitting',async()=>{
 const {generate}=require('../lib/gemini-web.cjs');const f=fixture({semanticOnly:true});const originalRole=f.page.getByRole,originalLocator=f.page.locator;let value='',submitted=0;
 f.page.goto=async()=>{};f.page.locator=s=>s==='ms-chat-turn'?{count:async()=>0}:originalLocator(s);
 f.page.getByRole=(role,opts)=>role==='textbox'?{count:async()=>1,nth(){return this;},isVisible:async()=>true,isEnabled:async()=>true,isEditable:async()=>true,waitFor:async()=>{},fill:async v=>value=v,inputValue:async()=>value}:opts.name==='Close run settings panel'?{isVisible:async()=>false}:role==='button'&&opts.name.source.startsWith('^Run')?{waitFor:async()=>{},isEnabled:async()=>true,click:async opts=>{if(!opts?.trial)submitted++;}}:originalRole(role,opts);
 const html='<!DOCTYPE html><html><head></head><body>complete</body></html>';f.page.evaluate=async()=>({text:html,generating:false,turnCount:1});
 assert.equal(await generate(f.page,'full original',{clock:f.clock,delay:f.delay}),html);assert.equal(submitted,1);
});

test('collapsed run settings fall back to DOM click when pointer click times out on a minimized quiet window',async()=>{
 const {waitForSettings}=require('../lib/gemini-settings.cjs');
 let collapsed=true,pointerClicks=0,domClicks=0,time=0;
 const model={isVisible:async()=>!collapsed,innerText:async()=> 'gemini-4-neon'};
 const level={isVisible:async()=>!collapsed,innerText:async()=> 'High'};
 const opener={
  isVisible:async()=>collapsed,
  click:async()=>{pointerClicks++;throw Error('locator.click: Timeout 3000ms exceeded.');},
  dispatchEvent:async ev=>{assert.equal(ev,'click');domClicks++;collapsed=false;},
 };
 const page={
  locator:()=>model,
  getByRole:(role,opts)=>role==='combobox'?level:opts.name==='Close run settings panel'?{isVisible:async()=>!collapsed}:opts.name.source.includes('gemini-')?model:opener,
 };
 const state=await waitForSettings(page,{clock:()=>time,delay:async ms=>time+=ms,timeoutMs:10000});
 assert.equal(pointerClicks,1);
 assert.equal(domClicks,1);
 assert.equal(state.model,'gemini-4-neon');
 assert.equal(state.level,'High');
});

test('post-generation settings verification invokes onStall recovery and stops retrying after bounded attempts instead of looping forever',async()=>{
 const {generate}=require('../lib/gemini-web.cjs');
 let time=0,submitted=0,wakes=0,collapsedAfterSubmit=false;
 const model={isVisible:async()=>!collapsedAfterSubmit,innerText:async()=> 'gemini-3.8-flash'};
 const level={isVisible:async()=>!collapsedAfterSubmit,innerText:async()=> 'High'};
 const opener={isVisible:async()=>false,click:async()=>{}};
 let value='';
 const input={count:async()=>1,nth(){return this;},isVisible:async()=>true,isEnabled:async()=>true,isEditable:async()=>true,waitFor:async()=>{},fill:async v=>value=v,inputValue:async()=>value};
 const page={
  goto:async()=>{},
  locator:s=>s==='ms-chat-turn'?{count:async()=>0}:model,
  getByRole:(role,opts)=>role==='textbox'?input:role==='combobox'?level:opts.name==='Close run settings panel'?{isVisible:async()=>false}:role==='button'&&opts.name.source.startsWith('^Run')?{waitFor:async()=>{},isEnabled:async()=>true,click:async opts=>{if(!opts?.trial){submitted++;collapsedAfterSubmit=true;}}}:opts.name.source.includes('gemini-')?model:opener,
  evaluate:async()=>({text:'<!DOCTYPE html><html><head></head><body>complete</body></html>',generating:false,turnCount:1}),
 };
 await assert.rejects(
  generate(page,'full original',{clock:()=>time,delay:async ms=>time+=ms,timeoutMs:1800000,onStall:async()=>{wakes++;}}),
  /运行设置未就绪/
 );
 assert.equal(submitted,1);
 assert.ok(wakes>=2);
 assert.ok(time<500000,'should abort after 3 bounded verify attempts instead of spinning until 30min timeout');
});
