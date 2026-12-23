const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{EventEmitter}=require('node:events');
const {findReusableCdpUrl,readDevToolsActivePort,probeCdpUrl,chooseChromeSession,resetOwnedBrowserState,removeRuntimeLocks,listRelatedProfilePaths,LOGIN_DATA_FILES}=require('../lib/chrome-session-policy.cjs');
const {launchNativeQianwen}=require('../lib/qianwen-native-browser.cjs');
const {pickStageError}=require('../lib/error-summary.cjs');

test('DevToolsActivePort is preferred over launching and does not use WMI',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-cdp-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'DevToolsActivePort'),'19222\n/devtools/browser/test');
 const fetched=[];
 const original=global.fetch;
 t.after(()=>{global.fetch=original;});
 global.fetch=async(url,{signal}={})=>{
  fetched.push(url);
  assert.ok(signal,'CDP probe must time out instead of hanging');
  if(String(url).includes('19222'))return{ok:true};
  return{ok:false};
 };
 const found=await findReusableCdpUrl({profilePath:dir,preferredPorts:[9442],timeoutMs:2000});
 assert.deepEqual(found,{cdpUrl:'http://127.0.0.1:19222',port:19222});
 assert.equal(readDevToolsActivePort(dir),19222);
 assert.ok(fetched[0].includes('19222'));
});


test('task-mode session retries CDP connect and never launches a second Chrome',async t=>{
 const vm=require('node:vm'),{createRequire}=require('node:module');
 const root=path.resolve(__dirname,'..');
 const file=path.join(root,'qianwen-audioread-auto.js');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw493-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'task_one.mp3'),'x');
 let launches=0,connects=0;
 const fakeChromium={connectOverCDP:async()=>{connects++;throw Error('CDP hung then failed');}};
 const context={require:(id)=>{
  if(/playwright/i.test(id))return{chromium:fakeChromium};
  return createRequire(file)(id);
 },__dirname:root,process:{env:{QW_TARGET_DIR:dir,QW_V2_TASK_MODE:'1',QW_CHROME_DEBUG_PORT:'9442'},argv:['node',file,'--yes'],platform:'win32'},console:{log(){}},Buffer,URL,AbortController,AbortSignal,setTimeout,clearTimeout,fetch:async()=>({ok:false})};
 const box=vm.createContext(context);
 const source=fs.readFileSync(file,'utf8').split('\nmain().catch')[0];
 vm.runInContext(source,box);
 const chromePath=path.join(dir,'chrome.exe');
 fs.writeFileSync(chromePath,'fake');
 vm.runInContext('CONFIG.taskMode=true; CONFIG.chromePath='+JSON.stringify(chromePath)+';',box);
 vm.runInContext('launchPersistentChrome=async()=>{globalThis.__qwLaunches=(globalThis.__qwLaunches||0)+1; throw Error("must not launch a second Chrome");};',box);
 await assert.rejects(vm.runInContext('openAutomationSession()',box),/未再启动第二个 Chrome|无法连接已启动的千问浏览器/);
 assert.equal(vm.runInContext('globalThis.__qwLaunches||0',box),0);
 assert.ok(connects>=3);
});

test('AudioRead open fails instead of hanging after a dead navigation',async t=>{
 const vm=require('node:vm'),{createRequire}=require('node:module');
 const root=path.resolve(__dirname,'..');
 const file=path.join(root,'qianwen-audioread-auto.js');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw493-nav-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const box=vm.createContext({require:(id)=>{
  if(/playwright/i.test(id))return{chromium:{}};
  return createRequire(file)(id);
 },__dirname:root,process:{env:{QW_TARGET_DIR:dir,QW_V2_TASK_MODE:'1'},argv:['node',file,'--yes'],platform:process.platform},console:{log(){}},Buffer,URL,AbortController,AbortSignal,setTimeout,clearTimeout});
 vm.runInContext(fs.readFileSync(file,'utf8').split('\nmain().catch')[0],box);
 const page={url:()=>'about:blank',evaluate:async()=>false,waitForFunction:async()=>{throw Error('timeout');},goto:async()=>{throw Error('net::ERR_CONNECTION_TIMED_OUT');},waitForTimeout:async()=>{}};
 box.saveDebugSnapshot=async()=>{};
 await assert.rejects(box.ensureAudioReadPage(page),/打开千问转写页超时/);
});

