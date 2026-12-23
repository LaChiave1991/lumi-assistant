const test=require('node:test'),assert=require('node:assert/strict');
test('readOutput detects visible permission failure outside role alert and ignores quoted user content',async()=>{
 const {readOutput}=require('../lib/gemini-web.cjs');const old=global.document;
 const leaf=(text,user=false)=>({innerText:text,childElementCount:0,tagName:'SPAN',getClientRects:()=>[{}],closest:()=>user?{}:null});
 global.document={body:{innerText:''},querySelectorAll:s=>s==='body *'?[leaf('Failed to generate content: permission denied. Please try again.'),leaf('Failed to generate content: quota exceeded.',true)]:[]};
 try{const state=await readOutput({evaluate:async f=>f()});assert.match(state.errors,/permission denied/);assert.ok(!state.errors.includes('quota'));}finally{global.document=old;}
});
test('readOutput detects AI Studio model-error container, strips icon ligature, and ignores user or prose mentions',async()=>{
 const {readOutput}=require('../lib/gemini-web.cjs');const old=global.document;
 let iconRemoved=false;
 const modelErr={
  tagName:'DIV',getClientRects:()=>[{}],closest:()=>null,
  cloneNode:()=>({
   querySelectorAll:()=>[{remove:()=>{iconRemoved=true;}}],
   get innerText(){return iconRemoved?' An internal error has occurred. ':'error\nAn internal error has occurred.';},
   get textContent(){return this.innerText;}
  })
 };
 const proseErr={tagName:'SPAN',innerText:'An internal error has occurred.',getClientRects:()=>[{}],closest:sel=>sel.includes('ms-text-chunk')?{}:null};
 const rerunBtn={getClientRects:()=>[{}],disabled:false,getAttribute:n=>n==='aria-label'?'Rerun this turn':''};
 const modelTurn={querySelectorAll:s=>s==='button'?[rerunBtn]:[]};
 global.document={
  body:{innerText:''},
  querySelectorAll:s=>s==='[role="alert"],.error-message,.model-error,.turn-error'?[modelErr,proseErr]:s==='.chat-turn-container.model'?[modelTurn]:s==='body *'?[proseErr]:[]
 };
 try{
  const state=await readOutput({evaluate:async f=>f()});
  assert.equal(state.errors,'An internal error has occurred.');
  assert.equal(state.modelTurnCount,1);
  assert.equal(state.hasRerunButton,true);
 }finally{global.document=old;}
});
test('internal error and silent empty-turn stop recover in a fresh chat instead of stalling for an hour',async()=>{
 const {generate}=require('../lib/gemini-web.cjs');
 const html='<!DOCTYPE html><html><head></head><body>RECOVERED</body></html>';
 function makePage(firstAttemptState){
  let gotos=0,clicks=0,value='';
  const input={count:async()=>1,nth:()=>input,isVisible:async()=>true,isEnabled:async()=>true,isEditable:async()=>true,waitFor:async()=>{},fill:async v=>value=v,inputValue:async()=>value};
  return {
   get gotos(){return gotos;},
   get clicks(){return clicks;},
   goto:async()=>{gotos++;},
   waitForTimeout:async()=>{},
   locator:s=>s==='ms-chat-turn'?{count:async()=>0}:{isVisible:async()=>true,innerText:async()=> 'gemini-3.8-flash'},
   getByRole:r=>r==='textbox'?input:r==='combobox'?{isVisible:async()=>true,innerText:async()=> 'High'}:{isVisible:async()=>false,waitFor:async()=>{},isEnabled:async()=>true,click:async opts=>{if(!opts?.trial)clicks++;}},
   evaluate:async()=>gotos===1?firstAttemptState:{errors:'',text:html,generating:false,turnCount:1,modelTurnCount:1,hasRerunButton:true,userTurnCount:1}
  };
 }
 let now=0;
 const errPage=makePage({errors:'An internal error has occurred.',text:'',generating:false,turnCount:0,modelTurnCount:1,hasRerunButton:true,userTurnCount:1});
 const res1=await generate(errPage,'prompt',{clock:()=>now,delay:async ms=>now+=ms,timeoutMs:600000});
 assert.equal(res1,html);assert.equal(errPage.gotos,2);assert.equal(errPage.clicks,2);assert.ok(now<60000);

 now=0;
 const silentPage=makePage({errors:'',text:'',generating:false,turnCount:0,modelTurnCount:1,hasRerunButton:true,userTurnCount:1});
 const res2=await generate(silentPage,'prompt',{clock:()=>now,delay:async ms=>now+=ms,timeoutMs:600000});
 assert.equal(res2,html);assert.equal(silentPage.gotos,2);assert.equal(silentPage.clicks,2);assert.ok(now>=90000&&now<180000);
});
test('explicit temporary permission failure retries twice then stops clearly',async()=>{
 const {generate}=require('../lib/gemini-web.cjs');let clicks=0;
 const input={count:async()=>1,nth:()=>input,isVisible:async()=>true,isEnabled:async()=>true,isEditable:async()=>true,waitFor:async()=>{},fill:async()=>{},inputValue:async()=> 'prompt'};
 const page={goto:async()=>{},locator:s=>s==='ms-chat-turn'?{count:async()=>0}:{isVisible:async()=>true,innerText:async()=> 'gemini-3.8-flash'},getByRole:r=>r==='textbox'?input:r==='combobox'?{isVisible:async()=>true,innerText:async()=> 'High'}:{isVisible:async()=>false,waitFor:async()=>{},isEnabled:async()=>true,click:async opts=>{if(!opts?.trial)clicks++;}},evaluate:async()=>({errors:'Failed to generate content: permission denied. Please try again.',text:'',turnCount:1})};
 let now=0;await assert.rejects(generate(page,'prompt',{clock:()=>now,delay:async ms=>now+=ms}),/权限.*拒绝|permission denied/);assert.equal(clicks,3);assert.equal(now,40000);
});
test('native Gemini launch uses the normal browser flags and owns only its spawned process',async()=>{
 const {launchNativeGemini}=require('../lib/gemini-native-browser.cjs');const {EventEmitter}=require('node:events');let command,args,closed=0;const child=new EventEmitter();child.exitCode=null;child.signalCode=null;child.pid=123;child.kill=()=>{child.exitCode=0;};
 const context={pages:()=>[],on:()=>{}};const c=await launchNativeGemini({executablePath:'edge.exe',profile:'edge-profile',port:19999,headless:false,checkPort:async()=>{},spawn:(cmd,a)=>{command=cmd;args=a;return child;},chromium:{connectOverCDP:async()=>({contexts:()=>[context],close:async()=>{closed++;child.exitCode=0;}})}});
 assert.equal(command,'edge.exe');assert.ok(args.includes('--new-window'));assert.ok(args.includes('--user-data-dir=edge-profile'));assert.ok(!args.some(a=>/disable-extensions|disable-background-networking|enable-automation|headless/.test(a)));await c.close();assert.equal(closed,1);
});
test('native Gemini refuses a busy port before launching rather than borrowing another browser',async()=>{
 const {launchNativeGemini}=require('../lib/gemini-native-browser.cjs');let spawned=false;
 await assert.rejects(launchNativeGemini({port:19999,checkPort:async()=>{throw Error('端口占用');},spawn:()=>spawned=true}),/占用/);assert.equal(spawned,false);
});
test('native Gemini respects cancellation before any browser launch',async()=>{
 const {launchNativeGemini}=require('../lib/gemini-native-browser.cjs');let touched=false;const c=new AbortController();c.abort();
 await assert.rejects(launchNativeGemini({signal:c.signal,checkPort:async()=>touched=true,spawn:()=>touched=true}),/abort/i);assert.equal(touched,false);
});
test('native Gemini quiet uses minimized headed mode rather than headless',async()=>{
 const {launchNativeGemini}=require('../lib/gemini-native-browser.cjs');const {EventEmitter}=require('node:events');let args;const child=new EventEmitter();child.exitCode=null;child.signalCode=null;
 const browser={contexts:()=>[{pages:()=>[],on:()=>{}}],close:async()=>child.exitCode=0,newBrowserCDPSession:async()=>({send:async n=>n==='Target.getTargets'?{targetInfos:[{type:'page',targetId:'owned'}]}:n==='Browser.getWindowForTarget'?{windowId:1}:n==='Browser.getWindowBounds'?{bounds:{windowState:'minimized'}}:{},detach:async()=>{}})};
 const context=await launchNativeGemini({executablePath:'edge.exe',profile:'edge',port:10000,headless:true,checkPort:async()=>{},spawn:(cmd,a)=>{args=a;return child;},chromium:{connectOverCDP:async()=>browser}});
 assert.ok(!args.includes('--headless=new'));assert.ok(args.includes('--start-minimized'));assert.ok(!args.includes('--disable-extensions'));await context.close();
});
