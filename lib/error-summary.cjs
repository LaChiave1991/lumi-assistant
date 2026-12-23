'use strict';
function errorText(error){
 return String(error?.message??error??'').trim();
}
function wrapError(error,message,code){
 const text=String(message||errorText(error)||'发生未知错误');
 const err=new Error(text);
 if(code||error?.code)err.code=code||error.code;
 if(error)err.cause=error;
 return err;
}
function safeDiagnostic(error){
 const text=String(error?.message??error??'未知错误').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
 return text.split(/\r?\n/)[0].replace(/\b(?:fill|type|insertText)\s*\(.*$/i,'输入参数已隐藏').slice(0,1200)||'子进程未提供错误摘要';
}
function pickStageError({stdout='',stderr='',headline='',diagnostic=''}={}){
 const lines=[stderr,stdout].join('\n').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 const rank=line=>{
  if(/\bFATAL\b/.test(line))return 5;
  if(/ITEM_FAILED|无法连接|Target\.createTarget|启动进程已退出|LUMI-BROWSER-RESET/.test(line))return 4;
  if(/^(?:ERROR:|Error:)|browserContext\./.test(line))return 3;
  return 0;
 };
 const ranked=lines.filter(line=>rank(line)>0).sort((a,b)=>rank(a)-rank(b));
 return safeDiagnostic(ranked.at(-1)||headline||diagnostic||lines.at(-1)||'子进程未提供错误信息，请查看进度日志。');
}
module.exports={errorText,wrapError,safeDiagnostic,pickStageError};