test('PowerShell helper and CDP probe use explicit timeouts',()=>{
 const policy=fs.readFileSync(path.join(__dirname,'../lib/chrome-session-policy.cjs'),'utf8');
 assert.match(policy,/AbortSignal\.timeout/);
 const script=fs.readFileSync(path.join(__dirname,'../qianwen-audioread-auto.js'),'utf8');
 assert.match(script,/timeout: timeoutMs/);
 assert.match(script,/connectOverCDP\(session\.cdpUrl, \{ timeout: 20000 \}\)/);
});

test('Chrome DevTools HTTP 403 on a debug port is still treated as a live CDP endpoint',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw-403-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'DevToolsActivePort'),'9222\n/devtools/browser/x');
 const found=await findReusableCdpUrl({
  profilePath:dir,
  preferredPorts:[9222],
  timeoutMs:200,
  fetchImpl:async url=>String(url).includes('127.0.0.1:9222')?{ok:false,status:403}:{ok:false,status:500}
 });
 assert.deepEqual(found,{cdpUrl:'http://127.0.0.1:9222',port:9222});
});

test('reset clears owned processes and runtime locks but keeps login data',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw-reset-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const profile=path.join(root,'qianwen-audioread-profile');
 const hashed=path.join(root,'qianwen-audioread-profile-task1');
 fs.mkdirSync(profile);fs.mkdirSync(hashed);
 for(const dir of [profile,hashed]){
  fs.writeFileSync(path.join(dir,'Cookies'),'keep-login');
  fs.writeFileSync(path.join(dir,'Login Data'),'keep-login');
  fs.writeFileSync(path.join(dir,'Preferences'),'{}');
  fs.writeFileSync(path.join(dir,'SingletonLock'),'lock');
  fs.writeFileSync(path.join(dir,'DevToolsActivePort'),'9222\n/devtools/browser/x');
 }
 assert.deepEqual(new Set(listRelatedProfilePaths(profile)),new Set([path.resolve(profile),path.resolve(hashed)]));
 const killed=[];
 let live=true;
 const logs=[];
 const result=await resetOwnedBrowserState({
  profilePath:profile,
  listCommandLines:dir=>live?[
   '111\tchrome.exe --user-data-dir='+profile+' --remote-debugging-port=9222',
   '222\tchrome.exe --user-data-dir='+hashed+' --type=renderer'
  ].filter(line=>line.includes(dir)):[],
  killProcess:async pid=>{killed.push(pid);live=false;},
  pause:async()=>{},
  log:message=>logs.push(message)
 });
 assert.deepEqual(killed,[111,222]);
 for(const dir of [profile,hashed]){
  assert.equal(fs.existsSync(path.join(dir,'SingletonLock')),false);
  assert.equal(fs.existsSync(path.join(dir,'DevToolsActivePort')),false);
  assert.equal(fs.readFileSync(path.join(dir,'Cookies'),'utf8'),'keep-login');
  assert.equal(fs.readFileSync(path.join(dir,'Login Data'),'utf8'),'keep-login');
  assert.equal(fs.readFileSync(path.join(dir,'Preferences'),'utf8'),'{}');
 }
 assert.ok(!LOGIN_DATA_FILES.includes('SingletonLock'));
 assert.ok(logs.some(line=>/已结束占用千问配置的浏览器进程/.test(line)));
 assert.ok(result.removedLocks.length>=2);
});

test('removeRuntimeLocks never deletes Cookies or Login Data',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw-locks-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'Cookies'),'keep');
 fs.writeFileSync(path.join(dir,'Login Data'),'keep');
 fs.writeFileSync(path.join(dir,'SingletonCookie'),'lock');
 const {removed}=removeRuntimeLocks(dir);
 assert.ok(removed.some(item=>item.endsWith('SingletonCookie')));
 assert.equal(fs.readFileSync(path.join(dir,'Cookies'),'utf8'),'keep');
 assert.equal(fs.readFileSync(path.join(dir,'Login Data'),'utf8'),'keep');
});

