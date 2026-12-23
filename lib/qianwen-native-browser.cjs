'use strict';
const {launchNativeGemini,minimizeGeminiWindow,QUIET_BROWSER_FLAGS}=require('./gemini-native-browser.cjs');
const {QIANWEN_LOGIN_PORT,resetOwnedBrowserState,chooseQianwenDebugPort}=require('./chrome-session-policy.cjs');
const {errorText,wrapError}=require('./error-summary.cjs');
// Each Qianwen transcribe call cleans owned runtime state first, then starts a
// fresh debug Chrome. Login cookies stay in the persistent profile.
function localizeQianwenError(error){
 const raw=errorText(error).replaceAll('Gemini','千问').replace(/未能连接到已打开的登录窗口[^。]*。?/g,'').replace(/不必关闭该窗口[^。]*。?/g,'').replace(/请先打开网页[^。]*。?/g,'').trim();
 if(/没有可用的千问调试端口|已被其他程序占用/.test(raw)){
  return wrapError(error,raw,'LUMI-BROWSER-RESET');
 }
 if(/启动后退出|连接超时|调试端口|未就绪|aborted|中止|已取消|Target\.createTarget|Not supported/i.test(raw)){
  return wrapError(error,'千问浏览器启动失败。'+(raw.split('\n')[0].slice(0,240)||'无法打开调试端口')+' 登录状态已保留。','LUMI-BROWSER-RESET');
 }
 return wrapError(error,raw || '千问浏览器启动失败。',error?.code||'LUMI-BROWSER-RESET');
}
async function launchNativeQianwen(options){
 const log=options.log||(()=>{});
 const maxAttempts=Math.max(1,Math.min(3,Number(options.launchAttempts)||3));
 let lastError=null;
 const failedPorts=[];
 for(let attempt=0;attempt<maxAttempts;attempt++){
  try{
   options.signal?.throwIfAborted();
   if(options.resetFirst!==false||attempt>0){
    await resetOwnedBrowserState({
     profilePath:options.profile,
     extraProfilePaths:options.relatedProfiles,
     listCommandLines:options.listCommandLines,
     killProcess:options.killProcess,
     pause:options.pause,
     timeoutMs:options.resetTimeoutMs,
     log
    });
   }
   let port=Number(options.port)||9442;
   if(options.choosePort!==false){
    const preferred=[options.port,9442,QIANWEN_LOGIN_PORT].filter(value=>Number(value)>0&&!failedPorts.includes(Number(value)));
    port=await chooseQianwenDebugPort({
     profilePath:options.profile,
     preferredPorts:preferred,
     fetchImpl:options.fetchImpl,
     isPortFree:options.isPortFree
    });
   }
   const quiet=Boolean(options.headless);
   const quietArgs=quiet?[...QUIET_BROWSER_FLAGS]:[];
   log('正在以调试模式启动千问浏览器（端口 '+port+(quiet?'，离屏静默后台':'')+'），登录状态保留。');
   const attached=await launchNativeGemini({
    ...options,
    port,
    headless:false,
    extraArgs:[...(Array.isArray(options.extraArgs)?options.extraArgs:[]),...quietArgs],
    reuseExisting:false,
    relaunchIfOccupied:false,
    fallbackPorts:options.fallbackPorts||[],
    startUrl:options.startUrl||'https://www.qianwen.com/discover/audioread'
   });
   if(quiet&&typeof attached.browser?.newBrowserCDPSession==='function'){
    await minimizeGeminiWindow(attached.browser,undefined,{signal:options.signal}).catch(err=>log('千问启动最小化提示：'+errorText(err).split('\n')[0].slice(0,160)));
   }
   return attached;
  }catch(error){
   lastError=error;
   const raw=errorText(error);
   const nonRetryable=Boolean(options.signal?.aborted)||/没有可用的千问调试端口|缺少千问浏览器配置目录/.test(raw);
   if(nonRetryable||attempt+1>=maxAttempts){
    if(error?.code==='LUMI-BROWSER-RESET' && /千问浏览器启动失败|已清理旧进程|登录状态|没有可用的千问调试端口/.test(raw) && !/未能连接到已打开的登录窗口|请先打开网页/.test(raw))throw error;
    throw localizeQianwenError(error);
   }
   const usedPort=Number(raw.match(/调试端口\s*(\d+)/)?.[1]||options.port);
   if(Number.isInteger(usedPort)&&usedPort>0)failedPorts.push(usedPort);
   log('千问浏览器首次启动未就绪，自动重新清锁并换端口重试（第 '+(attempt+2)+'/'+maxAttempts+' 次）。');
   if(options.pause)await options.pause(300);
   else await new Promise(resolve=>setTimeout(resolve,300));
  }
 }
 throw localizeQianwenError(lastError);
}
module.exports={launchNativeQianwen,localizeQianwenError};
