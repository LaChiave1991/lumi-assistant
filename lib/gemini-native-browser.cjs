'use strict';
const net=require('node:net');
const {spawn:spawnProcess}=require('node:child_process');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const policy=require('./chrome-session-policy.cjs');
const OFFSCREEN_WINDOW_BOUNDS={left:-32000,top:-32000,width:1366,height:900};
const QUIET_BROWSER_FLAGS=[
 '--window-position=-32000,-32000',
 '--window-size=1366,900',
 '--start-minimized',
 '--disable-background-timer-throttling',
 '--disable-renderer-backgrounding',
 '--disable-backgrounding-occluded-windows',
 '--disable-features=CalculateNativeWinOcclusion'
];
function buildHideTaskbarScript({pid=0,port=0,keepHidden=false}={}){
 const safePid=Number.isInteger(Number(pid))&&Number(pid)>0?Number(pid):0;
 const safePort=Number.isInteger(Number(port))&&Number(port)>0?Number(port):0;
 const hideFlag=keepHidden?'$true':'$false';
 return [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$code = @"',
  'using System;',
  'using System.Text;',
  'using System.Collections.Generic;',
  'using System.Runtime.InteropServices;',
  'public static class LumiTaskbarHide {',
  '  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
  '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);',
  '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
  '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);',
  '  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);',
  '  [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);',
  '  [DllImport("user32.dll", EntryPoint="GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);',
  '  [DllImport("user32.dll", EntryPoint="SetWindowLongW")] private static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);',
  '  private static long GetExStyle(IntPtr h) { return IntPtr.Size == 8 ? GetWindowLongPtr64(h, -20).ToInt64() : (long)GetWindowLong32(h, -20); }',
  '  private static void SetExStyle(IntPtr h, long v) { if (IntPtr.Size == 8) SetWindowLongPtr64(h, -20, new IntPtr(v)); else SetWindowLong32(h, -20, (int)v); }',
  '  public static int HideForPids(uint[] pids, bool keepHidden) {',
  '    HashSet<uint> set = new HashSet<uint>(pids);',
  '    int hit = 0;',
  '    const long WS_EX_TOOLWINDOW = 0x00000080L;',
  '    const long WS_EX_APPWINDOW = 0x00040000L;',
  '    const long WS_EX_NOACTIVATE = 0x08000000L;',
  '    EnumWindows(delegate(IntPtr hWnd, IntPtr lp) {',
  '      uint p = 0;',
  '      GetWindowThreadProcessId(hWnd, out p);',
  '      if (!set.Contains(p)) return true;',
  '      StringBuilder sb = new StringBuilder(64);',
  '      GetClassName(hWnd, sb, 64);',
  '      if (!sb.ToString().StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal)) return true;',
  '      long ex = GetExStyle(hWnd);',
  '      long next = (ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) & ~WS_EX_APPWINDOW;',
  '      bool vis = IsWindowVisible(hWnd);',
  '      if (ex != next || keepHidden || !vis) {',
  '        if (ex != next || keepHidden) ShowWindow(hWnd, 0);',
  '        if (ex != next) SetExStyle(hWnd, next);',
  '        SetWindowPos(hWnd, IntPtr.Zero, -32000, -32000, 1366, 900, 0x0004u | 0x0010u | 0x0020u);',
  '        if (!keepHidden) ShowWindow(hWnd, 4);',
  '      }',
  '      hit++;',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    return hit;',
  '  }',
  '}',
  '"@',
  'Add-Type -TypeDefinition $code -Language CSharp',
  '$pids = New-Object System.Collections.Generic.HashSet[uint32]',
  `if (${safePid} -gt 0) { [void]$pids.Add([uint32]${safePid}) }`,
  `if (${safePort} -gt 0) {`,
  `  $needle = '--remote-debugging-port=${safePort}'`,
  "  Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(chrome|chrome\\.exe|msedge|msedge\\.exe)$' -and $_.CommandLine -like \"*$needle*\" } | ForEach-Object { [void]$pids.Add([uint32]$_.ProcessId) }",
  '}',
  'if ($pids.Count -gt 0) {',
  '  $arr = [uint32[]]$pids',
  '  for ($i = 0; $i -lt 8; $i++) {',
  `    $n = [LumiTaskbarHide]::HideForPids($arr, ${hideFlag})`,
  '    if ($n -gt 0) { break }',
  '    Start-Sleep -Milliseconds 120',
  '  }',
  '}',
 ].join('\r\n');
}
function hideBrowserWindowFromTaskbar({pid=0,port=0,keepHidden=false,spawn=spawnProcess,timeoutMs=4500}={}){
 if(process.platform!=='win32')return Promise.resolve(false);
 const safePid=Number.isInteger(Number(pid))&&Number(pid)>0?Number(pid):0;
 const safePort=Number.isInteger(Number(port))&&Number(port)>0?Number(port):0;
 if(!safePid&&!safePort)return Promise.resolve(false);
 const script=buildHideTaskbarScript({pid:safePid,port:safePort,keepHidden});
 const encoded=Buffer.from(script,'utf16le').toString('base64');
 return new Promise(resolve=>{
  let settled=false;
  const done=ok=>{if(settled)return;settled=true;clearTimeout(timer);resolve(Boolean(ok));};
  const timer=setTimeout(()=>done(false),timeoutMs);
  if(typeof timer.unref==='function')timer.unref();
  try{
   const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded],{windowsHide:true,shell:false,stdio:'ignore'});
   if(!child||typeof child.once!=='function'){done(false);return;}
   child.once('error',()=>done(false));
   child.once('exit',code=>done(code===0));
  }catch{done(false);}
 });
}
// Quiet is a window policy, not a different browser engine/auth environment.
// Keep a real headed window and verify minimization before submitting any data.
async function minimizeGeminiWindow(browser,page,{signal}={}){
 signal?.throwIfAborted();let session,pageSession;
 try{
  session=await browser.newBrowserCDPSession();let targetId;
  for(let attempt=0;attempt<3;attempt++){
   signal?.throwIfAborted();
   if(page){pageSession=pageSession||await page.context().newCDPSession(page);targetId=(await pageSession.send('Target.getTargetInfo')).targetInfo.targetId;}
   else targetId=(await session.send('Target.getTargets')).targetInfos.find(t=>t.type==='page')?.targetId;
   if(targetId)break;
   if(attempt<2)await pause(150);
  }
  if(!targetId)throw Error('未找到本程序浏览器窗口');
  signal?.throwIfAborted();
  const {windowId}=await session.send('Browser.getWindowForTarget',{targetId});
  let state='';
  for(let attempt=0;attempt<3;attempt++){
   signal?.throwIfAborted();
   await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'minimized'}});
   const {bounds}=await session.send('Browser.getWindowBounds',{windowId});
   state=bounds?.windowState||'';
   if(state==='minimized'){
    if(browser?.__lumiQuietPort||browser?.__lumiQuietPid){
     await hideBrowserWindowFromTaskbar({pid:browser.__lumiQuietPid,port:browser.__lumiQuietPort,keepHidden:true}).catch(()=>{});
    }
    return {windowId,windowState:state};
   }
   if(attempt<2)await pause(150);
  }
  throw Error('窗口未确认为最小化');
 }catch(error){signal?.throwIfAborted();throw Error('[LUMI-GEMINI-QUIET] Gemini 静默窗口初始化失败，未提交原文。可关闭静默后只重试 AI。原因：'+String(error.message).split('\n')[0].slice(0,240));}
 finally{await pageSession?.detach().catch(()=>{});await session?.detach().catch(()=>{});}
}

