const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {GEMINI_MODELS,resolveGeminiModel,assertThinkingSupported,LEGACY_DEFAULT_MODEL}=require('../lib/gemini-models.cjs');
const {normalizeThinkingLevel,normalizeGeminiSelection}=require('../lib/gemini-settings.cjs');
const {assertSettings}=require('../lib/gemini-web.cjs');

test('catalog uses official December 2026 Gemini 4 and current Gemini 3 IDs',()=>{
 const ids=GEMINI_MODELS.map(m=>m.id);
 for(const id of ['gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-4-argon','gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite','gemini-3.1-pro-preview'])assert.ok(ids.includes(id),id);
 assert.equal(resolveGeminiModel(),LEGACY_DEFAULT_MODEL);
 assert.equal(resolveGeminiModel('gemini-4-carbon'),'gemini-4-carbon');
 assert.throws(()=>resolveGeminiModel('gemini-flash-latest'),/官方模型/);
});

test('thinking mode includes Minimal and rejects unsupported pairs',()=>{
 assert.equal(normalizeThinkingLevel('minimal'),'Minimal');
 assert.doesNotThrow(()=>normalizeGeminiSelection('gemini-3.8-flash','minimal'));
 assert.throws(()=>assertThinkingSupported('gemini-4-carbon','minimal'),/不支持/);
 assert.throws(()=>normalizeGeminiSelection('gemini-4-carbon','minimal'),/不支持/);
 const picked=normalizeGeminiSelection('gemini-4-neon','medium');
 assert.equal(picked.model,'gemini-4-neon');
 assert.equal(picked.thinkingLevel,'Medium');
});

test('settings assertion follows the selected model instead of only 3.8 Flash',()=>{
 assert.doesNotThrow(()=>assertSettings('Gemini 4 Carbon gemini-4-carbon','High','high','gemini-4-carbon'));
 assert.throws(()=>assertSettings('Gemini 4 Carbon gemini-4-carbon','High','high','gemini-3.8-flash'),/3.8/);
 assert.throws(()=>assertSettings('gemini-3.8-flash','High','high','gemini-4-carbon'),/Carbon/);
 assert.throws(()=>assertSettings('gemini-4-carbon gemini-3.8-flash','High','high','gemini-4-carbon'),/未确认/);
});

test('article and video adapters propagate selected model and thinking level',async t=>{
 const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v493-env-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const {createAdapters}=require('../lib/task-adapters.cjs');
 const outputDir=path.join(dir,'out');fs.mkdirSync(outputDir);
 const input=path.join(outputDir,'sample.md');fs.writeFileSync(input,'test fixture');
 let seen;
 const a=createAdapters({rootDir:root,browserReuse:false,runProcess:async(cmd,args,opts)=>{
  seen={model:opts.env.QW_GEMINI_MODEL,level:opts.env.QW_GEMINI_THINKING_LEVEL};
  fs.writeFileSync(path.join(opts.env.QW_AI_OUTPUT_DIR,'sample_深度文章.html'),'<!doctype html><html><head></head><body>DONE</body></html>');
  return{stdout:''};
 }});
 try{
  await a.ai({id:'selected',title:'标题',type:'summarize-markdown',kind:'markdown',input,outputDir,config:{aiProvider:'gemini',geminiThinkingLevel:'medium',geminiModel:'gemini-4-carbon'},artifacts:{originalPath:input}},{signal:new AbortController().signal,log:()=>{}});
  assert.deepEqual(seen,{model:'gemini-4-carbon',level:'medium'});
 }finally{await a.close();}
});

test('different Gemini models do not deduplicate even with the same thinking level',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v493-q-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const {TaskQueue}=require('../lib/task-queue.cjs');
 const q=new TaskQueue({rootDir:dir,stateDir:path.join(dir,'state'),adapters:{}});
 t.after(()=>q.close());
 const inputs=[{input:'https://example.test/v',type:'download-transcribe-ai'}];
 const a=q.enqueue(inputs,{aiProvider:'gemini',geminiThinkingLevel:'high',geminiModel:'gemini-3.8-flash'});
 const b=q.enqueue(inputs,{aiProvider:'gemini',geminiThinkingLevel:'high',geminiModel:'gemini-4-carbon'});
 const same=q.enqueue(inputs,{aiProvider:'gemini',geminiThinkingLevel:'High',geminiModel:'gemini-3.8-flash'});
 assert.notEqual(a.taskIds[0],b.taskIds[0]);
 assert.equal(a.taskIds[0],same.taskIds[0]);
 q.cancel();
});
