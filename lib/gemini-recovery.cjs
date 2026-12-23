'use strict';
const {safeDiagnostic}=require('./error-summary.cjs');
async function boundedCall(action,{signal,timeoutMs=15000,label='Gemini 页面读取'}={}){
 signal?.throwIfAborted();let timer,aborted;
 const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout: '+label+'超过 '+Math.ceil(timeoutMs/1000)+' 秒')),timeoutMs);aborted=()=>reject(signal.reason||Object.assign(Error('aborted'),{name:'AbortError'}));signal?.addEventListener('abort',aborted,{once:true});});
 try{return await Promise.race([deadline,Promise.resolve().then(action)]);}finally{clearTimeout(timer);signal?.removeEventListener('abort',aborted);}
}
function pageError(text,generating=false){
 const message=String(text||'');
 const permanent=/quota|resource.?exhausted|billing|access restricted|sign.?in|log.?in|not available in your country|unsupported.*region|授权|未登录|配额/i.test(message);
 const explicit=/Failed to generate content\s*:|An internal error has occurred|Internal error encountered|Something went wrong|There was an error generating|The model is overloaded|Model is overloaded|Service is currently unavailable|generation stopped unexpectedly/i.test(message);
 const temporary=/network|fetch|timed?\s*out|timeout|temporar|unavailable|internal|overload|try again|permission denied|PERMISSION_DENIED|something went wrong|error generating|stopped unexpectedly|网络/i.test(message);
 return Object.assign(Error((/permission denied|PERMISSION_DENIED|access restricted/i.test(message)?'Gemini 服务拒绝权限：':'Gemini 页面错误：')+safeDiagnostic(message)),{
  code:'GEMINI_GENERATION_FAILED',retryable:!generating&&!permanent&&explicit&&temporary
 });
}
function canRetryBeforeSubmit(error){
 if(error?.name==='AbortError'||error?.code==='GEMINI_SUBMIT_UNKNOWN')return false;
 const text=safeDiagnostic(error);
 if(/未登录|需要授权|账户授权|quota|billing|restricted|核验不一致|历史内容|模型未确认|Thinking Level 未确认|超过.*限制|ERR_CERT|ERR_BLOCKED/i.test(text))return false;
 if(error?.code==='GEMINI_GENERATION_FAILED')return Boolean(error.retryable);
 return /Timeout|timed?\s*out|net::ERR_(?:CONNECTION|NETWORK|TIMED|INTERNET|NAME)|未就绪|未启用|控件发生变化|侧栏未能收起|执行上下文|Execution context was destroyed|frame was detached/i.test(text);
}
async function runWithRecovery({prepare,submit,observe,signal,clock=Date.now,delay=ms=>new Promise(r=>setTimeout(r,ms)),log=()=>{},timeoutMs=60*60*1000}){
 const deadline=clock()+timeoutMs;let readinessFailures=0,generationFailures=0;
 const check=()=>{signal?.throwIfAborted();if(clock()>=deadline)throw Error('Gemini 自动恢复总等待预算已耗尽，HTML 超时或不完整，未发布残缺文章；原文保留，可只重试 AI。');};
 async function backoff(index,label){
  check();const ms=[10000,30000][index];
  log(`GEMINI_STAGE ${label}，${ms/1000} 秒后恢复重试（${index+1}/2）；已完成的下载和转写保留`);
  let left=ms;
  while(left>0){check();const chunk=Math.min(left,1000,deadline-clock());await delay(chunk);left-=chunk;}
  check();
 }
 while(true){
  check();let input;
  try{input=await prepare({deadline});check();}
  catch(error){check();if(!canRetryBeforeSubmit(error)||readinessFailures>=2)throw error;await backoff(readinessFailures++,'Gemini 提交前页面暂未就绪（'+safeDiagnostic(error)+'）');continue;}
  try{await submit(input);}
  catch(error){
   check();
   if(error.code==='GEMINI_SUBMIT_UNKNOWN')log('GEMINI_STAGE 提交回执暂未确认，继续观察当前对话，不重复提交、不刷新页面');
   else if(error.code==='GEMINI_NOT_SUBMITTED'&&canRetryBeforeSubmit(error)&&readinessFailures<2){await backoff(readinessFailures++,'Gemini 提交控件暂未就绪（'+safeDiagnostic(error)+'）');continue;}
   else throw error;
  }
  check();
  try{const result=await observe({deadline,timeoutMs:Math.max(1,deadline-clock())});check();return result;}
  catch(error){
   check();
   if(error.code!=='GEMINI_GENERATION_FAILED'||!error.retryable||generationFailures>=2)throw error;
   await backoff(generationFailures++,'Gemini 网页已明确生成失败，准备新对话');
  }
 }
}
async function closePageReliably(page,{timeoutMs=8000,label='关闭页签',log}={}){
 if(!page)return true;
 if(typeof page.isClosed==='function'&&page.isClosed())return true;
 try{
  await boundedCall(()=>page.close({runBeforeUnload:true}),{timeoutMs,label});
 }catch(err){
  if(typeof log==='function')log(`${label}常规关闭异常，尝试 CDP 强关：${safeDiagnostic(err)}`);
 }
 if(typeof page.isClosed==='function'&&page.isClosed())return true;
 let pageSession=null,browserSession=null;
 try{
  const ctx=typeof page.context==='function'?page.context():null;
  if(ctx&&typeof ctx.newCDPSession==='function'){
   pageSession=await boundedCall(()=>ctx.newCDPSession(page),{timeoutMs:4000,label:`${label} CDP`});
   const info=await boundedCall(()=>pageSession.send('Target.getTargetInfo'),{timeoutMs:3000,label:`${label} TargetInfo`});
   const targetId=info?.targetInfo?.targetId;
   if(targetId){
    const browser=typeof ctx.browser==='function'?ctx.browser():null;
    if(browser&&typeof browser.newBrowserCDPSession==='function'){
     browserSession=await boundedCall(()=>browser.newBrowserCDPSession(),{timeoutMs:4000,label:`${label} BrowserCDP`});
     await boundedCall(()=>browserSession.send('Target.closeTarget',{targetId}),{timeoutMs:4000,label:`${label} closeTarget`});
    }else{
     await boundedCall(()=>pageSession.send('Target.closeTarget',{targetId}),{timeoutMs:4000,label:`${label} closeTarget`});
    }
   }
  }
 }catch{}
 finally{
  await pageSession?.detach?.().catch(()=>{});
  await browserSession?.detach?.().catch(()=>{});
 }
 const closed=typeof page.isClosed==='function'?page.isClosed():true;
 if(!closed&&typeof log==='function')log(`${label}警告：页签仍未确认关闭`);
 return closed;
}
module.exports={pageError,canRetryBeforeSubmit,runWithRecovery,boundedCall,closePageReliably};
