const fs=require('node:fs'),path=require('node:path');
const {VIDEO_PROMPT,isVideoFile}=require('./video-policy.cjs');
function buildVideoPrompt(instructions){const text=String(instructions||VIDEO_PROMPT)+'\n请基于所附完整视频的画面和声音进行分析，不要仅凭文件名推测。只输出完整 HTML5，从 <!DOCTYPE html> 到 </html>，不加 Markdown 围栏。';if(Buffer.byteLength(text)>2*1024*1024)throw Error('视频分析提示词超过 2 MiB，未截断或提交。');return text;}
async function attachmentState(page,signal){return require('./gemini-web.cjs').evaluatePage(page,()=>{
 const chips=[...document.querySelectorAll('.content-container')].filter(e=>e.querySelector('.name')&&e.getClientRects().length&&!e.closest('.chat-turn-container'));
 const names=chips.map(e=>e.querySelector('.name').textContent.trim());
 const ready=chips.length===1&&!!chips[0].querySelector('[data-test-id="token-count"]')&&!chips[0].querySelector('[data-test-id="status"], [role="progressbar"]');
 const cleanErr=e=>{
  let raw='';
  if(e&&typeof e.cloneNode==='function'){
   const copy=e.cloneNode(true);
   for(const icon of copy.querySelectorAll?.('[aria-hidden="true"],.material-symbols-outlined,.material-icons')||[])icon.remove?.();
   raw=(copy.innerText||copy.textContent||'').replace(/\s*\n\s*/g,'\n').replace(/[ \t]+/g,' ').trim();
  }else raw=(e?.innerText||'').trim();
  return raw.replace(/^(?:error|warning|report)\s*\n+/i,'').trim();
 };
 const errors=[...new Set([...document.querySelectorAll('[role="alert"],.error-message,.model-error,.turn-error,.mat-mdc-snack-bar-label,.mdc-snackbar__label'),...chips.flatMap(e=>[...e.querySelectorAll('.token-status-error')])].filter(e=>(!e.getClientRects||e.getClientRects().length)&&!e.closest?.('.chat-turn-container.user,textarea,[contenteditable="true"]')).map(cleanErr).filter(Boolean))].join('\n').slice(0,500);
 return{names,ready,status:chips.map(e=>e.querySelector('ms-token-status')?.innerText||'等待附件处理').join('；'),errors};
 },undefined,{signal});}
async function waitForVideo(page,file,{signal,log=()=>{},clock=Date.now,delay=ms=>page.waitForTimeout(ms),timeoutMs=30*60*1000}={}){
 const name=path.basename(file),start=clock();let lastLog=-Infinity;
 while(clock()-start<timeoutMs){
  signal?.throwIfAborted();const state=await attachmentState(page,signal);
  if(state.errors){const temporary=/network|temporar|unavailable|internal|overload|try again|token count failed|网络/i.test(state.errors);throw Object.assign(Error('Gemini 视频上传'+(temporary?'暂未就绪':'失败')+'：'+String(state.errors).split('\n')[0]),{code:temporary?'GEMINI_VIDEO_PENDING':'GEMINI_VIDEO_REJECTED'});}
  if(state.names.length&&(state.names.length!==1||state.names[0]!==name))throw Error('Gemini 附件不是本任务唯一视频，未提交分析。');
  if(state.names[0]===name&&state.ready){log('GEMINI_STAGE 完整视频附件已处理完成，名称与本任务一致');return;}
  if(clock()-lastLog>=10000){lastLog=clock();log('GEMINI_STAGE 等待视频上传和云端处理 · '+Math.floor((clock()-start)/1000)+' 秒 / 最长 '+Math.ceil(timeoutMs/60000)+' 分钟；未提交分析');}
  await delay(Math.min(2000,Math.max(1,timeoutMs-(clock()-start))));
 }
 throw Error('Gemini 视频附件未就绪，上传或处理等待超时；未提交文字替代分析，视频保留。');
}
async function attachVideo(page,file,options={}){
 options.signal?.throwIfAborted();const stat=fs.statSync(file);
 if(!stat.isFile()||!stat.size||!isVideoFile(file))throw Error('Gemini 缺少有效视频附件。');
 let input=page.locator('input[type="file"][data-test-upload-file-input]');
 if(await input.count()===0){input=page.locator('input[type="file"][accept*="video/"]');await input.waitFor({state:'attached',timeout:60000});}
 if(await input.count()!==1)throw Error('Gemini 视频上传控件不唯一，未选择其他任务附件。');
 options.log?.('GEMINI_STAGE 上传完整视频 · '+(stat.size/1048576).toFixed(1)+' MiB（跳过千问转写）');
 await input.setInputFiles(path.resolve(file),{timeout:120000});
 await waitForVideo(page,file,options);
 const after=fs.statSync(file);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('视频在上传过程中发生变化，未提交分析，请重试。');
}
module.exports={buildVideoPrompt,attachVideo,waitForVideo,attachmentState};
