const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.resolve(__dirname,'..');
test('Gemini browser defaults to Chrome and Edge Dev gets a separate profile',()=>{
 const {resolveGeminiBrowser}=require('../lib/gemini-browser-policy.cjs');const exists=()=>true;
 const chrome=resolveGeminiBrowser(undefined,{exists}),edge=resolveGeminiBrowser('edge-dev',{exists});
 assert.equal(chrome.id,'chrome');assert.match(chrome.executablePath,/Google.*Chrome/);assert.match(edge.executablePath,/Edge Dev.*msedge.exe/);
 assert.notEqual(chrome.profile,edge.profile);assert.match(edge.profile,/gemini-aistudio-edge-dev-profile$/);
});
test('Edge Dev discovery checks local install and never silently falls back',()=>{
 const {resolveGeminiBrowser}=require('../lib/gemini-browser-policy.cjs');
 const found=resolveGeminiBrowser('edge-dev',{env:{LOCALAPPDATA:'C:\\TestUser\\Local'},exists:p=>p.startsWith('C:\\TestUser\\Local')});assert.match(found.executablePath,/TestUser/);
 assert.throws(()=>resolveGeminiBrowser('edge-dev',{exists:()=>false}),/未找到 Edge Dev/);
 assert.throws(()=>resolveGeminiBrowser('unknown',{exists:()=>true}),/未知/);
});
test('Gemini pool switches executable and profile only after an idle lease',async()=>{
 const {createBrowserPool}=require('../lib/browser-pool.cjs');const calls=[];let closed=0;
 const pool=createBrowserPool({launchGeminiContext:async({profile,...options})=>{calls.push({profile,...options});return{pages:()=>[],on:()=>{},close:async()=>closed++};},resolveGeminiBrowser:id=>({id:id||'chrome',executablePath:id==='edge-dev'?'edge.exe':'chrome.exe',profile:id==='edge-dev'?'edge-profile':'chrome-profile'}),chromium:{launchPersistentContext:async(profile,options)=>{calls.push({profile,...options});return{pages:()=>[],on:()=>{},close:async()=>closed++};}}});
 try{const a=await pool.acquire('gemini',{browser:'chrome'});await assert.rejects(pool.acquire('gemini',{browser:'edge-dev'}),/占用/);assert.equal(closed,0);await a.release();
 const b=await pool.acquire('gemini',{browser:'edge-dev'});assert.equal(closed,1);assert.equal(calls[1].executablePath,'edge.exe');assert.equal(calls[1].profile,'edge-profile');await b.release();
 const c=await pool.acquire('gemini',{browser:'edge-dev'});assert.equal(calls.length,2);await c.release();
 const d=await pool.acquire('ai');assert.match(calls[2].executablePath,/chrome.exe$/i);await d.release();}finally{await pool.close();}
});
test('AI adapter forwards selected browser from the task snapshot',async t=>{
 const {createAdapters}=require('../lib/task-adapters.cjs');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-edge-adapter-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const source=path.join(dir,'test_原文.md');fs.writeFileSync(source,'test');let acquire;
 const adapters=createAdapters({rootDir:root,browserPool:{acquire:async(role,opts)=>{acquire={role,...opts};return{port:9444,profile:'edge-profile',release:async()=>{}};},close:async()=>{}},runProcess:async(cmd,args,opts)=>{fs.mkdirSync(opts.env.QW_AI_OUTPUT_DIR,{recursive:true});fs.writeFileSync(path.join(opts.env.QW_AI_OUTPUT_DIR,'test_深度文章.html'),'<!DOCTYPE html><html><head></head><body>ok</body></html>');return{stdout:''};}});t.after(()=>adapters.close());
 await adapters.ai({id:'edge',title:'test',kind:'markdown',input:source,outputDir:dir,config:{aiProvider:'gemini',geminiBrowser:'edge-dev'},artifacts:{originalPath:source}},{signal:new AbortController().signal});assert.equal(acquire.browser,'edge-dev');assert.equal(acquire.role,'gemini');
});
test('UI and native login share the browser setting and standard browser definitions',()=>{
 const ui=fs.readFileSync(path.join(root,'ui/index.html'),'utf8'),renderer=fs.readFileSync(path.join(root,'ui/renderer.js'),'utf8'),host=fs.readFileSync(path.join(root,'host/Program.cs'),'utf8');
 assert.match(ui,/id="geminiBrowser"/);assert.match(ui,/value="edge-dev"/);assert.match(renderer,/geminiBrowser:.*geminiBrowser/);assert.match(host,/gemini-browsers.json/);assert.match(host,/geminiBrowser/);
});
