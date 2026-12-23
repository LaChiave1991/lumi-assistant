const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveSource, safeTitle } = require('../lib/source-metadata.cjs');
const { createAdapters, runProcess } = require('../lib/task-adapters.cjs');
const { createBrowserPool: createPool } = require('../lib/browser-pool.cjs');
// Qianwen is native headed now; lifecycle tests retain fake contexts and no real browser.
const createBrowserPool=options=>createPool({...options,launchQianwenContext:options.launchQianwenContext||(({profile,...opts})=>options.chromium.launchPersistentContext(profile,opts))});
const {writeTranscriptProof,verifyTranscriptProof}=require('../lib/transcript-provenance.cjs');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v2-adapters-'));
const info = { title: '  作者【精确】 标题: /?  ', owner: {name:'作者'}, pages:[{page:1,cid:11,part:'第一集'},{page:2,cid:22,part:'第二集'}] };

test('Bili preserves exact author title and requested p/cid without inventing a part title', async () => {
  const source = await resolveSource('https://www.bilibili.com/video/BV1abcde1234?p=2', {fetchJson:async()=>({code:0,data:info})});
  assert.equal(source.title, info.title);
  assert.equal(source.sourceInfo.rawTitle, info.title);
  assert.equal(source.sourceInfo.cid,22);
  assert.equal(source.sourceInfo.part,2);
  assert.equal(source.sourceInfo.partTitle,'第二集');
  assert.equal(source.sourceInfo.internalStem,'BV1abcde1234_p2');
  const byCid = await resolveSource('https://www.bilibili.com/video/BV1abcde1234?cid=11', {fetchJson:async()=>({code:0,data:info})});
  assert.equal(byCid.sourceInfo.cid,11);
  await assert.rejects(resolveSource('https://www.bilibili.com/video/BV1abcde1234?p=3',{fetchJson:async()=>({code:0,data:info})}), /分 P|page|part/i);
});

test('missing remote title fails; safe filename only changes Windows requirements', async () => {
  await assert.rejects(resolveSource('BV1abcde1234',{fetchJson:async()=>({code:0,data:{...info,title:''}})}), /标题|title/i);
  const raw='【作者】  精确 :标题?/.';
  assert.equal(safeTitle(raw),'【作者】  精确 _标题___');
  assert.equal(safeTitle('CON'),'_CON');
  assert.ok(safeTitle('中'.repeat(300)).length <= 120);
});

test('generic sources use yt-dlp metadata and local files retain basename', async () => {
  let command;
  const source=await resolveSource('https://example.test/video',{runProcess:async(...args)=>{command=args;return {stdout:JSON.stringify({title:'原作者标题',id:'remote-1',extractor:'Example'})};}});
  assert.equal(source.title,'原作者标题');
  assert.ok(command[1].includes('--print'));
  assert.ok(command[1].includes('--no-playlist'));
  const dir=temp(); const file=path.join(dir,'给定 文件.m4a'); fs.writeFileSync(file,'media');
  assert.equal((await resolveSource(file,{kind:'file'})).title,'给定 文件');
  fs.rmSync(dir,{recursive:true,force:true});
});

function taskAt(dir, extra={}) {return {id:'task1',input:'BV1abcde1234',kind:'url',type:'download-transcribe-ai',mode:'audio',config:{aiProvider:'api',aiApiKey:'very-secret'},title:info.title,sourceInfo:{rawTitle:info.title,bvid:'BV1abcde1234',part:2,cid:22,internalStem:'BV1abcde1234_p2',url:'https://www.bilibili.com/video/BV1abcde1234?p=2'},workDir:path.join(dir,'.work'),outputDir:dir,artifacts:{},...extra};}
function context(onPublish) {return {signal:new AbortController().signal,log:()=>{},update:()=>{},publishOutput:onPublish};}
function certify(file,task){const stem=task.sourceInfo.internalStem;
 if(!task.artifacts.mediaPath){task.artifacts.mediaPath=path.join(task.outputDir,'media.mp3');fs.writeFileSync(task.artifacts.mediaPath,'media');}
 writeTranscriptProof(file,{stem,mediaPath:task.artifacts.mediaPath,recordTitle:stem,method:'native-export'});
}

