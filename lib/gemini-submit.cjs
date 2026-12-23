'use strict';
async function prepareSubmission(page,input,{signal,log=()=>{},clock=Date.now,delay=ms=>page.waitForTimeout(ms),readyTimeoutMs=120000}={}){
 signal?.throwIfAborted();
 const close=page.getByRole('button',{name:'Close run settings panel',exact:true});
 if(await close.isVisible()){
  try{await close.click({timeout:5000});await close.waitFor({state:'hidden',timeout:5000});}
  catch(error){throw Error('Gemini 运行设置侧栏未能收起，未提交原文：'+String(error.message).split('\n')[0]);}
  log('GEMINI_STAGE 已收起运行设置侧栏，避免遮挡提交按钮');
 }
 const run=page.getByRole('button',{name:/^Run\b|^(?:[a-z]+_[a-z_]+|spark|send)\s+Run\b/});
 await run.waitFor({state:'visible',timeout:readyTimeoutMs});
 const start=clock();
 while(!await run.isEnabled()){
  signal?.throwIfAborted();
  if(clock()-start>=readyTimeoutMs)throw Error('Gemini Run 按钮未启用，未提交原文。请检查页面授权或输入状态后只重试 AI。');
  await delay(250);
 }
 signal?.throwIfAborted();
 try{await run.click({trial:true,timeout:3000});}
 catch(error){
  signal?.throwIfAborted();
  if(!/intercept.*pointer events|not receiving pointer events/i.test(error.message))throw error;
  if(!await run.isEnabled({timeout:2000}))throw Error('Gemini 提交状态已改变，未追加快捷键提交；请检查当前网页。');
  // Trial never submits. Use the website's Ctrl+Enter shortcut only before
  // any real click; never retry an uncertain real click with another submission.
  log('GEMINI_STAGE 提交按钮仍被遮挡，使用网页 Ctrl+Enter 快捷键提交一次');
  return async()=>{try{if(typeof input.focus==='function')await input.focus({timeout:2000}).catch(()=>{});await input.press('Control+Enter',{timeout:5000});}catch(error){throw unknown(error);}};
 }
 signal?.throwIfAborted();
 return async()=>{try{await run.click({timeout:5000});}catch(error){throw unknown(error);}};
}
function unknown(error){return Object.assign(Error('Gemini 提交点击未能确认完成，为避免重复发送原文没有再次提交：'+String(error.message).split('\n')[0]),{code:'GEMINI_SUBMIT_UNKNOWN'});}
async function submitPrompt(page,input,options={}){
 let send;
 try{send=await prepareSubmission(page,input,options);}catch(error){if(error.name!=='AbortError')error.code='GEMINI_NOT_SUBMITTED';throw error;}
 options.signal?.throwIfAborted();return send();
}
module.exports={submitPrompt};