test('Qianwen launch resets leftover 9222 Chrome then starts a fresh debug instance',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw-launch-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'Cookies'),'keep-login');
 fs.writeFileSync(path.join(dir,'Login Data'),'keep-login');
 fs.writeFileSync(path.join(dir,'SingletonLock'),'lock');
 fs.writeFileSync(path.join(dir,'DevToolsActivePort'),'9222\n/devtools/browser/x');
 const killed=[];
 let live=true,spawned=null,connected=null;
 const child=new EventEmitter();child.exitCode=null;child.signalCode=null;child.pid=99;child.kill=()=>{};
 const result=await launchNativeQianwen({
  executablePath:'chrome.exe',profile:dir,port:9442,timeoutMs:2000,
  listCommandLines:()=>live?['111\tchrome.exe --user-data-dir='+dir+' --remote-debugging-port=9222']:[],
  killProcess:async pid=>{killed.push(pid);live=false;},
  pause:async()=>{},
  spawn:(exe,args)=>{spawned={exe,args};return child;},
  checkPort:async()=>{},
  fetchImpl:async()=>({ok:true,status:200}),
  findCdp:async()=>{throw Error('must not reuse leftover login Chrome');},
  chromium:{connectOverCDP:async url=>{connected=url;return{contexts:()=>[{pages:()=>[],on(){}}],close:async()=>{}};} }
 });
 assert.deepEqual(killed,[111]);
 assert.equal(fs.existsSync(path.join(dir,'SingletonLock')),false);
 assert.equal(fs.existsSync(path.join(dir,'DevToolsActivePort')),false);
 assert.equal(fs.readFileSync(path.join(dir,'Cookies'),'utf8'),'keep-login');
 assert.equal(result.reused,false);
 assert.equal(result.port,9442);
 assert.equal(connected,'http://127.0.0.1:9442');
 assert.ok(spawned.args.includes('--remote-allow-origins=*'));
 assert.ok(spawned.args.some(arg=>arg.includes('--remote-debugging-port=9442')));
 await result.close();
});

test('fails fast with a clear reset error when a fresh Chrome cannot attach',async()=>{
 await assert.rejects(launchNativeQianwen({
  executablePath:'chrome.exe',profile:'own-profile',port:9442,timeoutMs:500,
  listCommandLines:()=>[],
  killProcess:async()=>{},
  pause:async()=>{},
  spawn:()=>{const child=new EventEmitter();child.exitCode=1;child.signalCode=null;child.pid=7;child.kill=()=>{};return child;},
  checkPort:async()=>{},
  chromium:{connectOverCDP:async()=>{throw Error('no cdp');}}
 }),/已清理旧进程|登录状态已保留|调试端口/);
});

test('process error summary prefers FATAL over an earlier cleanup log line',()=>{
 const message=pickStageError({
  stdout:'[2026-12-02T05:03:46.475Z] LEGACY_PROCESS_CLEANUP disabled: other running tasks are preserved.\n[2026-12-02T05:03:50.176Z] FATAL 无法连接已启动的千问浏览器（端口 9222）。原因：browserContext.newPage: Protocol error (Target.createTarget): Not supported\n'
 });
 assert.match(message,/FATAL 无法连接已启动的千问浏览器/);
 assert.doesNotMatch(message,/LEGACY_PROCESS_CLEANUP/);
});

test('transcribe logs the reset step and records the failure reason on the task',async t=>{
 const {createAdapters}=require('../lib/task-adapters.cjs');
 const {TaskQueue}=require('../lib/task-queue.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw493-ui-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const output=path.join(root,'out'),workDir=path.join(output,'.work');
 fs.mkdirSync(workDir,{recursive:true});
 const media=path.join(output,'clip.mp3');
 fs.writeFileSync(media,'audio');
 const adapters=createAdapters({
  rootDir:path.resolve(__dirname,'..'),
  browserOptions:{launchQianwenContext:async()=>{throw Object.assign(new Error('千问浏览器启动失败。已清理旧进程后仍无法打开调试端口，请重试转写。登录状态已保留。'),{code:'LUMI-BROWSER-RESET'});}}
 });
 const q=new TaskQueue({rootDir:root,stateDir:path.join(root,'state'),adapters,configProvider:()=>({outputDir:output})});
 t.after(()=>q.close());
 q.tasks.push({id:'reuse-fail',kind:'file',type:'download-transcribe',mode:'audio',input:media,title:'clip',config:{},outputDir:output,workDir,artifacts:{mediaPath:media},completedStages:['metadata','download'],status:'queued',stage:'等待转写与导出',stageKey:'transcribe',logs:[],outputs:[],progress:67});
 q._pump();
 await q.whenIdle();
 const task=q.snapshot().tasks.find(item=>item.id==='reuse-fail');
 assert.equal(task.status,'failed');
 assert.equal(task.stage,'转写与导出失败');
 assert.match(task.error,/已清理旧进程/);
 assert.equal(task.errorCode,'LUMI-BROWSER-RESET');
 const messages=task.logs.map(entry=>entry.message).join('\n');
 assert.match(messages,/正在清理此前的千问浏览器进程和运行时锁/);
 assert.ok(task.logs.some(entry=>entry.type==='error'&&/已清理旧进程/.test(entry.message)));
});