async function restoreGeminiWindow(browser,page,{offscreen=false}={}){
 const session=await browser.newBrowserCDPSession(),target=await page.context().newCDPSession(page);
 try{
  const targetId=(await target.send('Target.getTargetInfo')).targetInfo.targetId;
  const {windowId}=await session.send('Browser.getWindowForTarget',{targetId});
  await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}});
  const current=(await session.send('Browser.getWindowBounds',{windowId}))?.bounds||{};
  if(current.windowState!=='normal')throw Error('视频上传窗口未恢复，未提交分析。');
  if(offscreen && typeof current.left==='number' && (current.left>-10000 || current.top>-10000)){
   // Keep full headed rendering (1366x900, visible DOM) strictly offscreen so no window pops up or steals focus.
   await session.send('Browser.setWindowBounds',{windowId,bounds:{...OFFSCREEN_WINDOW_BOUNDS}}).catch(()=>{});
  }
  if(offscreen && (browser?.__lumiQuietPort||browser?.__lumiQuietPid)){
   await hideBrowserWindowFromTaskbar({pid:browser.__lumiQuietPid,port:browser.__lumiQuietPort,keepHidden:false}).catch(()=>{});
  }
 }finally{await target.detach().catch(()=>{});await session.detach().catch(()=>{});}
}
function checkFreePort(port){return new Promise((resolve,reject)=>{
 const server=net.createServer();server.once('error',()=>reject(Error('Gemini 调试端口 '+port+' 已占用；请正常关闭软件的 Gemini 登录窗口后再试，未接管其他浏览器。')));
 server.listen(port,'127.0.0.1',()=>server.close(resolve));
});}
function attachBrowser(browser,{headless,signal,reused,port,child,stopOwned}){
 const context=browser.contexts()[0];
 if(!context)throw Error('已有 Gemini/千问 浏览器缺少登录配置上下文。');
 let closed=false;
 return{browser,context,reused,port,relaunched:Boolean(arguments[1]?.relaunched),pages:()=>context.pages(),on:(...args)=>context.on(...args),close:async()=>{
  if(closed)return;closed=true;
  try{await require('./gemini-recovery.cjs').boundedCall(()=>browser.close(),{timeoutMs:10000,label:'浏览器断开'});}finally{
   if(child&&child.exitCode===null&&child.signalCode===null)await pause(500);
   if(stopOwned)await stopOwned();
  }
 }};
}
async function connectExistingGemini({chromium,profile,port,timeoutMs=20000,headless=false,signal,findCdp,fallbackPorts,processCommandLines,fetchImpl}){
 const found=await (findCdp||policy.findReusableCdpUrl)({profilePath:profile,preferredPorts:[port],fallbackPorts,processCommandLines,timeoutMs:2000,fetchImpl});
 if(!found)return null;
 signal?.throwIfAborted();
 const browser=await chromium.connectOverCDP(found.cdpUrl,{timeout:Math.min(timeoutMs,20000)});
 try{
  if(headless){
   if(!findCdp)browser.__lumiQuietPort=found.port;
   await minimizeGeminiWindow(browser,undefined,{signal});
  }
  return attachBrowser(browser,{headless,signal,reused:true,port:found.port});
 }catch(error){await browser.close().catch(()=>{});throw error;}
}
function occupiedLaunchError(detail){
 const reason=String(detail||'浏览器未能打开调试端口').split('\n')[0].slice(0,240);
 return Object.assign(new Error('浏览器启动失败：'+reason+'。登录状态已保留。'),{code:'LUMI-BROWSER-RESET'});
}
async function killBrowserTree(pid,spawn=spawnProcess){
 if(!pid)return;
 if(process.platform==='win32'){
  await new Promise(resolve=>{
   let settled=false;
   const done=()=>{if(settled)return;settled=true;clearTimeout(timer);resolve();};
   const timer=setTimeout(done,5000);
   if(typeof timer.unref==='function')timer.unref();
   try{
    const killer=spawn('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});
    if(!killer||typeof killer.once!=='function'){done();return;}
    killer.once('error',done);killer.once('exit',done);
   }catch{done();}
  });
 }else{try{process.kill(pid,'SIGTERM');}catch{}}
}
async function stopOwnedBrowser({child,profile,port,listCommandLines,killProcess,spawn=spawnProcess}){
 const kill=killProcess||(pid=>killBrowserTree(pid,spawn));
 const killed=new Set();
 if(child?.pid && child.exitCode===null && child.signalCode===null){
  await kill(child.pid);
  killed.add(Number(child.pid));
 }
 if(!listCommandLines && spawn!==spawnProcess)return;
 let lines=[];
 try{lines=[].concat(await Promise.resolve((listCommandLines||policy.listProfileCommandLines)(profile))||[]);}catch{}
 const needle=port?('--remote-debugging-port='+port):'';
 const owned=needle?lines.filter(line=>String(line).includes(needle)):lines;
 for(const pid of policy.profilePids(owned)){
  if(killed.has(Number(pid)))continue;
  await kill(pid);
  killed.add(Number(pid));
 }
}
async function waitForCdp(chromium,port,{child,signal,timeoutMs,spawnErrorRef}){
 const start=Date.now();let last,browser;
 while(Date.now()-start<timeoutMs){
  signal?.throwIfAborted();
  if(spawnErrorRef?.error)throw spawnErrorRef.error;
  try{browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:1000});break;}catch(error){last=error;await pause(250);}
 }
 if(browser)return browser;
 const exited=child&&(child.exitCode!==null||child.signalCode!==null);
 if(exited)throw occupiedLaunchError('浏览器启动后退出（代码 '+(child.exitCode??child.signalCode)+'），调试端口 '+port+' 未就绪');
 throw Error('浏览器连接超时，调试端口 '+port+' 未就绪：'+String(last?.message||'未建立 CDP 连接').slice(0,240));
}
async function relaunchProfileWithDebugging({executablePath,profile,port,headless=false,signal,timeoutMs=20000,chromium,spawn=spawnProcess,listCommandLines,killProcess,startUrl}){
 const lines=await Promise.resolve((listCommandLines||policy.listProfileCommandLines)(profile));
 const pids=policy.mainBrowserPids(lines);
 const kill=killProcess||((pid)=>killBrowserTree(pid,spawn));
 for(const pid of pids)await kill(pid);
 const start=Date.now();
 while(Date.now()-start<4000&&policy.profileLockPresent(profile))await pause(200);
 signal?.throwIfAborted();
 const args=policy.chromeDebugArgs(profile,port,startUrl);
 if(headless)args.splice(args.length-1,0,...QUIET_BROWSER_FLAGS);
 const child=spawn(executablePath,args,{windowsHide:false,shell:false,stdio:'ignore'});
 const spawnErrorRef={};
 child.on('error',error=>{spawnErrorRef.error=error;});
 async function stopOwned(){
  await stopOwnedBrowser({child,profile,port,listCommandLines,killProcess,spawn});
 }
 try{
  const browser=await waitForCdp(chromium,port,{child,signal,timeoutMs,spawnErrorRef});
  signal?.throwIfAborted();
  if(headless){
   if(spawn===spawnProcess){browser.__lumiQuietPort=port;browser.__lumiQuietPid=child?.pid||0;}
   await minimizeGeminiWindow(browser,undefined,{signal});
  }
  const attached=attachBrowser(browser,{headless,signal,reused:true,port,child,stopOwned});
  attached.relaunched=true;
  return attached;
 }catch(error){await stopOwned();throw error;}
}
async function launchNativeGemini({executablePath,profile,port,headless=false,extraArgs=[],signal,timeoutMs=20000,chromium,spawn=spawnProcess,checkPort=checkFreePort,reuseExisting=true,findCdp,fallbackPorts,listCommandLines,killProcess,relaunchIfOccupied=false,fetchImpl,startUrl}){
 signal?.throwIfAborted();
 chromium ||= policy.resolvePlaywrightChromium();
 let commandLines=[];
 async function refreshCommandLines(){
  try{commandLines=await Promise.resolve((listCommandLines||policy.listProfileCommandLines)(profile));}catch{commandLines=[];}
  return commandLines;
 }
 if(reuseExisting){
  if(!findCdp)await refreshCommandLines();
  const reused=await connectExistingGemini({chromium,profile,port,timeoutMs,headless,signal,findCdp,fallbackPorts,processCommandLines:commandLines,fetchImpl});
  if(reused)return reused;
 }
 let launchError;
 try{
  await checkPort(port);signal?.throwIfAborted();
  const args=policy.chromeDebugArgs(profile,port,startUrl);
  const inject=headless?[...QUIET_BROWSER_FLAGS]:[];
  for(const flag of [...inject,...(Array.isArray(extraArgs)?extraArgs:[])])if(flag&&!args.includes(flag))args.splice(args.length-1,0,flag);
  // Normal installed-browser launch, matching the login window. No cookie copy,
  // automation-disabling hacks, or Playwright's default extension/network switches.
  // Keep windowsHide:false for headed Chrome so --start-minimized + CDP minimize works reliably on Windows.
  const child=spawn(executablePath,args,{windowsHide:false,shell:false,stdio:'ignore'});
  const spawnErrorRef={};
  child.on('error',error=>{spawnErrorRef.error=error;});
 async function stopOwned(){
  await stopOwnedBrowser({child,profile,port,listCommandLines,killProcess,spawn});
 }
  let browser;
  try{
   browser=await waitForCdp(chromium,port,{child,signal,timeoutMs,spawnErrorRef});
   signal?.throwIfAborted();
   const isOffscreenQuiet=Boolean(headless)||(Array.isArray(extraArgs)&&extraArgs.includes('--window-position=-32000,-32000'));
   if(isOffscreenQuiet&&spawn===spawnProcess){
    browser.__lumiQuietPort=port;
    browser.__lumiQuietPid=child?.pid||0;
   }
   if(headless)await minimizeGeminiWindow(browser,undefined,{signal});
   else if(isOffscreenQuiet&&spawn===spawnProcess)await hideBrowserWindowFromTaskbar({pid:child?.pid,port,keepHidden:true}).catch(()=>{});
   return attachBrowser(browser,{headless,signal,reused:false,port,child,stopOwned});
  }catch(error){await browser?.close().catch(()=>{});await stopOwned();throw error;}
 }catch(error){launchError=error;}
 const setupFailed=/静默|QUIET|缺少登录配置/.test(String(launchError?.message||''));
 if(!setupFailed&&reuseExisting&&!findCdp){
  await refreshCommandLines();
  const reused=await connectExistingGemini({chromium,profile,port,timeoutMs,headless,signal,findCdp,fallbackPorts,processCommandLines:commandLines,fetchImpl});
  if(reused)return reused;
 }
 const occupied=policy.profileLockPresent(profile)||(commandLines&&commandLines.length>0)||/启动进程已退出|调试端口 .* 已占用/.test(String(launchError?.message||''));
 if(!setupFailed&&relaunchIfOccupied&&occupied){
  const relaunchPort=Number(fallbackPorts?.[0]||port);
  try{
   return await relaunchProfileWithDebugging({executablePath,profile,port:relaunchPort,headless,signal,timeoutMs,chromium,spawn,listCommandLines,killProcess,startUrl});
  }catch(error){launchError=error;}
 }
 throw launchError||occupiedLaunchError('未能打开调试端口');
}
module.exports={launchNativeGemini,checkFreePort,minimizeGeminiWindow,restoreGeminiWindow,connectExistingGemini,relaunchProfileWithDebugging,stopOwnedBrowser,hideBrowserWindowFromTaskbar,buildHideTaskbarScript,OFFSCREEN_WINDOW_BOUNDS,QUIET_BROWSER_FLAGS};
