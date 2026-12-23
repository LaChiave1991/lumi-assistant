'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const os=require('os');
const path=require('path');
const {EventEmitter}=require('events');
const {resetOwnedBrowserState}=require('../lib/chrome-session-policy.cjs');
const {launchNativeQianwen}=require('../lib/qianwen-native-browser.cjs');
const {TaskQueue}=require('../lib/task-queue.cjs');

function getterOnlyError(message,name='Error'){
 const error=new Error('hidden');
 if(name)error.name=name;
 Object.defineProperty(error,'message',{
  configurable:true,
  enumerable:false,
  get(){return message;}
 });
 return error;
}

test('Qianwen launch wraps getter-only AbortError instead of assigning message',async()=>{
 const signal=AbortSignal.abort();
 let thrown;
 try{
  await launchNativeQianwen({
   executablePath:'chrome.exe',
   profile:'own-profile',
   port:9442,
   timeoutMs:200,
   resetFirst:false,
   signal,
   listCommandLines:()=>[],
   killProcess:async()=>{},
   pause:async()=>{},
   spawn:()=>{const child=new EventEmitter();child.exitCode=null;child.signalCode=null;child.pid=7;child.kill=()=>{};return child;},
   checkPort:async()=>{},
   chromium:{connectOverCDP:async()=>({contexts:()=>[{pages:()=>[],on(){}}],close:async()=>{}})}
  });
 }catch(error){thrown=error;}
 assert.ok(thrown,'expected launch to fail');
 assert.doesNotMatch(String(thrown.message||thrown),/Cannot set property message/);
 assert.match(String(thrown.message||thrown),/千问|中止|取消|abort/i);
});

test('Qianwen launch wraps a getter-only connection error without mutating it',async()=>{
 let thrown;
 try{
  await launchNativeQianwen({
   executablePath:'chrome.exe',
   profile:'own-profile',
   port:9442,
   timeoutMs:200,
   resetFirst:false,
   listCommandLines:()=>[],
   killProcess:async()=>{},
   pause:async()=>{},
   spawn:()=>{const child=new EventEmitter();child.exitCode=null;child.signalCode=null;child.pid=8;child.kill=()=>{};return child;},
   checkPort:async()=>{throw getterOnlyError('browserContext.newPage: Protocol error (Target.createTarget): Not supported');},
   chromium:{connectOverCDP:async()=>{throw getterOnlyError('should not reach');}}
  });
 }catch(error){thrown=error;}
 assert.ok(thrown,'expected launch to fail');
 assert.doesNotMatch(String(thrown.message||thrown),/Cannot set property message/);
 assert.match(String(thrown.message||thrown),/千问|调试端口|Target\.createTarget|Not supported/);
});

test('empty Qianwen cleanup lists processes once and does not wait when nothing is running',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v50-empty-reset-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const profile=path.join(root,'qianwen-audioread-profile');
 const hashed=path.join(root,'qianwen-audioread-profile-task1');
 fs.mkdirSync(profile);fs.mkdirSync(hashed);
 fs.writeFileSync(path.join(profile,'Cookies'),'keep-login');
 let lists=0;
 const started=Date.now();
 await resetOwnedBrowserState({
  profilePath:profile,
  listCommandLines:async()=>{
   lists+=1;
   await new Promise(resolve=>setTimeout(resolve,20));
   return [];
  },
  killProcess:async()=>{throw new Error('must not kill other or any process when none belong to the profile');},
  pause:async()=>{throw new Error('must not wait when no processes are running');},
  timeoutMs:8000,
  log:()=>{}
 });
 assert.ok(lists<=2,`empty cleanup listed processes ${lists} times; expected at most one scan per related profile`);
 assert.ok(Date.now()-started<400,'empty cleanup should return immediately, not after multi-scan WMI waits');
 assert.equal(fs.readFileSync(path.join(profile,'Cookies'),'utf8'),'keep-login');
});

test('transcribe launch failure after abort is failed with a visible reason, and retry clears stale reuse copy',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v50-queue-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const q=new TaskQueue({
  rootDir:root,
  stateDir:path.join(root,'state'),
  adapters:{
   metadata:async()=>({title:'clip'}),
   download:async()=>({}),
   transcribe:async(task,ctx)=>{
    await new Promise(resolve=>setTimeout(resolve,20));
    await launchNativeQianwen({
     executablePath:'chrome.exe',
     profile:'own-profile',
     port:9442,
     timeoutMs:200,
     resetFirst:false,
     signal:ctx.signal,
     listCommandLines:()=>[],
     spawn:()=>{const child=new EventEmitter();child.exitCode=null;child.signalCode=null;child.pid=9;child.kill=()=>{};return child;},
     checkPort:async()=>{},
     chromium:{connectOverCDP:async()=>({contexts:()=>[{pages:()=>[],on(){}}],close:async()=>{}})}
    });
   }
  }
 });
 t.after(()=>q.close());
 q.enqueue([{input:'https://example.test/a',kind:'url',type:'download-transcribe'}],{outputDir:root});
 for(let i=0;i<80 && q.tasks[0].stageKey!=='transcribe';i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(q.tasks[0].stageKey,'transcribe');
 q.cancel(q.tasks[0].id);
 await q.whenIdle();
 const failed=q.snapshot().tasks[0];
 assert.equal(failed.status,'failed');
 assert.ok(String(failed.error||'').trim(),'failure must keep a visible error so the continue button can show the reason');
 assert.doesNotMatch(failed.error,/Cannot set property message/);
 assert.equal(failed.stage,'转写与导出失败');

 q.tasks[0].progressDetail='转写与导出失败，复用已打开的登录窗口';
 q.tasks[0].stage='转写与导出失败';
 q.adapters.transcribe=async()=>new Promise(()=>{});
 q.retry(q.tasks[0].id);
 assert.equal(q.tasks[0].status,'queued');
 assert.equal(q.tasks[0].progressDetail,'');
 assert.match(q.tasks[0].stage,/等待转写/);
});
