'use strict';
const {safeDiagnostic}=require('./error-summary.cjs');
async function closeSettings(page,{signal,log=()=>{}}={}){
 signal?.throwIfAborted();
 const close=page.getByRole('button',{name:'Close run settings panel',exact:true});
 if(await close.isVisible()){
  try{await close.click({timeout:5000});await close.waitFor({state:'hidden',timeout:5000});}
  catch(error){throw Error('Gemini 运行设置侧栏未能收起，未提交原文：'+safeDiagnostic(error));}
  log('GEMINI_STAGE 已收起运行设置侧栏，等待输入控件恢复');
 }
}
async function writePrompt(page,prompt,{signal,log=()=>{},clock=Date.now,delay=ms=>page.waitForTimeout(ms),timeoutMs=120000,checkError}={}){
 const expected=String(prompt??'').replace(/\r\n?/g,'\n');
 await closeSettings(page,{signal,log});
 const start=clock();let lastLog=-Infinity,attempts=0,lastError='',state='尚未读取输入控件';
 while(clock()-start<timeoutMs){
  signal?.throwIfAborted();
  const fields=page.getByRole('textbox',{name:'Enter a prompt',exact:true});
  const ready=[];let total=0,visible=0,enabled=0,editable=0;
  try{
   total=await fields.count();
   for(let i=0;i<total;i++){const f=fields.nth(i);if(!await f.isVisible())continue;visible++;if(!await f.isEnabled({timeout:1000}))continue;enabled++;if(!await f.isEditable({timeout:1000}))continue;editable++;ready.push(f);}
  }catch(error){lastError=safeDiagnostic(error);}
  state=`匹配 ${total}，可见 ${visible}，启用 ${enabled}，可编辑 ${editable}`;
  if(ready.length===1){
   const input=ready[0];attempts++;
   try{
    const native=expected.length>=8000?await input.evaluate((el,text)=>{
     if(!el.isConnected||el.disabled||el.readOnly||el.getAttribute('aria-disabled')==='true')return false;
     const win=el.ownerDocument.defaultView;
     const prototype=el.tagName==='TEXTAREA'?win.HTMLTextAreaElement.prototype:el.tagName==='INPUT'?win.HTMLInputElement.prototype:null;
     if(!prototype)return false;
     const setter=Object.getOwnPropertyDescriptor(prototype,'value')?.set;if(!setter)return false;
     setter.call(el,text);el.dispatchEvent(new win.Event('input',{bubbles:true}));el.dispatchEvent(new win.Event('change',{bubbles:true}));return true;
    },expected):false;
    if(!native)await input.fill(expected,{timeout:Math.max(1,Math.min(15000,timeoutMs-(clock()-start)))});
    const actual=String(await input.inputValue({timeout:2000})).replace(/\r\n?/g,'\n');
    if(actual!==expected)throw Error(`输入内容核验不一致（期望 ${expected.length} 字符，实际 ${actual.length} 字符），未提交原文`);
    log('GEMINI_STAGE 输入完整性已核验：'+expected.length+' 字符；未记录正文');return input;
   }catch(error){
    signal?.throwIfAborted();lastError=safeDiagnostic(error);
    try{if(String(await input.inputValue({timeout:2000})).replace(/\r\n?/g,'\n')===expected){log('GEMINI_STAGE 输入操作超时但全文已逐字核验，未重复写入；未记录正文');return input;}}catch{}
    if(attempts>=3)throw Error('Gemini 输入写入失败（最多 3 次提交前尝试；'+state+'）：'+lastError+'。未提交或截断原文，可只重试 AI。');
    log('GEMINI_STAGE 输入控件发生变化，重新等待可编辑控件（'+attempts+'/3）；未提交原文');
   }
  }
  if(clock()-lastLog>=10000){lastLog=clock();await checkError?.();log('GEMINI_STAGE 等待输入框就绪：'+state+'（'+Math.floor((clock()-start)/1000)+' / '+Math.ceil(timeoutMs/1000)+' 秒）');}
  await delay(500);
 }
 throw Error('Gemini 输入框未就绪（已等待 '+Math.ceil(timeoutMs/1000)+' 秒；'+state+'）'+(lastError?'；'+lastError:'')+'。未提交原文，请核对网页登录/权限后只重试 AI。');
}
module.exports={writePrompt,closeSettings};
