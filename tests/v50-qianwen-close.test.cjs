'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('events');
const {launchNativeQianwen}=require('../lib/qianwen-native-browser.cjs');
const {createBrowserPool}=require('../lib/browser-pool.cjs');

function starterChild(){
 const child=new EventEmitter();
 child.exitCode=null;
 child.signalCode=null;
 child.pid=42;
 child.kill=()=>{};
 return child;
}

test('closing a headed Qianwen session quits the owned debug Chrome even if the starter process already exited',async()=>{
 const killed=[];
 const child=starterChild();
 let browserClosed=0;
 const result=await launchNativeQianwen({
  executablePath:'chrome.exe',
  profile:'own-profile',
  port:9442,
  timeoutMs:2000,
  resetFirst:false,
  choosePort:false,
  listCommandLines:()=>['99\tchrome.exe --user-data-dir=own-profile --remote-debugging-port=9442'],
  killProcess:async pid=>{killed.push(pid);},
  pause:async()=>{},
  checkPort:async()=>{},
  spawn:()=>{
   queueMicrotask(()=>{child.exitCode=0;child.emit('exit',0);});
   return child;
  },
  chromium:{
   connectOverCDP:async()=>{
    if(child.exitCode===null)throw Error('CDP not ready yet');
    return{contexts:()=>[{pages:()=>[{url:()=>'https://www.qianwen.com/discover/audioread'}],on(){}}],close:async()=>{browserClosed+=1;}};
   }
  }
 });
 await result.close();
 assert.equal(browserClosed,1);
 assert.ok(killed.includes(99),'must quit the remaining Qianwen debug Chrome, not skip because the starter already exited');
 assert.ok(!killed.includes(3936),'must not kill an unrelated Chrome or UGit process');
});

test('transcribe lease release closes the owned Qianwen debug session after success or failure',async()=>{
 let contextClosed=0;
 const login={close:async()=>{}},extra={close:async()=>{}};
 const pages=[login];
 const pool=createBrowserPool({
  launchQianwenContext:async()=>({
   close:async()=>{contextClosed+=1;},
   pages:()=>pages,
   on(){}
  }),
  profiles:{transcribe:'C:/Users/demo/.openclaw/qianwen-audioread-profile'}
 });
 const ok=await pool.acquire('transcribe');
 pages.push(extra);
 await ok.release();
 assert.equal(contextClosed,1,'successful transcribe must close the owned debug window/session');

 const failing=await pool.acquire('transcribe');
 try{
  throw new Error('transcribe failed');
 }catch{
  await failing.release();
 }
 assert.equal(contextClosed,2,'failed transcribe must also close the owned debug window/session');
 await pool.close();
});
