const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
test('save toast appears only after confirmed success and repeat saves reset its timer',async()=>{
 const {createSettingsToast,saveSettings}=require('../lib/settings-toast.cjs');const element={hidden:true,textContent:''},timers=new Map();let id=0;const toast=createSettingsToast({element,setTimer:(fn,ms)=>{timers.set(++id,{fn,ms});return id;},clearTimer:key=>timers.delete(key)});let resolve;const pending=saveSettings({save:()=>new Promise(r=>resolve=r),apply:()=>{},toast});assert.equal(element.hidden,true);
 resolve({geminiBrowser:'edge-dev'});await pending;assert.equal(element.hidden,false);assert.equal(element.textContent,'设置保存成功');assert.equal(timers.get(1).ms,2500);
 toast.show();assert.equal(timers.size,1);timers.get(2).fn();assert.equal(element.hidden,true);
});
test('failed settings save never displays a success toast or applies unsaved settings',async()=>{
 const {saveSettings}=require('../lib/settings-toast.cjs');let shown=0,applied=0;
 await assert.rejects(saveSettings({save:async()=>{throw Error('disk full');},apply:()=>applied++,toast:{show:()=>shown++}}),/disk full/);assert.equal(shown,0);assert.equal(applied,0);
});
test('toast is accessible, non-blocking and respects reduced motion',()=>{
 const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');const toastTag=read('ui/index.html').match(/<[^>]*id="settingsToast"[^>]*>/)?.[0];assert.ok(toastTag);assert.match(toastTag,/role="status"/);assert.match(toastTag,/aria-live="polite"/);assert.match(read('ui/renderer.js'),/LumiSettingsToast.saveSettings/);assert.match(read('ui/styles.css'),/prefers-reduced-motion/);assert.match(read('ui/styles.css'),/pointer-events:\s*none/);
});
