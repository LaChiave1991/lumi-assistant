'use strict';
const path = require('node:path');
const os = require('node:os');

function createBrowserPool(options = {}) {
  const profiles = {transcribe:path.join(os.homedir(),'.openclaw','qianwen-audioread-profile'),ai:path.join(os.homedir(),'.openclaw','deepseek-profile'),gemini:path.join(os.homedir(),'.openclaw','gemini-aistudio-profile'),...options.profiles};
  const ports = {transcribe:9442,ai:9443,gemini:9444,...options.ports};
  const entries = new Map();
  let closed = false;
  let releaseOperation = null;
  async function acquire(role, {signal, headless = options.headless, browser = 'chrome', log} = {}) {
    signal?.throwIfAborted();
    if (closed) throw new Error('Browser pool is closed.');
    if (releaseOperation) throw new Error('Browser pool releasing/释放中，请稍后重试。');
    if (!profiles[role]) throw new Error(`未知 browser role: ${role}`);
    let entry = entries.get(role);
    if (entry?.busy) throw new Error(`Browser profile busy/占用: ${role}`);
    const {resolvePlaywrightChromium,resolveChromeExecutable}=require('./chrome-session-policy.cjs');
    const selected=role==='gemini'?(options.resolveGeminiBrowser || require('./gemini-browser-policy.cjs').resolveGeminiBrowser)(browser):null;
    const executablePath=selected?.executablePath || resolveChromeExecutable(options.chromePath);
    const profile=selected?(options.profiles?.gemini || selected.profile):profiles[role];
    // Mark busy before awaiting launch to prevent concurrent callers sharing a profile.
    if (!entry) {entry={busy:true,context:null};entries.set(role,entry);} else entry.busy=true;
    try {
      if (role==='transcribe' && entry.context) {
        await require('./gemini-recovery.cjs').boundedCall(()=>entry.context.close(),{timeoutMs:15000,label:'browser-pool close'}).catch(err=>log?.('关闭旧千问浏览器超时，已继续清理重启：'+String(err?.message||err)));
        entry.context = null;
      } else if (entry.context && (entry.headless !== Boolean(headless) || entry.executablePath!==executablePath || entry.profile!==profile)) {
        await require('./gemini-recovery.cjs').boundedCall(()=>entry.context.close(),{timeoutMs:15000,label:'browser-pool close'}).catch(err=>log?.('关闭旧浏览器超时，已继续重启：'+String(err?.message||err)));
        entry.context = null;
      }
      if (!entry.context) {
        const needPlaywright = !(role==='gemini'&&options.launchGeminiContext) && !(role==='transcribe'&&options.launchQianwenContext);
        const chromium = options.chromium || (needPlaywright?resolvePlaywrightChromium():null);
        // Qianwen always resets owned processes/locks before a fresh debug launch.
        const launched = role==='gemini'
          ? await (options.launchGeminiContext || require('./gemini-native-browser.cjs').launchNativeGemini)({executablePath,profile,port:ports[role],headless:Boolean(headless),signal,chromium,timeoutMs:options.launchTimeoutMs || 30000,log})
          : role==='transcribe'
          ? await (options.launchQianwenContext || require('./qianwen-native-browser.cjs').launchNativeQianwen)({executablePath,profile,port:ports[role],headless:Boolean(headless),signal,chromium,timeoutMs:options.launchTimeoutMs || 30000,log})
          : await chromium.launchPersistentContext(profile,{
          executablePath,
          headless:Boolean(headless),acceptDownloads:true,timeout:options.launchTimeoutMs || 30000,
          args:[
            `--remote-debugging-port=${ports[role]}`,
            '--remote-debugging-address=127.0.0.1',
            '--no-first-run',
            '--no-default-browser-check',
            ...(headless?['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']:[])
          ],
        });
        entry.context = launched;
        entry.port = launched.port || ports[role];
        entry.reused = Boolean(launched.reused);
        entry.headless = Boolean(headless);
        entry.executablePath=executablePath;entry.profile=profile;
        const owned=entry.context;
        owned.on?.('close',()=>{if(entry.context===owned)entry.context=null;});
      }
      if (closed || signal?.aborted) {await require('./gemini-recovery.cjs').boundedCall(()=>entry.context.close(),{timeoutMs:15000,label:'browser-pool close'});entry.context=null;signal?.throwIfAborted();throw new Error('Browser pool is closed.');}
      let released=false;
      const context=entry.context;
      const baselinePages=new Set(context.pages?.() || []);
      return {profile,port:entry.port || ports[role],reused:Boolean(entry.reused),context,release:async()=>{
        if(released)return;
        released=true;
        try {
          if(role==='transcribe'){
            // Qianwen is started fresh for each task. Close the owned debug
            // Chrome session when the task ends so tabs do not accumulate.
            await require('./gemini-recovery.cjs').boundedCall(()=>context.close(),{timeoutMs:15000,label:'browser-pool close'}).catch(err=>log?.('释放千问浏览器超时，将在下次启动时自动清理：'+String(err?.message||err)));
            if(entry.context===context)entry.context=null;
          }else{
            // Reclaim only pages created inside this task's lease. Preserve Gemini/DeepSeek login pages.
            for(const page of context.pages?.() || [])if(!baselinePages.has(page))await require('./gemini-recovery.cjs').closePageReliably(page,{timeoutMs:8000,label:role+' 任务页面回收',log}).catch(()=>{});
          }
        } finally {entry.busy=false;}
      }};
    } catch(error) {entry.busy=false;throw error;}
  }
  async function releaseIdle() {
    if (closed) throw new Error('Browser pool is closed.');
    if (releaseOperation) throw new Error('Browser pool releasing/释放中，请稍后重试。');
    // Validate the whole pool before closing anything: an active AI lease must
    // not permit closing even an idle Qianwen profile during a login request.
    if ([...entries.values()].some(entry=>entry.busy)) throw new Error('Browser pool busy/占用中，请等待当前任务结束。');
    releaseOperation = Promise.allSettled([...entries.values()].map(async entry=>{
      const context=entry.context;
      if (context) {
        await require('./gemini-recovery.cjs').boundedCall(()=>context.close(),{timeoutMs:15000,label:'browser-pool close'});
        if (entry.context===context)entry.context=null;
      }
    })).then(results=>{
      // One failed close must not unlock acquire while another context is still
      // closing; wait for every owned close before returning the first failure.
      const failure=results.find(result=>result.status==='rejected');
      if(failure)throw failure.reason;
    }).finally(()=>{releaseOperation=null;});
    await releaseOperation;
  }
  async function close() {
    closed=true;
    if (releaseOperation)await releaseOperation.catch(()=>{});
    await Promise.all([...entries.values()].map(async entry=>{if(entry.context){await require('./gemini-recovery.cjs').boundedCall(()=>entry.context.close(),{timeoutMs:15000,label:'browser-pool close'});entry.context=null;}entry.busy=false;}));
  }
  return {acquire,releaseIdle,close};
}
module.exports = {createBrowserPool};
