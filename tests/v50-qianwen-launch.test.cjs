'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const {EventEmitter}=require('events');
const {findReusableCdpUrl,chooseQianwenDebugPort,isQianwenCdpIdentity}=require('../lib/chrome-session-policy.cjs');
const {launchNativeQianwen}=require('../lib/qianwen-native-browser.cjs');

const QIANWEN_PROFILE='C:/Users/demo/.openclaw/qianwen-audioread-profile';

function jsonResponse(status,body){
 return{
  ok:status>=200&&status<300,
  status,
  json:async()=>body,
  text:async()=>JSON.stringify(body)
 };
}

function ugitFetch(port=9222){
 return async url=>{
  if(!String(url).includes('127.0.0.1:'+port))return{ok:false,status:500};
  if(String(url).includes('/json/version'))return jsonResponse(200,{
   Browser:'Chrome/122.0.6261.39 Electron/28.2.0',
   'User-Agent':'Mozilla/5.0 Electron/28.2.0',
   webSocketDebuggerUrl:'ws://127.0.0.1:'+port+'/devtools/browser/ugit'
  });
  return jsonResponse(200,[{
   type:'page',
   url:'file:///C:/Users/demo/AppData/Local/UGit/app-5.55.1/index.html',
   title:'UGit'
  }]);
 };
}

function qianwenFetch(port,profile=QIANWEN_PROFILE){
 return async url=>{
  if(!String(url).includes('127.0.0.1:'+port))return{ok:false,status:500};
  if(String(url).includes('/json/version'))return jsonResponse(200,{
   Browser:'Chrome/158.0.8127.37',
   'User-Agent':'Mozilla/5.0 Chrome/158.0.8127.37',
   webSocketDebuggerUrl:'ws://127.0.0.1:'+port+'/devtools/browser/qw',
   userDataDir:profile
  });
  return jsonResponse(200,[{
   type:'page',
   url:'https://www.qianwen.com/discover/audioread',
   title:'千问'
  }]);
 };
}

test('UGit or other Electron 9222 is not treated as a ready Qianwen browser',async()=>{
 const found=await findReusableCdpUrl({
  profilePath:QIANWEN_PROFILE,
  preferredPorts:[9222],
  fallbackPorts:[],
  includeActivePort:false,
  timeoutMs:200,
  fetchImpl:ugitFetch(9222)
 });
 assert.equal(found,null);
 assert.equal(isQianwenCdpIdentity({
  profilePath:QIANWEN_PROFILE,
  version:{Browser:'Chrome/122.0.6261.39 Electron/28.2.0'},
  targets:[{url:'file:///C:/Users/demo/AppData/Local/UGit/app-5.55.1/index.html'}]
 }),false);
});

test('a Chrome DevTools endpoint on the Qianwen profile is accepted',()=>{
 assert.equal(isQianwenCdpIdentity({
  profilePath:QIANWEN_PROFILE,
  version:{Browser:'Chrome/158.0.8127.37',userDataDir:QIANWEN_PROFILE},
  targets:[{url:'https://www.qianwen.com/discover/audioread'}]
 }),true);
});

test('occupied UGit 9222 is skipped and a free port is chosen for Qianwen',async()=>{
 const port=await chooseQianwenDebugPort({
  profilePath:QIANWEN_PROFILE,
  preferredPorts:[9222,9442],
  fetchImpl:ugitFetch(9222),
  isPortFree:async value=>value===9442
 });
 assert.equal(port,9442);
});

test('host login does not hard-code 9222 or treat any 200/403 CDP as Qianwen',()=>{
 const src=fs.readFileSync(path.join(__dirname,'../host/Program.cs'),'utf8');
 const openStart=src.indexOf('private void OpenQianwenLogin()');
 const openEnd=src.indexOf('private void OpenGeminiLogin()',openStart);
 const open=src.slice(openStart,openEnd);
 assert.doesNotMatch(open,/StartQianwenChrome\(\s*chrome,\s*profile,\s*9222\s*\)/);
 assert.match(src,/IsQianwenCdpReady|isQianwenCdp|qianwen-audioread-profile|userDataDir|Electron/);
 assert.match(src,/ChooseQianwenDebugPort|chooseQianwenDebugPort/);
 assert.doesNotMatch(src,/未能连接到已打开的登录窗口/);
});

test('headed Qianwen launch shows a window and keeps waiting after the starter process exits',async()=>{
 let spawned=null;
 let attempts=0;
 const child=new EventEmitter();
 child.exitCode=null;
 child.signalCode=null;
 child.pid=42;
 child.kill=()=>{};
 const result=await launchNativeQianwen({
  executablePath:'chrome.exe',
  profile:'own-profile',
  port:9442,
  timeoutMs:2000,
  resetFirst:false,
  listCommandLines:()=>[],
  killProcess:async()=>{},
  pause:async()=>{},
  checkPort:async()=>{},
  spawn:(exe,args,opts)=>{
   spawned={exe,args,opts};
   queueMicrotask(()=>{child.exitCode=0;child.emit('exit',0);});
   return child;
  },
  chromium:{
   connectOverCDP:async()=>{
    attempts+=1;
    if(attempts<3)throw Error('CDP not ready yet');
    return{contexts:()=>[{pages:()=>[],on(){}}],close:async()=>{}};
   }
  }
 });
 assert.ok(spawned,'browser should be started');
 assert.equal(spawned.opts&&spawned.opts.windowsHide,false);
 assert.ok(attempts>=3);
 assert.equal(result.reused,false);
 assert.equal(result.port,9442);
 await result.close();
});

test('Qianwen launch failure explains a real start or port problem, not a missing open page',async()=>{
 await assert.rejects(launchNativeQianwen({
  executablePath:'chrome.exe',
  profile:'own-profile',
  port:9442,
  timeoutMs:400,
  resetFirst:false,
  listCommandLines:()=>[],
  killProcess:async()=>{},
  pause:async()=>{},
  checkPort:async()=>{},
  spawn:()=>{
   const child=new EventEmitter();
   child.exitCode=1;
   child.signalCode=null;
   child.pid=7;
   child.kill=()=>{};
   return child;
  },
  chromium:{connectOverCDP:async()=>{throw Error('ECONNREFUSED');}}
 }),error=>{
  const text=String(error.message||error);
  assert.doesNotMatch(text,/未能连接到已打开的登录窗口|请先打开网页|不必关闭该窗口/);
  assert.match(text,/启动后退出|调试端口|登录状态|未就绪|占用/);
  return true;
 });
});
