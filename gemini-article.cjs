const fs=require('node:fs'),path=require('node:path');
const {generate,buildPrompt,evaluatePage}=require('./lib/gemini-web.cjs');
const {boundedCall,closePageReliably}=require('./lib/gemini-recovery.cjs');
const {normalizeThinkingLevel}=require('./lib/gemini-settings.cjs');
const {resolveGeminiModel,findGeminiModel}=require('./lib/gemini-models.cjs');
const {safeDiagnostic}=require('./lib/error-summary.cjs');
async function main(){
 const source=path.resolve(process.argv[2]||'');if(!fs.statSync(source).isFile())throw Error('Gemini 缺少原文文件');
 const video=process.env.QW_VIDEO_ANALYSIS==='1',thinkingLevel=normalizeThinkingLevel(process.env.QW_GEMINI_THINKING_LEVEL),model=resolveGeminiModel(process.env.QW_GEMINI_MODEL);
 const quiet=process.env.QW_DEEPSEEK_HEADLESS==='1';
 const prompt=video?require('./lib/gemini-video.cjs').buildVideoPrompt(process.env.QW_VIDEO_ANALYSIS_PROMPT):buildPrompt(fs.readFileSync(source,'utf8'),process.env.QW_AI_SUMMARY_PROMPT);
 const chromium=require('./lib/chrome-session-policy.cjs').resolvePlaywrightChromium();
 const debugPort=Number(process.env.QW_GEMINI_DEBUG_PORT||9444);
 const browser=await chromium.connectOverCDP('http://127.0.0.1:'+debugPort,{timeout:20000});
 if(quiet)browser.__lumiQuietPort=debugPort;
 console.log('GEMINI_STAGE 使用 '+(process.env.QW_GEMINI_BROWSER==='edge-dev'?'Edge Dev':'Chrome')+'，浏览器版本 '+browser.version());
 const page=await boundedCall(()=>browser.contexts()[0].newPage(),{timeoutMs:20000,label:'Gemini 新建对话'});
 const normalWindow=()=>boundedCall(()=>require('./lib/gemini-native-browser.cjs').restoreGeminiWindow(browser,page,{offscreen:quiet}),{timeoutMs:10000,label:'Gemini 窗口恢复'});
 const minimize=()=>boundedCall(()=>require('./lib/gemini-native-browser.cjs').minimizeGeminiWindow(browser,page),{timeoutMs:10000,label:'Gemini 静默恢复'});
 try{
  const html=await generate(page,prompt,{thinkingLevel,model,...(video?{videoPath:source}:{}),
   ...(quiet?{beforePrepare:async()=>{console.log('GEMINI_STAGE 离屏静默：在后台屏幕外窗口完成页面和 Thinking Level 设置（不弹窗打扰）');await normalWindow();},afterPrepare:async()=>{await minimize();console.log('GEMINI_STAGE 提交前准备已完成，窗口最小化；模型 = '+(findGeminiModel(model)?.label||model)+'，Thinking Level = '+thinkingLevel);},onWakeRecover:async()=>{await minimize();console.log('GEMINI_STAGE 检测到新输出，已自动重新最小化回后台');}}:{}),
   onStall:async()=>{await normalWindow();console.log(quiet?'GEMINI_STAGE 已在离屏后台唤醒当前 Gemini 窗口，继续观察同一对话（不弹窗、不刷新或重发）':'GEMINI_STAGE 已唤醒当前 Gemini 窗口，继续观察同一对话，不刷新或重发');},log:s=>console.log(s)});
  const dir=path.resolve(process.env.QW_AI_OUTPUT_DIR||path.dirname(source));fs.mkdirSync(dir,{recursive:true});
  const stem=path.basename(source,path.extname(source)).replace(/_(原文|导读|导图|导览)$/,'');
  const file=path.join(dir,stem+(video?'_视频分析.html':'_深度文章.html')),temp=file+'.part';fs.writeFileSync(temp,html,'utf8');fs.renameSync(temp,file);
  console.log('GEMINI_HTML_SAVED '+file);
 }catch(error){
  try{
   const diagnostic=await evaluatePage(page,()=>({
    viewport:{width:innerWidth,height:innerHeight},
    modelTags:document.querySelectorAll('ms-model-selector').length,
    inputs:[...document.querySelectorAll('textarea,input,[contenteditable="true"]')].map(e=>({tag:e.tagName,role:e.getAttribute('role'),name:e.getAttribute('aria-label'),visible:!!e.getClientRects().length,disabled:!!e.disabled,readOnly:!!e.readOnly,ariaDisabled:e.getAttribute('aria-disabled'),characters:typeof e.value==='string'?e.value.length:null})).slice(0,20),
    controls:[...document.querySelectorAll('button,[role="combobox"]')].map(e=>({name:(e.getAttribute('aria-label')||e.innerText||'').trim().slice(0,220),visible:!!e.getClientRects().length})).filter(e=>/run settings|thinking level|gemini-[a-z0-9.-]+|运行设置|模型设置/i.test(e.name)).slice(0,25)
   }));
   const dir=path.resolve(process.env.QW_AI_OUTPUT_DIR||path.dirname(source));fs.mkdirSync(dir,{recursive:true});
   const file=path.join(dir,'gemini-page-diagnostic-'+Date.now()+'.json');
   const summary=String(error.message).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split('\n')[0].slice(0,600);
   fs.writeFileSync(file,JSON.stringify({browser:process.env.QW_GEMINI_BROWSER||'chrome',thinkingLevel,model,executionMode:process.env.QW_DEEPSEEK_HEADLESS==='1'?'headed-minimized':'headed',error:summary,...diagnostic},null,2),'utf8');
   console.log('GEMINI_STAGE 页面控件诊断已保存：'+file);
  }catch{}
  throw error;
 }finally{if(quiet)await minimize().catch(()=>{});const closed=await closePageReliably(page,{timeoutMs:8000,label:'Gemini 对话关闭',log:s=>console.log(s)}).catch(()=>false);if(closed)console.log('GEMINI_STAGE 已确认关闭对话页签');}
}
if(require.main===module)main().then(()=>process.exit(0)).catch(e=>{console.error(safeDiagnostic(e));process.exit(1);});
module.exports={main};