test('success logs and a plausible filename cannot publish an uncertified transcript from another record',async()=>{
  const dir=temp(),t=taskAt(dir);t.artifacts.mediaPath=path.join(dir,'media.mp3');fs.writeFileSync(t.artifacts.mediaPath,'new media');let published=0;
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args,opts)=>{const file=path.join(t.workDir,'BV1abcde1234_p2_原文.md');fs.writeFileSync(file,'前一个任务的长原文'.repeat(1000));await opts.onLine(`DOM_FALLBACK_OK wrote ${file} (20000 bytes)`);return{stdout:''};}});
  await assert.rejects(adapters.transcribe(t,context(()=>published++)),/来源|proof|原文/i);assert.equal(published,0);await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});
test('video AI stage refuses a cached original without matching media and record proof',async()=>{
  const dir=temp(),t=taskAt(dir);t.artifacts.mediaPath=path.join(dir,'media.mp3');fs.writeFileSync(t.artifacts.mediaPath,'new media');
  t.artifacts.originalPath=path.join(dir,`${safeTitle(t.title)}_原文.md`);fs.writeFileSync(t.artifacts.originalPath,'前一个任务的原文');let calls=0;
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args,opts)=>{calls++;fs.writeFileSync(path.join(opts.env.QW_AI_OUTPUT_DIR,`${safeTitle(t.title)}_深度文章.html`),'<!doctype html><html><head></head><body>旧内容</body></html>');return{stdout:''};}});
  await assert.rejects(adapters.ai(t,context(()=>{})),/来源|proof|转写/i);assert.equal(calls,0);await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('metadata persists exact source.json and completed original publishes before guide/process finishes', async () => {
  const dir=temp(); const t=taskAt(dir); let published=[]; let stageFinished=false;
  fs.mkdirSync(t.workDir,{recursive:true}); t.artifacts.mediaPath=path.join(dir,'media.mp3'); fs.writeFileSync(t.artifacts.mediaPath,'audio');
  const adapters=createAdapters({rootDir:dir,browserReuse:false,resolveSource:async()=>({title:info.title,sourceInfo:t.sourceInfo}),runProcess:async(cmd,args,opts)=>{
    assert.equal(opts.env.QW_DEEPSEEK_ENABLED,'0'); assert.equal(opts.env.QW_TARGET_DIR,t.workDir);
    assert.equal(opts.env.QW_V2_FAST_MODE,'0');assert.equal(opts.env.QW_V2_TASK_MODE,'1');
    assert.equal(opts.env.QW_UPLOAD_WAIT_SECONDS,'5');assert.equal(opts.env.QW_EXPORT_WAIT_SECONDS,'5');
    assert.ok(fs.existsSync(path.join(t.workDir,'BV1abcde1234_p2.mp3')));
    const original=path.join(t.workDir,'BV1abcde1234_p2_原文.md');fs.writeFileSync(original,'完整原文');
    certify(original,t);
    await opts.onLine(`DONE ${original} (12 bytes)`);
    assert.equal(published.length,1); assert.equal(stageFinished,false);
    const guide=path.join(t.workDir,'BV1abcde1234_p2_导读.md');fs.writeFileSync(guide,'完整导读');certify(guide,t);await opts.onLine(`DONE ${guide} (12 bytes)`);
    stageFinished=true;return {stdout:''};
  }});
  const ctx=context(p=>{assert.ok(fs.existsSync(p));assert.ok(p.startsWith(dir));published.push(p);});
  await adapters.metadata(t,ctx); assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'source.json'))).rawTitle,info.title);
  const result=await adapters.transcribe(t,ctx); assert.equal(published.length,2); assert.equal(fs.readFileSync(result.originalPath,'utf8'),'完整原文');
  await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('partial or foreign exports are not published and original survives AI failure', async () => {
  const dir=temp(); const t=taskAt(dir); let outputs=[];
  fs.mkdirSync(t.workDir,{recursive:true}); t.artifacts.mediaPath=path.join(dir,'media.mp3');fs.writeFileSync(t.artifacts.mediaPath,'media');
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args,opts)=>{
    if(args.includes('--deepseek-md')) {fs.writeFileSync(path.join(opts.env.QW_AI_OUTPUT_DIR,'x.html'),'<!doctype html><html><body>partial');throw Error('AI failed');}
    fs.writeFileSync(path.join(t.workDir,'unrelated_原文.md'),'foreign');fs.writeFileSync(path.join(t.workDir,'BV1abcde1234_p2_原文.md.part'),'partial');return {stdout:''};
  }});
  await assert.rejects(adapters.transcribe(t,context(p=>outputs.push(p))),/原文|original/i);assert.deepEqual(outputs,[]);
  t.artifacts.originalPath=path.join(dir,'完整_原文.md');fs.writeFileSync(t.artifacts.originalPath,'已交付');
  certify(t.artifacts.originalPath,t);
  await assert.rejects(adapters.ai(t,context(p=>outputs.push(p))), /AI failed/);assert.equal(fs.readFileSync(t.artifacts.originalPath,'utf8'),'已交付');assert.deepEqual(outputs,[]);
  await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('AI gets final originalPath and only publishes validated complete HTML', async () => {
  const dir=temp();const t=taskAt(dir);t.artifacts.originalPath=path.join(dir,`${safeTitle(t.title)}_原文.md`);fs.writeFileSync(t.artifacts.originalPath,'原文');certify(t.artifacts.originalPath,t);let outputs=[];
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args,opts)=>{
    assert.equal(args[args.indexOf('--deepseek-md')+1],t.artifacts.originalPath);assert.equal(opts.env.QW_AI_PROVIDER,'api');
    assert.equal(opts.env.QW_V2_FAST_MODE,'0');assert.equal(opts.env.QW_V2_TASK_MODE,'1');
    const out=path.join(opts.env.QW_AI_OUTPUT_DIR,`${safeTitle(t.title)}_深度文章.html`);fs.writeFileSync(out,'<!DOCTYPE html><html><head><title>文章</title></head><body>内容</body></html>');return {stdout:''};
  }});
  const result=await adapters.ai(t,context(p=>outputs.push(p)));assert.equal(outputs[0],result.htmlPath);assert.ok(fs.readFileSync(result.htmlPath,'utf8').endsWith('</html>'));
  await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('process cancellation and deadlines terminate only their own children and redact secrets', async () => {
  const controller=new AbortController();let lines=[];
  const work=runProcess(process.execPath,['-e',"console.log('very-secret');setTimeout(()=>{},20000)"],{signal:controller.signal,secrets:['very-secret'],onLine:s=>lines.push(s),timeoutMs:10000,killGraceMs:10});
  setTimeout(()=>controller.abort(),200);await assert.rejects(work,/取消|abort/i);assert.ok(!lines.join('').includes('very-secret'));
  await assert.rejects(runProcess(process.execPath,['-e','setTimeout(()=>{},20000)'],{timeoutMs:100,killGraceMs:10}),/超时|deadline|timeout/i);
});

