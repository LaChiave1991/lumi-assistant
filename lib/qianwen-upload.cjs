'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {hashFile}=require('./transcript-provenance.cjs');
const {boundedCall}=require('./gemini-recovery.cjs');
async function selectLocalLargeFile(page,input,file){
 const marker=crypto.randomBytes(12).toString('hex');let client;
 try{
  // CDP browsers are not "co-located" to Playwright. Bind the actual chooser
  // input, then let our local Chrome read its path instead of buffering media.
  await input.evaluate((el,value)=>el.setAttribute('data-lumi-local-file',value),marker);
  client=await page.context().newCDPSession(page);
  const send=(method,args)=>boundedCall(()=>client.send(method,args),{timeoutMs:15000,label:'千问本地大文件选择'});
  const {root}=await send('DOM.getDocument',{depth:0});
  const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:`input[type="file"][data-lumi-local-file="${marker}"]`});
  if(!nodeId)throw Error('未找到本次上传对应的文件控件，未选择其他上传控件。');
  await send('DOM.setFileInputFiles',{nodeId,files:[path.resolve(file)]});
 }finally{
  await input.evaluate(el=>el.removeAttribute('data-lumi-local-file')).catch(()=>{});
  await client?.detach().catch(()=>{});
 }
}
async function dismissBlockingGuideModal(page){
 if(typeof page?.locator!=='function')return false;
 const selectors=[
  '[role="dialog"] button:has-text("我知道了")',
  '[role="dialog"] button:has-text("跳过")',
  '[role="dialog"] button:has-text("暂不")',
  '.ant-modal button:has-text("我知道了")',
  '.ant-modal button:has-text("跳过")',
  '.ant-modal-close'
 ];
 for(const selector of selectors){
  try{
   const loc=page.locator(selector).first();
   if(await loc.count()===1 && await loc.isVisible?.()){
    await loc.click({timeout:2000}).catch(()=>{});
    return true;
   }
  }catch{}
 }
 return false;
}
async function selectUploadFile(page,file,options={}){
 const stat=fs.statSync(file);if(!stat.isFile()||!stat.size)throw Error('上传文件不存在或为空。');
 // This is still browser file-selection automation, not a native OS-dialog claim.
 const button=page.getByRole('button',{name:/点击或将[\s\S]*音视频文件[\s\S]*上传/});
 const readyTimeoutMs=Math.max(0,Number(options.readyTimeoutMs??15000));
 const pollMs=Math.max(50,Number(options.pollMs??300));
 const deadline=Date.now()+readyTimeoutMs;
 let count=await button.count();
 let dismissed=false;
 while(count===0 && Date.now()<deadline){
  if(!dismissed){dismissed=await dismissBlockingGuideModal(page);}
  if(typeof page.waitForTimeout==='function')await page.waitForTimeout(pollMs);
  else await new Promise(resolve=>setTimeout(resolve,pollMs));
  count=await button.count();
 }
 if(count!==1)throw Object.assign(Error('千问上传入口不唯一或尚未就绪；未选择文件。'),{code:count===0?'QIANWEN_UI_NOT_READY':'QIANWEN_UPLOAD_AMBIGUOUS'});
 const chooserPromise=page.waitForEvent('filechooser',{timeout:15000});
 chooserPromise.catch(()=>{});
 await button.click({timeout:15000});
 const chooser=await chooserPromise;
 // Keep tiny files on the proven route; larger files must not be copied through
 // Playwright buffers (slow below 50MiB too, and rejected at/above 50MiB).
 if(stat.size>=1024*1024)await selectLocalLargeFile(page,chooser.element(),file);
 else await chooser.setFiles(file,{timeout:60000});
 const selected=await chooser.element().evaluate(el=>Array.from(el.files||[],f=>({name:f.name,size:f.size})));
 if(selected.length!==1||selected[0].name!==path.basename(file)||selected[0].size!==stat.size)throw Error('千问选择文件核验失败，文件名或大小不匹配，未确认上传。');
 const after=fs.statSync(file);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('选择期间媒体发生变化，未确认上传。');
 return selected[0];
}
function uploadAlias(stem,alias){return typeof stem==='string'&&/^[A-Za-z0-9_-]+$/.test(stem)&&typeof alias==='string'&&alias.startsWith(stem+'_upload_')&&/^[a-f0-9]{12}$/.test(alias.slice(stem.length+8));}
async function runUploadWithRecovery(item,{dir,attempt,delay=ms=>new Promise(r=>setTimeout(r,ms)),log=()=>{}}){
 const sourceStem=item.sourceStem||item.stem,sourceFile=item.sourceFilePath||item.filePath;
 if(!/^[A-Za-z0-9_-]+$/.test(sourceStem))throw Error('上传来源文件名不安全。');
 const mediaHash=hashFile(sourceFile),journal=path.join(dir,'qianwen-upload.'+sourceStem+'.json');
 let state={version:1,sourceStem,mediaHash,recordStem:sourceStem,submission:'not-submitted'};
 if(fs.existsSync(journal)){
  try{state=JSON.parse(fs.readFileSync(journal,'utf8'));}catch{throw Error('千问上传恢复记录已损坏，停止上传以免重复提交。');}
  if(state.version!==1||state.sourceStem!==sourceStem||state.mediaHash!==mediaHash||!['not-submitted','uncertain'].includes(state.submission)||!(state.recordStem===sourceStem||uploadAlias(sourceStem,state.recordStem)))throw Error('千问上传恢复记录与媒体来源校验不符；未重新上传。');
 }
 const save=()=>{const temp=journal+'.'+process.pid+'.part';try{fs.writeFileSync(temp,JSON.stringify(state,null,2));fs.renameSync(temp,journal);}finally{fs.rmSync(temp,{force:true});}};
 const bind=()=>{
  item.sourceStem=sourceStem;item.sourceFilePath=sourceFile;item.stem=state.recordStem;item.uploadMayHaveSubmitted=state.submission==='uncertain';
  item.filePath=sourceFile;
  if(state.recordStem!==sourceStem){
   const folder=path.join(dir,'.qw-upload');fs.mkdirSync(folder,{recursive:true});
   const alias=path.join(folder,state.recordStem+path.extname(sourceFile));
   if(!fs.existsSync(alias)){try{fs.linkSync(sourceFile,alias);}catch{fs.copyFileSync(sourceFile,alias);}}
   if(hashFile(alias)!==mediaHash)throw Error('千问重试媒体副本校验失败，未上传。');
   item.filePath=alias;
  }
 };
 bind();save();
 let uiRetries=0;
 for(let index=0;index<3;index++){
  try{return await attempt(item,()=>{state.submission='uncertain';save();item.uploadMayHaveSubmitted=true;});}
  catch(error){
   // Pre-submit UI readiness errors may safely retry without changing alias.
   if(state.submission==='not-submitted'&&error?.code==='QIANWEN_UI_NOT_READY'&&uiRetries<2){
    uiRetries++;index--;
    log(`QIANWEN_UPLOAD_RETRY attempt=${uiRetries}/2 delaySeconds=2 reason=上传入口暂未就绪`);
    await delay(2000);
    continue;
   }
   // Unknown outcome, parsing failure and timeout must never cause a new upload.
   if(error.code!=='QIANWEN_UPLOAD_FAILED'||index===2)throw error;
   const wait=[10000,30000][index];log(`QIANWEN_UPLOAD_RETRY attempt=${index+2}/3 delaySeconds=${wait/1000} reason=上传明确失败`);
   await delay(wait);
   state.recordStem=sourceStem+'_upload_'+crypto.randomBytes(6).toString('hex');state.submission='not-submitted';
   bind();save(); // Persist BEFORE the next chooser/confirm can run.
  }
 }
}
function attachUploadDiagnostics(page,log){
 const describe=req=>{try{const u=new URL(req.url());if(!/(^|\.)(qianwen\.com|qwen\.ai|aliyuncs\.com|alibaba\.com)$/.test(u.hostname))return null;return `host=${u.hostname} method=${String(req.method()).replace(/[^A-Z]/g,'')}`;}catch{return null;}};
 const failed=req=>{const meta=describe(req);if(meta){const error=String(req.failure()?.errorText||'UNKNOWN').match(/(?:net::)?ERR_[A-Z_]+/)?.[0]||'NETWORK_FAILED';log(`QIANWEN_UPLOAD_NETWORK ${meta} error=${error}`);}};
 const response=res=>{const meta=describe(res.request());if(meta&&res.status()>=400)log(`QIANWEN_UPLOAD_NETWORK ${meta} status=${Number(res.status())}`);};
 page.on('requestfailed',failed);page.on('response',response);
 return()=>{page.off('requestfailed',failed);page.off('response',response);};
}
module.exports={selectUploadFile,uploadAlias,runUploadWithRecovery,attachUploadDiagnostics};
