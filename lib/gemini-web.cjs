'use strict';
const URL_NEW='https://aistudio.google.com/prompts/new_chat',MODEL=require('./gemini-models.cjs').LEGACY_DEFAULT_MODEL;
const {waitForSettings,normalizeThinkingLevel}=require('./gemini-settings.cjs');
const {resolveGeminiModel,findGeminiModel,modelOptionSelectors,assertThinkingSupported}=require('./gemini-models.cjs');
const {submitPrompt}=require('./gemini-submit.cjs');
const {writePrompt}=require('./gemini-input.cjs');
const {pageError,runWithRecovery,boundedCall}=require('./gemini-recovery.cjs');
const LEVEL_ICONS=/\b(?:expand_more|expand_less|arrow_drop_down|arrow_drop_up|keyboard_arrow_down|keyboard_arrow_up|unfold_more|unfold_less|chevron_right|chevron_left)\b/g;
function cleanLevelText(value){return String(value||'').replace(LEVEL_ICONS,'').trim();}
function hasUnfinishedPlaceholder(html){
 const text=String(html||'');
 if(/<!--\s*(?:TODO|TBD)\b/i.test(text))return true;
 const visible=text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/ig,' ');
 return /(?:^|[\s>(\[【])(?:TODO|TBD)\s*(?:[:：]|[\]】])/.test(visible);
}
function assertSettings(model,level,expectedLevel='high',expectedModel=MODEL){
 const want=resolveGeminiModel(expectedModel);
 const ids=String(model).match(/gemini-[a-z0-9.-]+/ig)||[];
 const unique=[...new Set(ids.map(id=>id.toLowerCase()))];
 if(!unique.includes(want)||unique.some(id=>id!==want))throw Error('Gemini 模型未确认是 '+(findGeminiModel(want)?.label||want)+'（'+want+'），停止提交。');
 const target=normalizeThinkingLevel(expectedLevel);
 assertThinkingSupported(want,target.toLowerCase());
 if(cleanLevelText(level).toLowerCase()!==target.toLowerCase())throw Error('Gemini Thinking Level 未确认为 '+target+'，停止提交。');
}
function extractHtml(value){
 let text=String(value||'').trim().replace(/^```(?:html)?\s*/i,'').replace(/\s*```$/,'').trim();
 const start=text.search(/<!doctype\s+html[\s>]/i);if(start<0)return null;
 text=text.slice(start);
 const endMatches=[...text.matchAll(/<\/html\s*>/ig)];
 if(!endMatches.length)return null;
 const lastEnd=endMatches.at(-1);
 text=text.slice(0,lastEnd.index+lastEnd[0].length).trim();
 return /<html[\s>]/i.test(text)&&/<head[\s>]/i.test(text)&&/<\/head\s*>/i.test(text)&&/<body[\s>]/i.test(text)&&/<\/body\s*>/i.test(text)&&/<\/html\s*>$/i.test(text)&&!hasUnfinishedPlaceholder(text)?text:null;
}
function buildPrompt(original,instructions){
 const prompt=(instructions||'请生成不少于1万个汉字的深度文章，直接输出完整 HTML5 文档。')+'\n只输出完整HTML5，从 <!DOCTYPE html> 到 </html>；不要输出规划或Markdown围栏，不得省略正文。\n\n【本任务完整原文】\n'+original;
 if(Buffer.byteLength(prompt,'utf8')>2*1024*1024)throw Error('Gemini 网页输入超过本程序 2 MiB 限制，原文未截断。请缩小输入或选择 API。');return prompt;
}
function assertNoPageError(errors,generating=false){if(errors)throw pageError(errors,generating);}
async function settings(page,options){return waitForSettings(page,{...options,checkError:async()=>assertNoPageError((await readOutput(page,{signal:options?.signal})).errors)});}
async function ensureModel(page,{model=MODEL,signal,clock=Date.now,delay=ms=>page.waitForTimeout(ms),log=()=>{}}={}){
 const want=resolveGeminiModel(model),label=findGeminiModel(want)?.label||want;
 const matches=value=>{const ids=String(value).match(/gemini-[a-z0-9.-]+/ig)||[];return ids.map(id=>id.toLowerCase()).includes(want)&&ids.every(id=>id.toLowerCase()===want);};
 let current=await settings(page,{signal,clock,delay,log});
 if(matches(current.model))return current;
 log('GEMINI_STAGE 正在选择 '+label+'（'+want+'）');
 await current.modelControl.click({timeout:5000});
 let clicked=false,last='未找到模型选项';
 for(const selector of modelOptionSelectors(want)){
  const option=page.locator(selector).first();
  try{await option.waitFor({state:'visible',timeout:4000});await option.click({timeout:5000});clicked=true;break;}
  catch(error){last=selector+'：'+String(error.message||error).split('\n')[0].slice(0,160);}
 }
 if(!clicked){
  const named=page.getByRole('option',{name:new RegExp(want.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'|'+label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i')});
  try{await named.first().waitFor({state:'visible',timeout:4000});await named.first().click({timeout:5000});clicked=true;}
  catch(error){last='名称选项：'+String(error.message||error).split('\n')[0].slice(0,160);}
 }
 if(!clicked)throw Error('Gemini 模型列表中未找到 '+label+'（'+want+'）。'+last+'。未提交原文，可在设置中改选其他已上线模型后只重试 AI。');
 const start=clock();
 for(let i=0;i<40&&clock()-start<20000;i++){
  signal?.throwIfAborted();current=await settings(page,{signal,clock,delay,log,timeoutMs:Math.max(1000,20000-(clock()-start))});
  if(matches(current.model))return current;
  await delay(250);
 }
 throw Error('Gemini 模型未确认为 '+label+'，当前控件内容：'+String(current.model).slice(0,180)+'。已等待设置生效，未提交原文；可只重试 AI。');
}
async function ensureThinkingLevel(page,{thinkingLevel='high',signal,clock=Date.now,delay=ms=>page.waitForTimeout(ms),attempts=120,log=()=>{}}={}){
 const target=normalizeThinkingLevel(thinkingLevel),level=page.getByRole('combobox',{name:'Thinking Level',exact:true});
 const matches=value=>cleanLevelText(value).toLowerCase()===target.toLowerCase();
 signal?.throwIfAborted();
 if(level.getAttribute&&await level.getAttribute('aria-expanded')==='true')await level.press('Escape',{timeout:3000});
 let actual=await level.innerText({timeout:2000});if(matches(actual))return;
 await level.click({timeout:5000});await page.getByRole('option',{name:target,exact:true}).click({timeout:5000});
 log('GEMINI_STAGE 已选择 '+target+'，等待网页确认设置');const start=clock();
 for(let i=0;i<attempts&&clock()-start<30000;i++){
  signal?.throwIfAborted();actual=await level.innerText({timeout:2000});if(matches(actual))return;
  if(i+1<attempts)await delay(250);
 }
 throw Error('Gemini Thinking Level 未确认为 '+target+'，当前控件内容：'+String(actual).slice(0,180)+'。已等待设置生效，未提交原文；可只重试 AI。');
}
async function ensureHigh(page,options={}){return ensureThinkingLevel(page,{...options,thinkingLevel:'high'});}
async function prepare(page,{signal,thinkingLevel='high',model=MODEL,clock=Date.now,delay=ms=>page.waitForTimeout(ms),log=()=>{}}={}){
 const want=resolveGeminiModel(model),label=findGeminiModel(want)?.label||want;
 thinkingLevel=normalizeThinkingLevel(thinkingLevel);assertThinkingSupported(want,thinkingLevel.toLowerCase());
 signal?.throwIfAborted();log('GEMINI_STAGE 检查登录并建立独立新对话');
 await page.goto(URL_NEW,{waitUntil:'domcontentloaded',timeout:90000});
 const input=page.getByRole('textbox',{name:'Enter a prompt',exact:true});
 try{await input.waitFor({state:'visible',timeout:90000});}catch(error){signal?.throwIfAborted();if(/accounts\.google\.com|signin|servicelogin/i.test(page.url?.()||''))throw Error('Gemini 未登录。请使用“打开 Gemini 登录”完成登录后只重试 AI。');throw Object.assign(Error('Gemini 页面未就绪（输入控件等待 90 秒），将尝试恢复页面。'),{cause:error});}
 if(await page.locator('ms-chat-turn').count())throw Error('Gemini 新对话包含历史内容，拒绝复用旧对话。');
 log('GEMINI_STAGE 设置 '+label+' 与 Thinking Level '+thinkingLevel);
 await ensureModel(page,{signal,model:want,clock,delay,log});
 await ensureThinkingLevel(page,{signal,thinkingLevel,clock,delay,log});
 const current=await settings(page,{signal,clock,delay,log});assertSettings(current.model,current.level,thinkingLevel,want);signal?.throwIfAborted();return input;
}
async function evaluatePage(page,fn,arg,options={}){return boundedCall(()=>page.evaluate(fn,arg),options);}
async function readOutput(page,options={}){return evaluatePage(page,()=>{
 const turns=[...document.querySelectorAll('ms-chat-turn:not(.thought-activity-host)')].filter(t=>t.querySelector('.chat-turn-container.model'));
 const last=turns.at(-1),text=last?[...last.querySelectorAll('ms-text-chunk')].map(e=>{const copy=e.cloneNode(true);for(const block of copy.querySelectorAll('ms-code-block')){const code=block.querySelector('pre code,pre');if(code)block.replaceWith(document.createTextNode(code.textContent));}const it=copy.innerText||'',tc=copy.textContent||'';return tc.length>it.length?tc:it;}).join('\n'):'';
 const isExcluded=e=>Boolean(e.closest?.('.chat-turn-container.user,textarea,[contenteditable="true"],ms-text-chunk,ms-code-block')||e.querySelector?.('.chat-turn-container.user'));
 const isVisible=e=>!e.getClientRects||e.getClientRects().length>0;
 const cleanButtonText=b=>{
  const aria=(b.getAttribute?.('aria-label')||'').trim();
  if(aria)return aria;
  let raw='';
  if(typeof b.cloneNode==='function'){
   const copy=b.cloneNode(true);
   for(const icon of copy.querySelectorAll?.('[aria-hidden="true"],.material-symbols-outlined,.material-icons')||[])icon.remove?.();
   raw=(copy.innerText||copy.textContent||'').trim();
  }else{
   raw=(b.innerText||'').trim();
  }
  return raw.replace(/^(?:progress_activity|stop_circle|stop|cancel|pending)\s*\n+/i,'').trim();
 };
 const generating=[...document.querySelectorAll('button')].some(b=>b.getClientRects().length&&!b.closest?.('.chat-turn-container.user,ms-text-chunk,ms-code-block')&&/^(?:Stop\b|停止)/i.test(cleanButtonText(b)));
 const modelTurns=[...document.querySelectorAll('.chat-turn-container.model')];
 const modelTurnCount=modelTurns.length;
 const lastModelTurn=modelTurns.at(-1);
 const hasRerunButton=Boolean(lastModelTurn&&[...lastModelTurn.querySelectorAll('button')].some(b=>(!b.getClientRects||b.getClientRects().length)&&!b.disabled&&/^Rerun this turn/i.test((b.getAttribute?.('aria-label')||'').trim())));
 const cleanErrorText=el=>{
  let raw='';
  if(el&&typeof el.cloneNode==='function'){
   const copy=el.cloneNode(true);
   for(const icon of copy.querySelectorAll?.('[aria-hidden="true"],.material-symbols-outlined,.material-icons')||[])icon.remove?.();
   raw=(copy.innerText||copy.textContent||'').replace(/\s*\n\s*/g,'\n').replace(/[ \t]+/g,' ').trim();
  }else{
   raw=(el?.innerText||'').trim();
  }
  return raw.replace(/^(?:error|warning|report)\s*\n+/i,'').trim();
 };
 const visibleFailure=/^(?:Failed to generate content:\s*[^\n]+(?:\nPlease try again\.?)?|(?:An internal error has occurred|Internal error encountered|Something went wrong|There was an error generating(?: a response)?|The model is overloaded|Model is overloaded|Service is currently unavailable)\.?(?:\s*\n?Please try again(?:\s+later)?\.?)?)$/i;
 const errors=[...new Set([
  ...[...document.querySelectorAll('[role="alert"],.error-message,.model-error,.turn-error')].filter(e=>isVisible(e)&&!isExcluded(e)).map(cleanErrorText),
  ...[...document.querySelectorAll('body *')].filter(e=>!/^(SCRIPT|STYLE|TEXTAREA|INPUT)$/.test(e.tagName)&&isVisible(e)&&!isExcluded(e)&&visibleFailure.test(cleanErrorText(e))).map(cleanErrorText)
 ].filter(Boolean))].join('\n');
 const limitNotice=/(?:maximum output (?:tokens|length)|max output tokens|output token limit|reached (?:the )?(?:maximum|max) output|output limit reached|hit the output limit|已?达到最大输出|超出最大输出|输出长度已?达上限|输出已?达上限)/i;
 const limited=[...document.querySelectorAll('[role="alert"],[role="status"],.error-message,.model-error,.turn-error,.warning-message,.mat-mdc-snack-bar-label,.mdc-snackbar__label,ms-chat-turn .turn-footer,ms-chat-turn .model-warning')].some(e=>isVisible(e)&&!isExcluded(e)&&limitNotice.test(cleanErrorText(e)))
  ||[...document.querySelectorAll('body *')].some(e=>!/^(SCRIPT|STYLE|TEXTAREA|INPUT)$/.test(e.tagName)&&isVisible(e)&&!isExcluded(e)&&!e.closest?.('ms-run-settings,.run-settings-panel,aside')&&!e.querySelector?.('.chat-turn-container.user,ms-text-chunk,ms-code-block')&&(e.innerText||'').trim().length<=240&&limitNotice.test(cleanErrorText(e)));
 return{text,generating,errors,turnCount:turns.length,modelTurnCount,hasRerunButton,userTurnCount:document.querySelectorAll('.chat-turn-container.user').length,limited};
},undefined,options);}
async function generate(page,prompt,{signal,thinkingLevel='high',model=MODEL,videoPath,beforeVideoUpload,afterVideoUpload,beforePrepare,afterPrepare,onStall,onWakeRecover,maxContinuations=5,timeoutMs=60*60*1000,log=()=>{},clock=Date.now,delay=ms=>page.waitForTimeout(ms)}={}){
 thinkingLevel=normalizeThinkingLevel(thinkingLevel);model=resolveGeminiModel(model);
 return runWithRecovery({signal,timeoutMs,log,clock,delay,
  prepare:async({deadline})=>{
   try{
    await beforePrepare?.();
    await prepare(page,{signal,thinkingLevel,model,clock,delay,log});
    if(videoPath)await beforeVideoUpload?.();
    if(videoPath)await require('./gemini-video.cjs').attachVideo(page,videoPath,{signal,log,clock,delay,timeoutMs:Math.max(1,Math.min(30*60*1000,deadline-clock()))});
    const input=await writePrompt(page,prompt,{signal,log,checkError:async()=>assertNoPageError((await readOutput(page,{signal})).errors)});
    const chosen=await settings(page,{signal,clock,delay,log});assertSettings(chosen.model,chosen.level,thinkingLevel,model);
    if(videoPath)await require('./gemini-video.cjs').waitForVideo(page,videoPath,{signal,log,clock,delay,timeoutMs:Math.max(1,Math.min(120000,deadline-clock()))});
    if(videoPath)await afterVideoUpload?.();
    await afterPrepare?.();
    signal?.throwIfAborted();return input;
   }catch(error){
    signal?.throwIfAborted();
    const msg=String(error?.message||error||'');
    if(/Target page, context or browser has been closed|Target closed|Session closed|Browser has been closed/i.test(msg)&&!/LUMI-GEMINI-BEFORE-SUBMIT/.test(msg)){
     throw Object.assign(new Error('[LUMI-GEMINI-BEFORE-SUBMIT] 提交前 Gemini 页面异常关闭，未提交原文，将自动重建会话重试：'+msg.split('\n')[0].slice(0,200)),{code:'LUMI-BROWSER-RESET',cause:error});
    }
    throw error;
   }
  },
  submit:async input=>{log(videoPath?'GEMINI_STAGE 提交完整视频和独立分析提示词':'GEMINI_STAGE 提交完整原文');await submitPrompt(page,input,{signal,log,clock,delay});},
  observe:options=>waitForOutput(page,{...options,signal,thinkingLevel,model,onStall,onWakeRecover,maxContinuations,log,clock,delay})
 });
}
async function waitForOutput(page,{signal,thinkingLevel,model=MODEL,onStall,onWakeRecover,maxContinuations=5,timeoutMs,deadline,log,clock,delay}){
 let chosen,input;
 const safeDelay=async ms=>{
  try{return await delay(ms);}catch(error){
   signal?.throwIfAborted();
   if(page.isClosed?.()||/Target page, context or browser has been closed|Target closed|Session closed|Browser has been closed/i.test(String(error?.message||error))){
    throw Error('Gemini 当前对话已关闭，提交状态无法确认；未自动重复生成。');
   }
   throw error;
  }
 };
 const start=clock();let previous='',stableSince=0,lastLength=-1,continued=0,prefix='',previousTurnCount=0,previousModelTurnCount=0,previousUserTurnCount=0,lastHeartbeat=-Infinity,readFailures=0,lastProgress=clock(),lastObserved=null,wakeCount=0,lastWakeAt=-Infinity,needsMinimizeAfterWake=false,lastChunkText='',stalledContinuationCount=0,settingsVerifyFailures=0,idleNoOutputSince=0;
 async function wakeIfStalled(){
  if(!onStall||wakeCount>=5)return;
  const now=clock();
  if(now-lastProgress<120000||now-lastWakeAt<120000)return;
  wakeCount++;lastWakeAt=now;needsMinimizeAfterWake=true;
  log(`GEMINI_STAGE 网页 120 秒无输出变化，唤醒当前窗口（第 ${wakeCount}/5 次）；不刷新、不重复提交`);
  try{await boundedCall(onStall,{signal,timeoutMs:10000,label:'Gemini 窗口唤醒'});}catch(error){signal?.throwIfAborted();log('GEMINI_STAGE 窗口唤醒暂未完成，继续只读观察原对话');}
 }
 while(clock()-start<timeoutMs){
  signal?.throwIfAborted();let state;
  try{state=await readOutput(page,{signal,timeoutMs:Math.max(1,Math.min(15000,deadline-clock()))});readFailures=0;}
  catch(error){
   signal?.throwIfAborted();if(page.isClosed?.())throw Error('Gemini 当前对话已关闭，提交状态无法确认；未自动重复生成。');
   if(!/Timeout|Execution context was destroyed|frame was detached|Cannot find context|Inspected target navigated/i.test(String(error.message)))throw error;
   await wakeIfStalled();readFailures++;if(readFailures===1||clock()-lastHeartbeat>=10000){lastHeartbeat=clock();log('GEMINI_STAGE 页面暂时未响应，继续重试读取当前对话（不重复提交）');}
   await safeDelay(Math.min(2000,Math.max(1,deadline-clock())));continue;
  }
  const observed=state.turnCount+'|'+state.generating+'|'+state.text;if(observed!==lastObserved){lastObserved=observed;lastProgress=clock();if(needsMinimizeAfterWake&&onWakeRecover){needsMinimizeAfterWake=false;try{await boundedCall(onWakeRecover,{signal,timeoutMs:10000,label:'Gemini 恢复静默最小化'});}catch{}}}
  await wakeIfStalled();
  if(state.errors&&state.generating){
   if(clock()-lastHeartbeat>=10000){lastHeartbeat=clock();log('GEMINI_STAGE 网页出现提示但仍在生成，继续观察当前对话；不重复提交');}
   await safeDelay(2000);continue;
  }
  assertNoPageError(state.errors,state.generating);
  const hasVisibleOutput=state.turnCount>previousTurnCount&&Boolean(String(state.text||'').trim());
  if(state.generating||hasVisibleOutput){idleNoOutputSince=0;}
  else{
   if(!idleNoOutputSince)idleNoOutputSince=clock();
   const idleMs=clock()-idleNoOutputSince;
   const emptyModelTurn=(state.modelTurnCount||0)>previousModelTurnCount;
   if(emptyModelTurn&&state.hasRerunButton&&idleMs>=90000)throw pageError('AI Studio generation stopped unexpectedly with empty output.',false);
   if(emptyModelTurn&&idleMs>=300000)throw pageError('AI Studio generation stopped unexpectedly with empty output.',false);
   if((state.userTurnCount||0)>previousUserTurnCount&&idleMs>=360000)throw pageError('AI Studio generation stopped unexpectedly without model response.',false);
  }
  if(clock()-lastHeartbeat>=10000){lastHeartbeat=clock();log('GEMINI_STAGE '+(state.generating?'思考或生成中':'等待网页响应')+'，已等待 '+Math.floor((clock()-start)/1000)+' 秒；不重复提交');}
  if(state.turnCount<=previousTurnCount){await safeDelay(2000);continue;}
  const current=prefix+state.text;
  if(current.length!==lastLength){lastLength=current.length;log('GEMINI_STAGE '+(state.generating?'思考或生成中':'等待完整输出')+'，已读取 '+current.length+' 字符');}
  const html=extractHtml(current);
  if(!state.generating&&html){if(current!==previous){previous=current;stableSince=clock();}else if(clock()-stableSince>=10000){
   try{chosen=await settings(page,{signal,log,clock,delay:safeDelay,timeoutMs:Math.max(1,Math.min(120000,deadline-clock()))});assertSettings(chosen.model,chosen.level,thinkingLevel,model);}
   catch(error){
    signal?.throwIfAborted();
    if(!require('./gemini-recovery.cjs').canRetryBeforeSubmit(error))throw error;
    settingsVerifyFailures++;
    if(settingsVerifyFailures>=3)throw error;
    if(onStall){try{await boundedCall(onStall,{signal,timeoutMs:10000,label:'Gemini 核验唤醒'});}catch{signal?.throwIfAborted();}}
    log('GEMINI_STAGE 正文已完整，等待运行设置恢复以完成最终核验（第 '+settingsVerifyFailures+'/2 次重试）；不重复生成');
    await safeDelay(2000);continue;
   }
   log('GEMINI_STAGE 完整 HTML 已核验');return html;}
}
  else{previous='';stableSince=0;}
  if(!state.generating&&!html&&state.limited&&state.text&&continued<maxContinuations){
   const chunk=String(state.text||'');
   const trimmed=chunk.trim();
   const repeated=Boolean(trimmed)&&(trimmed===lastChunkText.trim()||(prefix&&trimmed.length>=40&&prefix.endsWith(trimmed)));
   if(!trimmed||repeated){
    stalledContinuationCount++;
    if(stalledContinuationCount>=2)throw Error('Gemini 续写内容重复或无新增，停止无效续写；原文保留，可只重试 AI。');
   }else{stalledContinuationCount=0;}
   lastChunkText=chunk;
   prefix=current;previousTurnCount=state.turnCount;previousModelTurnCount=state.modelTurnCount||0;previousUserTurnCount=state.userTurnCount||0;idleNoOutputSince=0;continued++;log(`GEMINI_STAGE 输出达到限制，继续当前任务全文（第 ${continued}/${maxContinuations} 次续写）`);
   input=await writePrompt(page,'从上一条最后字符之后继续，只输出剩余HTML代码，不重复已输出内容，不加围栏，直到真实完整结束标签。',{signal,log,checkError:async()=>assertNoPageError((await readOutput(page,{signal})).errors)});
   await submitContinuation(page,input,{signal,log,clock,delay:safeDelay,deadline});
  }
  await safeDelay(2000);
 }
 throw Error('Gemini 生成等待超时或 HTML 不完整，未发布残缺文章；原文保留，可只重试 AI。');
}
async function submitContinuation(page,input,options){
 for(let attempt=0;attempt<3;attempt++){
  options.signal?.throwIfAborted();if(options.clock()>=options.deadline)throw Error('Gemini 续写等待超时，未发布残缺文章。');
  try{return await submitPrompt(page,input,options);}catch(error){
   if(error.code==='GEMINI_SUBMIT_UNKNOWN'){options.log('GEMINI_STAGE 续写提交回执未确认，继续观察当前对话，不重复提交');return;}
   if(error.code!=='GEMINI_NOT_SUBMITTED'||attempt===2)throw error;
   options.log('GEMINI_STAGE 续写控件暂未就绪，等待后重试（'+(attempt+1)+'/2）；未重复提交');
   const end=Math.min(options.deadline,options.clock()+[10000,30000][attempt]);
   while(options.clock()<end){options.signal?.throwIfAborted();await options.delay(Math.min(1000,end-options.clock()));}
  }
 }
}
module.exports={MODEL,URL_NEW,assertSettings,extractHtml,buildPrompt,prepare,readOutput,generate,ensureHigh,ensureThinkingLevel,ensureModel,evaluatePage};