test('browser pool serializes each profile, resets Qianwen between leases, closes only owned context', async () => {
  let launches=0,closed=0;
  const pool=createBrowserPool({launchQianwenContext:async({port})=>{launches++;assert.equal(port,9442);return {close:async()=>closed++,pages:()=>[],on(){}};},profiles:{transcribe:'C:/fake/profile'},ports:{transcribe:9442}});
  const first=await pool.acquire('transcribe');await assert.rejects(pool.acquire('transcribe'),/busy|占用/i);await first.release();
  const second=await pool.acquire('transcribe');assert.equal(launches,2);await second.release();await pool.close();assert.equal(closed,2);
});

test('DOM PARTIAL acknowledgement never publishes or reports successful original', async () => {
  const dir=temp();const t=taskAt(dir);t.artifacts.mediaPath=path.join(dir,'media.mp3');fs.writeFileSync(t.artifacts.mediaPath,'media');const outputs=[];
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args,opts)=>{const file=path.join(t.workDir,'BV1abcde1234_p2_原文.md');fs.writeFileSync(file,'不完整逐字稿');await opts.onLine(`DOM_FALLBACK_OK wrote ${file} (20 bytes) [PARTIAL]`);return {stdout:''};}});
  await assert.rejects(adapters.transcribe(t,context(p=>outputs.push(p))),/不完整|partial/i);assert.equal(outputs.length,0);await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('DOM complete acknowledgement publishes immediately before engine final exit', async () => {
  const dir=temp();const t=taskAt(dir);t.artifacts.mediaPath=path.join(dir,'media.mp3');fs.writeFileSync(t.artifacts.mediaPath,'media');const outputs=[];
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args,opts)=>{const file=path.join(t.workDir,'BV1abcde1234_p2_原文.md');fs.writeFileSync(file,'完整逐字稿');certify(file,t);await opts.onLine(`DOM_FALLBACK_OK wrote ${file} (20 bytes)`);assert.equal(outputs.length,1);return {stdout:''};}});
  await adapters.transcribe(t,context(p=>outputs.push(p)));await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('multi-part video uses yt-dlp merge and publishes author filename', async () => {
  const dir=temp();const t=taskAt(dir,{mode:'video'});let outputs=[];
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args)=>{if(cmd==='ffprobe')return{stdout:JSON.stringify({streams:[{codec_type:'video',codec_name:'h264',width:1280,height:720,avg_frame_rate:'30/1'}],format:{duration:10}})};if(cmd==='ffmpeg'){fs.writeFileSync(args.at(-1),'verified-video');return{stdout:''};}assert.equal(cmd,'yt-dlp');assert.equal(args[args.indexOf('-f')+1],'bv*+ba/b');const file=args[args.indexOf('-o')+1].replace('%(ext)s','mp4');fs.writeFileSync(file,'merged-video-and-audio');return {stdout:file};}});
  const result=await adapters.download(t,context(p=>outputs.push(p)));assert.equal(path.basename(result.mediaPath),safeTitle(info.title)+'.mp4');assert.equal(outputs[0],result.mediaPath);await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('browser pool respects requested headless setting', async () => {
  let options;const pool=createBrowserPool({chromium:{launchPersistentContext:async(profile,opts)=>{options=opts;return {close:async()=>{}};}},profiles:{ai:'C:/fake/profile'}});
  const lease=await pool.acquire('ai',{headless:true});assert.equal(options.headless,true);await lease.release();await pool.close();
});

test('deadline still terminates process when a publication/log callback failed earlier', async () => {
  const started=Date.now();await assert.rejects(runProcess(process.execPath,['-e',"console.log('ready');setTimeout(()=>{},5000)"],{timeoutMs:500,killGraceMs:10,onLine:()=>{throw Error('callback failed');}}),/callback failed/);assert.ok(Date.now()-started<4500,'callback failure must not disable timeout cleanup');
});

test('cid-only Bili input canonicalizes download URL to selected p', async () => {
  const source=await resolveSource('https://www.bilibili.com/video/BV1abcde1234?cid=22',{fetchJson:async()=>({code:0,data:info})});assert.equal(new URL(source.sourceInfo.url).searchParams.get('p'),'2');
});

test('long Windows output path shortens final stem but source.json retains exact raw title', async () => {
  const dir=temp();const deep=path.join(dir,'a'.repeat(80),'b'.repeat(65));fs.mkdirSync(deep,{recursive:true});const t=taskAt(deep,{title:'原标题'.repeat(80)});t.sourceInfo={rawTitle:t.title,localPath:'x'};const media=path.join(dir,'input.mp3');fs.writeFileSync(media,'audio');t.kind='file';t.input=media;
  const adapters=createAdapters({rootDir:dir,browserReuse:false});const result=await adapters.download(t,context(()=>{}));assert.ok(result.mediaPath.length<=240,`Windows path length ${result.mediaPath.length}`);await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('secret redaction affects logs but never corrupts metadata transport title', async () => {
  const result=await runProcess(process.execPath,['-e',"console.log(JSON.stringify({title:'very-secret'}))"],{secrets:['very-secret']});assert.equal(JSON.parse(result.stdout).title,'very-secret');
});

test('retry cannot mistake an earlier partial DOM file for a completed transcript', async () => {
  const dir=temp();const t=taskAt(dir);t.artifacts.mediaPath=path.join(dir,'media.mp3');fs.writeFileSync(t.artifacts.mediaPath,'media');let attempts=0;
  const adapters=createAdapters({rootDir:dir,browserReuse:false,runProcess:async(cmd,args,opts)=>{const file=path.join(t.workDir,'BV1abcde1234_p2_原文.md');attempts++;if(attempts===1){fs.writeFileSync(file,'不完整'.repeat(2500));await opts.onLine(`DOM_FALLBACK_OK wrote ${file} (15000 bytes) [PARTIAL]`);}else{assert.equal(fs.existsSync(file),false,'partial original must be quarantined before engine scan');fs.writeFileSync(file,'完整');certify(file,t);await opts.onLine(`DONE ${file} (6 bytes)`);}return {stdout:''};}});
  await assert.rejects(adapters.transcribe(t,context(()=>{})),/partial/i);const result=await adapters.transcribe(t,context(()=>{}));assert.equal(fs.readFileSync(result.originalPath,'utf8'),'完整');await adapters.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('browser lease release closes only task-created pages and preserves baseline login page', async () => {
  let loginClosed=0,taskClosed=0;const login={close:async()=>loginClosed++};const taskPage={close:async()=>taskClosed++};const pages=[login];const pool=createBrowserPool({chromium:{launchPersistentContext:async()=>({pages:()=>pages,close:async()=>{}})},profiles:{ai:'C:/fake/profile'}});
  const lease=await pool.acquire('ai');pages.push(taskPage);await lease.release();assert.equal(taskClosed,1);assert.equal(loginClosed,0);await pool.close();
});

test('idle browser release rejects busy lease without closing any owned context', async () => {
  let closed=0;const session=()=>({close:async()=>closed++,pages:()=>[],on(){}});const pool=createBrowserPool({resolveGeminiBrowser:()=>({id:'chrome',executablePath:'chrome.exe',profile:'C:/fake/gemini'}),launchGeminiContext:async()=>session(),chromium:{launchPersistentContext:async()=>session()},profiles:{ai:'C:/fake/ai',gemini:'C:/fake/gemini'}});
  const idle=await pool.acquire('ai');await idle.release();const busy=await pool.acquire('gemini');
  await assert.rejects(pool.releaseIdle(),/busy|占用/i);assert.equal(closed,0);
  await busy.release();await pool.releaseIdle();assert.equal(closed,2);await pool.close();
});

test('idle browser release permits later acquire to relaunch and blocks acquire during release', async () => {
  let launches=0,finishClose;const closing=new Promise(resolve=>finishClose=resolve);
  const pool=createBrowserPool({chromium:{launchPersistentContext:async()=>{launches++;return {close:async()=>{if(launches===1)await closing;},pages:()=>[],on(){}};}},profiles:{ai:'C:/fake/ai'}});
  const first=await pool.acquire('ai');await first.release();const releasing=pool.releaseIdle();
  await assert.rejects(pool.acquire('ai'),/releasing|释放/i);assert.equal(launches,1);
  finishClose();await releasing;const second=await pool.acquire('ai');assert.equal(launches,2);await second.release();await pool.close();
});

test('adapters expose releaseBrowsers without permanently closing adapters', async () => {
  const dir=temp();let releases=0,closes=0;const adapters=createAdapters({rootDir:dir,browserPool:{releaseIdle:async()=>releases++,close:async()=>closes++},resolveSource:async()=>({title:info.title,sourceInfo:{rawTitle:info.title}})});
  await adapters.releaseBrowsers();assert.equal(releases,1);assert.equal(closes,0);
  await adapters.metadata(taskAt(dir),context(()=>{}));await adapters.close();assert.equal(closes,1);fs.rmSync(dir,{recursive:true,force:true});
});


test('failed idle close keeps acquire blocked until all other owned closes settle', async () => {
  let finishAi;const closing=new Promise(resolve=>finishAi=resolve);const session=profile=>({close:async()=>{if(String(profile).endsWith('gemini'))throw Error('close failed');await closing;},pages:()=>[],on(){}});const pool=createBrowserPool({resolveGeminiBrowser:()=>({id:'chrome',executablePath:'chrome.exe',profile:'C:/fake/gemini'}),launchGeminiContext:async({profile})=>session(profile),chromium:{launchPersistentContext:async(profile)=>session(profile)},profiles:{gemini:'C:/fake/gemini',ai:'C:/fake/ai'}});
  const gemini=await pool.acquire('gemini');await gemini.release();const ai=await pool.acquire('ai');await ai.release();
  const releasing=pool.releaseIdle();releasing.catch(()=>{});await new Promise(setImmediate);
  await assert.rejects(pool.acquire('ai'),/releasing|释放/i);finishAi();await assert.rejects(releasing,/close failed/);await pool.close().catch(()=>{});
});
