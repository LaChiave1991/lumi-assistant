const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '..');

function loadAutomation(t, extras = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-regression-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(root, 'qianwen-audioread-auto.js');
  const code = fs.readFileSync(file, 'utf8').split('\nmain().catch')[0];
  const sandbox = vm.createContext({ require: createRequire(file), __dirname: root,
    process: { env: { ...process.env, QW_TARGET_DIR: dir }, argv: ['node', file], platform: process.platform },
    console: { log() {} }, Buffer, URL, AbortController, setTimeout, clearTimeout, ...extras });
  vm.runInContext(code, sandbox, { filename: file });
  return { dir, sandbox, run: code => vm.runInContext(code, sandbox) };
}

function fakePage() {
  const page = new EventEmitter();
  page.url = () => 'https://www.qianwen.com/discover/audioread';
  page.isClosed = () => !!page.closed;
  page.evaluate = async () => {};
  page.evaluateOnNewDocument = async () => {};
  page.close = async () => { page.closed = true; page.emit('close'); };
  return page;
}

function recordDom(rows) {
  const rect=(y)=>({x:286,y,width:862,height:88,top:y,bottom:y+88});
  const nodes=rows.map((row,i)=>({innerText:row.text,children:[],getBoundingClientRect:()=>rect(400+i*100),
    querySelector:selector=>selector.includes('titleContent')?{innerText:row.text.split('\n')[0]}:row.icon?{}:null,
    querySelectorAll:()=>[]}));
  return {querySelectorAll:selector=>selector.startsWith('tr')?nodes:[]};
}
test('DOM detail fallback rejects the previous task even when its row has action icons',async t=>{
  const a=loadAutomation(t,{document:recordDom([{text:'task_c8002bb706dd4e5c\n芒格心理学\n75:08',icon:true}]),window:{innerWidth:1400,innerHeight:1000}});
  let clicks=0;a.sandbox.page={evaluate:async(fn,arg)=>fn(arg),mouse:{click:async()=>{clicks++;}},waitForTimeout:async()=>{}};
  a.run('CONFIG.taskMode=true;');await assert.rejects(a.run("clickRecordEnterDetail(page,'task_281930d5e39440a5')"),/identity|no-row|来源|记录/i);assert.equal(clicks,0);
});
test('an exact requested row wins over an unrelated row with higher structural bonuses',async t=>{
  const a=loadAutomation(t,{document:recordDom([{text:'task_c8002bb706dd4e5c\nOLD',icon:true},{text:'task_281930d5e39440a5\nCURRENT',icon:false}]),window:{innerWidth:1400,innerHeight:1000}});
  a.sandbox.page={evaluate:async(fn,arg)=>fn(arg),mouse:{click:async()=>{}},waitForTimeout:async()=>{}};a.run('CONFIG.taskMode=true;');
  const hit=await a.run("clickRecordEnterDetail(page,'task_281930d5e39440a5')");assert.match(hit.rowText,/task_281930d5e39440a5/);
});
test('verified record title is clicked before generic detail or summary icons',async t=>{
 const doc=recordDom([{text:'task_281930d5e39440a5\nCURRENT',icon:true}]);const row=doc.querySelectorAll('tr')[0];
 const previous=row.querySelector;row.querySelector=selector=>selector.includes('titleContent')?{innerText:'task_281930d5e39440a5',getBoundingClientRect:()=>({x:350,y:425,width:160,height:30})}:previous(selector);
 const a=loadAutomation(t,{document:doc,window:{innerWidth:1400,innerHeight:1000}});const clicks=[];
 a.sandbox.page={evaluate:async(fn,arg)=>fn(arg),mouse:{click:async(x,y)=>clicks.push([x,y])},waitForTimeout:async()=>{}};a.run('CONFIG.taskMode=true;');
 const hit=await a.run("clickRecordEnterDetail(page,'task_281930d5e39440a5')");assert.equal(hit.method,'verified-row-title');assert.deepEqual(clicks,[[430,440]]);
});
test('task record matching never accepts a common ID prefix or fallback-latest row',async t=>{
  const doc=recordDom([{text:'task_281930d5e3944999\nOTHER',icon:true}]);
  const a=loadAutomation(t,{document:doc,innerHeight:1000,window:{innerWidth:1400,innerHeight:1000}});
  a.sandbox.page={evaluate:async(fn,arg)=>fn(arg)};a.run('CONFIG.taskMode=true;');
  assert.equal(await a.run("findRecord(page,'task_281930d5e39440a5',{allowFallback:true})"),null);
});
test('task cache never treats a long old Markdown without source proof as completed',t=>{
  const a=loadAutomation(t);fs.writeFileSync(path.join(a.dir,'task_281930d5e39440a5.mp3'),'new media');
  fs.writeFileSync(path.join(a.dir,'task_281930d5e39440a5_原文.md'),'芒格旧内容'.repeat(2000));a.run('CONFIG.taskMode=true;CONFIG.deepSeekEnabled=false;');
  const scan=a.run('scanAudioFiles()');assert.equal(scan.candidates.length,1);assert.notEqual(scan.candidates[0].resumeAiOnly,true);
});
test('task upload follows visible chooser path without direct DOM.setFileInputFiles',async t=>{
  const a=loadAutomation(t);const media=path.join(a.dir,'task_281930d5e39440a5.mp3');fs.writeFileSync(media,'small media');const calls=[];
  const client={send:async(method,params)=>{calls.push({method,params});return{};},detach:async()=>{}};
  a.sandbox.context={newCDPSession:async()=>client};a.sandbox.item={stem:'task_281930d5e39440a5',filePath:media};
  a.sandbox.page={on(){},off(){},waitForTimeout:async()=>{},getByRole:()=>({count:async()=>1,click:async()=>calls.push({method:'chooser-click'})}),waitForEvent:async()=>({setFiles:async file=>calls.push({method:'chooser-files',file}),element:()=>({evaluate:async()=>[{name:path.basename(media),size:11}]})})};
  a.run('CONFIG.taskMode=true;ensurePageReady=async()=>{};findExportableRecord=async()=>null;findRecord=async()=>null;clickConfirm=async()=>{};waitForExportableRecord=async()=>({});');
  await a.run('ensureRecordForFile(page,context,item)');assert.ok(calls.some(c=>c.method==='chooser-files'&&c.file===media));assert.ok(!calls.some(c=>c.method==='DOM.setFileInputFiles'));
});
test('a detail page belonging to another task is rejected before text is harvested',async t=>{
  const a=loadAutomation(t);let harvested=false;
  a.sandbox.page={evaluate:async()=>({title:'task_c8002bb706dd4e5c',url:'https://www.qianwen.com/efficiency/doc/transcripts/old'})};
  a.run('CONFIG.taskMode=true;');
  await assert.rejects(a.run("assertRecordDetailIdentity(page,'task_281930d5e39440a5')"),/identity|来源|记录/i);
});

test('V2 task isolation retains stable export handoff wait', async t => {
  const a=loadAutomation(t);const waits=[];
  a.sandbox.page={waitForTimeout:async ms=>waits.push(ms)};a.sandbox.item={stem:'example',filePath:'example.mp3'};
  a.sandbox.context={newCDPSession:async()=>({send:async()=>{}})};
  a.run('CONFIG.taskMode=false; CONFIG.exportWaitMs=5000; ensurePageReady=async()=>{}; findExportableRecord=async()=>({});');
  await a.run('ensureRecordForFileAttempt(page,context,item)');assert.equal(waits.reduce((a,b)=>a+b,0),5000);waits.length=0;
  a.run('CONFIG.taskMode=true;');
  await a.run('ensureRecordForFileAttempt(page,context,item)');assert.equal(waits.reduce((a,b)=>a+b,0),5000);
});

test('V2 retains full HTML stability wait while acceleration is deferred',async t=>{
 let clock=Date.now();const start=clock;class FakeDate extends Date{static now(){return clock;}}
 const a=loadAutomation(t,{Date:FakeDate});const html='<!DOCTYPE html><html><body>'+ 'COMPLETE '.repeat(100)+'</body></html>';
 a.sandbox.page={waitForTimeout:async ms=>{clock+=ms;},evaluate:async()=>({bodyText:html,textBlocks:[html],generating:false})};
 a.run('CONFIG.taskMode=true;CONFIG.deepSeekTimeoutMs=60000;');
 assert.ok((await a.run('waitForDeepSeekHtml(page)')).endsWith('</html>'));assert.ok(clock-start>=20000);
});

test('AI completion writes only into its isolated staging directory',t=>{
 const a=loadAutomation(t);const stage=path.join(a.dir,'ai-stage');fs.mkdirSync(stage);
 a.sandbox.process.env.QW_AI_OUTPUT_DIR=stage;a.sandbox.original=path.join(a.dir,'作者_原文.md');
 a.sandbox.html='<!DOCTYPE html><html><body>complete</body></html>';
 assert.equal(path.dirname(a.run('saveDeepSeekHtml(original,html)')),stage);
});

test('V2 pool uses its selected CDP port rather than an unrelated legacy browser',async t=>{
 const requests=[];const a=loadAutomation(t,{AbortSignal,fetch:async url=>{requests.push(url);return String(url).endsWith('/json/list')?{ok:true,json:async()=>[{type:'page',url:'https://www.qianwen.com/discover/audioread'}]}:{ok:true,json:async()=>({webSocketDebuggerUrl:'ws://pool'})};}});
 a.sandbox.process.env.QW_CHROME_DEBUG_PORT='9442';a.run('CONFIG.taskMode=true;CONFIG.qianwenDebugPort=9442;getChromeProfileProcessCommandLines=()=>[];');
 assert.equal(await a.run('findReusableQianwenCdpUrl()'),'http://127.0.0.1:9442');assert.equal(requests[0],'http://127.0.0.1:9442/json/version');
});

test('download guard never deletes an already completed native download', async t => {
  const a = loadAutomation(t, { setTimeout: (fn, ms) => ms === 15000 ? 0 : setTimeout(fn, ms) });
  const page = fakePage();
  const context = new EventEmitter();
  context.pages = () => [page];
  context.newCDPSession = async () => ({ send: async () => {}, detach: async () => {} });
  a.sandbox.context = context;
  const guard = a.run('attachDownloadGuard(context)');
  t.after(() => guard.stop());
  await new Promise(resolve => setImmediate(resolve));
  const file = path.join(a.dir, 'example_原文.md');
  fs.writeFileSync(file, 'complete transcript');
  page.emit('download', { suggestedFilename: () => 'example_原文.md',
    saveAs: async () => { throw new Error('ENOENT native CDP file'); }, path: async () => null });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(file), true, 'guard deleted the completed file');
  assert.equal(fs.readFileSync(file, 'utf8'), 'complete transcript');
});

test('download guard never schedules closure of the main working page', async t => {
  const timers = [];
  const a = loadAutomation(t, { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } });
  const page = fakePage();
  const context = new EventEmitter();
  context.pages = () => [page];
  context.newCDPSession = async () => ({ send: async () => {}, detach: async () => {} });
  a.sandbox.context = context;
  const guard = a.run('attachDownloadGuard(context)');
  t.after(() => guard.stop());
  await new Promise(resolve => setImmediate(resolve));
  const file = path.join(a.dir, 'example_原文.md');
  page.emit('download', { suggestedFilename: () => path.basename(file),
    saveAs: async () => fs.writeFileSync(file, 'transcript') });
  await new Promise(resolve => setImmediate(resolve));
  for (const timer of timers.filter(x => x.ms === 2000)) timer.fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.some(x => x.ms === 15000), false, 'main page has a delayed close timer');
  assert.equal(page.closed, undefined);
});

test('popup download resolves without waiting for the main-page event', async t => {
  const a = loadAutomation(t);
  const filename = 'example_原文.md';
  a.sandbox.filename = filename;
  a.sandbox.guard = { downloads: [{ suggestedFilename: () => filename,
    saveAs: async file => fs.writeFileSync(file, 'popup transcript') }] };
  const started = Date.now();
  const result = await Promise.race([
    a.run('resolveDownloadedPath(new Promise(() => {}), new Map(), filename, guard)'),
    new Promise(resolve => setTimeout(() => resolve('TIMEOUT'), 1500))
  ]);
  assert.notEqual(result, 'TIMEOUT', 'popup event ignored while waiting for main page');
  assert.equal(fs.readFileSync(result, 'utf8'), 'popup transcript');
  assert.ok(Date.now() - started < 1500);
});

test('download recovery does not adopt an unrelated markdown file', t => {
  const a = loadAutomation(t);
  fs.writeFileSync(path.join(a.dir, 'other_原文.md'), 'unrelated transcript');
  a.sandbox.before = new Map();
  assert.equal(a.run("findRecentDownloadedFile(before, '.md', 'example_原文.md')"), null);
});

test('cancelled late saver cannot overwrite a fallback transcript', async t => {
  const a = loadAutomation(t);
  let finishSave;
  const controller = new AbortController();
  a.sandbox.signal = controller.signal;
  a.sandbox.download = { suggestedFilename: () => 'example_原文.md',
    saveAs: file => new Promise(resolve => { finishSave = () => { fs.writeFileSync(file, 'late download'); resolve(); }; }) };
  const saving = a.run("saveDownloadAs(download, 'example_原文.md', new Map(), { signal })");
  controller.abort();
  const file = path.join(a.dir, 'example_原文.md');
  fs.writeFileSync(file, 'fallback transcript');
  finishSave();
  await saving;
  assert.equal(fs.readFileSync(file, 'utf8'), 'fallback transcript');
});

test('default-directory recovery rejects the wrong export section', t => {
  const a = loadAutomation(t);
  const nativeDir = path.join(a.dir, 'native');
  fs.mkdirSync(nativeDir);
  fs.writeFileSync(path.join(nativeDir, 'BV1aThi6AEAC_导读.md'), 'guide, not original');
  a.sandbox.nativeDir = nativeDir;
  a.run('getChromeDefaultDownloadDir = () => nativeDir;');
  assert.equal(a.run("scanDefaultDownloadDirs(new Map(), '.md', 'BV1aThi6AEAC_原文.md')"), null);
});

test('a captured export download may be renamed to the local title', async t => {
  const a = loadAutomation(t);
  a.sandbox.guard = { downloads: [{ suggestedFilename: () => 'remote_title_原文.md',
    saveAs: async file => fs.writeFileSync(file, 'renamed transcript') }] };
  const result = await Promise.race([
    a.run("resolveDownloadedPath(new Promise(() => {}), new Map(), 'local_title_原文.md', guard)"),
    new Promise(resolve => setTimeout(() => resolve('TIMEOUT'), 1500))
  ]);
  assert.notEqual(result, 'TIMEOUT');
  assert.equal(path.basename(result), 'local_title_原文.md');
  assert.equal(fs.readFileSync(result, 'utf8'), 'renamed transcript');
});

test('native CDP suggested-name file recovers after saveAs ENOENT', async t => {
  const a = loadAutomation(t);
  const nativeFile = path.join(a.dir, 'remote_title_原文.md');
  fs.writeFileSync(nativeFile, 'native renamed transcript');
  a.sandbox.download = { suggestedFilename: () => path.basename(nativeFile),
    saveAs: async () => { throw new Error('ENOENT missing Playwright artifact'); }, path: async () => null };
  const result = await a.run("saveDownloadAs(download, 'local_title_原文.md', new Map())");
  assert.equal(result, path.join(a.dir, 'local_title_原文.md'));
  assert.equal(fs.readFileSync(result, 'utf8'), 'native renamed transcript');
});

test('captured events from a different part of the same BV are rejected', t => {
  const a = loadAutomation(t);
  assert.equal(a.run("downloadMatchesExport('BV1aThi6AEAC_p2_原文.md', 'BV1aThi6AEAC_p1_原文.md')"), false);
});

test('guard releases completed download popup but never the pre-existing main page', async t => {
  const a = loadAutomation(t);
  const main = fakePage();
  const popup = fakePage();
  popup.url = () => 'about:blank';
  popup.opener = async () => main;
  const context = new EventEmitter();
  context.pages = () => [main];
  a.sandbox.context = context;
  const guard = a.run('attachDownloadGuard(context)');
  t.after(() => guard.stop());
  context.emit('page', popup);
  popup.emit('download', { suggestedFilename: () => 'example_原文.md' });
  assert.equal(typeof guard.finishExport, 'function', 'popup cleanup is missing');
  await guard.finishExport('example_原文.md');
  assert.equal(popup.closed, true);
  assert.equal(main.closed, undefined);
});

test('stop releases a new popup even when no download event arrived', async t => {
  const a = loadAutomation(t);
  const main = fakePage();
  const popup = fakePage();
  const popupWindow = {};
  popup.evaluate = async (fn, arg) => vm.runInNewContext(`(${fn.toString()})(arg)`, { window: popupWindow, arg });
  const context = new EventEmitter();
  context.pages = () => [main];
  a.sandbox.context = context;
  const guard = a.run('attachDownloadGuard(context)');
  context.emit('page', popup);
  await guard.stop();
  assert.equal(popupWindow.__qwAllowClose, true);
  assert.equal(main.closed, undefined);
});

test('DOM fallback still runs the requested AI summary', async t => {
  const a = loadAutomation(t);
  let summaryCalls = 0;
  let resets=0;
  const page = { isClosed: () => false, goto: async () => { resets++; } };
  a.sandbox.page = page;
  a.sandbox.session = { context: {} };
  a.sandbox.item = { filePath: 'example.mp3', stem: 'example' };
  a.sandbox.summary = async () => { summaryCalls++; return 'example.html'; };
  a.run(`ensureRecordForFile = async () => {}; exportRecord = async () => { throw new Error('export unavailable'); };
    ensureAudioReadPage = async () => {}; exportOriginalViaDomFallback = async () => 'example_原文.md';
    runDeepSeekGeneration = summary;`);
  await a.run('processFileWithExportRetries(page, session, item)');
  assert.equal(summaryCalls, 1, 'requested AI stage silently skipped');
  assert.equal(resets,1,'failed export modal must be reset');
});

test('requested AI failure is reported without retranscribing the saved original', async t => {
  const a = loadAutomation(t);
  const original = path.join(a.dir, 'example_原文.md');
  fs.writeFileSync(original, 'saved complete transcript');
  let fallbackCalls = 0;
  a.sandbox.original = original;
  a.sandbox.page = { isClosed: () => false };
  a.sandbox.session = { context: {} };
  a.sandbox.item = { filePath: 'example.mp3', stem: 'example' };
  a.sandbox.fallback = async () => { fallbackCalls++; return original; };
  a.run(`CONFIG.deepSeekEnabled = true; sleep = async () => {};
    ensureRecordForFile = async () => {}; exportSingleSection = async () => original;
    addDerivedMarkdownFromDocx = () => {}; findOriginalMarkdownForItem = () => original;
    runDeepSeekGeneration = async () => null; exportOriginalViaDomFallback = fallback;`);
  await assert.rejects(a.run('processFileWithExportRetries(page, session, item)'), /AI/);
  assert.equal(fallbackCalls, 0);
  assert.equal(fs.readFileSync(original, 'utf8'), 'saved complete transcript');
});

test('completed transcript with missing requested AI output resumes only AI', t => {
  const a = loadAutomation(t);
  fs.writeFileSync(path.join(a.dir, 'example.mp3'), 'media');
  fs.writeFileSync(path.join(a.dir, 'example_原文.md'), 'complete transcript '.repeat(400));
  a.run('CONFIG.deepSeekEnabled = true;');
  const result = a.run('scanAudioFiles()');
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].resumeAiOnly, true);
});

test('DeepSeek merged-mode page is ready when its composer is visible', async t => {
  const a = loadAutomation(t);
  const page = { url: () => 'https://chat.deepseek.com/', waitForLoadState: async () => {},
    locator: () => ({ first: () => ({ isVisible: async () => true }) }), waitForTimeout: async () => {} };
  let configured = false;
  a.sandbox.page = page;
  a.sandbox.configure = async () => { configured = true; };
  a.run('visibleTextExists = async () => false; ensureDeepSeekThinkingMode = configure; saveDebugSnapshot = async () => {};');
  assert.equal(await a.run('prepareDeepSeekPage(page)'), page);
  assert.equal(configured, true);
});

test('reused DeepSeek conversation navigates to a fresh composer before summarizing', async t => {
  const a = loadAutomation(t);
  const navigations = [];
  a.sandbox.page = { url: () => 'https://chat.deepseek.com/a/chat/s/previous',
    goto: async url => navigations.push(url), waitForLoadState: async () => {},
    locator: () => ({ first: () => ({ isVisible: async () => true }) }) };
  a.run('visibleTextExists = async () => false; ensureDeepSeekThinkingMode = async () => {}; saveDebugSnapshot = async () => {};');
  await a.run('prepareDeepSeekPage(page)');
  assert.deepEqual(navigations, ['https://chat.deepseek.com/']);
});

test('quick mode disables the selected DeepSeek div toggle', async t => {
  const a = loadAutomation(t);
  const toggle = { innerText: '深度思考', className: 'ds-toggle-button ds-toggle-button--selected',
    getAttribute: () => null, getBoundingClientRect: () => ({ width: 92, height: 34, top: 480, left: 390 }) };
  a.sandbox.document = { querySelectorAll: selector => selector.includes('.ds-toggle-button') ? [toggle] : [] };
  a.sandbox.getComputedStyle = () => ({ visibility: 'visible', display: 'block' });
  let clicks = 0;
  a.sandbox.page = { evaluate: async fn => fn(), mouse: { click: async () => { clicks++; } }, waitForTimeout: async () => {} };
  a.run("CONFIG.deepSeekThinkingMode = 'quick';");
  await a.run('ensureDeepSeekThinkingMode(page)');
  assert.equal(clicks, 1);
});

test('short completed transcript and guide resume missing AI only', t => {
  const a = loadAutomation(t);
  fs.writeFileSync(path.join(a.dir, 'example.mp3'), 'media');
  fs.writeFileSync(path.join(a.dir, 'example_原文.md'), '短片完整原文。'.repeat(60));
  fs.writeFileSync(path.join(a.dir, 'example_导读.md'), '导读');
  a.run('CONFIG.deepSeekEnabled = true;');
  assert.equal(a.run('scanAudioFiles()').candidates[0]?.resumeAiOnly, true);
});

test('old complete article cannot replace the newest incomplete response', async t => {
  let clock = Date.now();
  class FakeDate extends Date { static now() { return clock; } }
  const a = loadAutomation(t, { Date: FakeDate });
  const old = '<!DOCTYPE html><html><body>' + 'OLD ARTICLE '.repeat(100) + '</body></html>';
  a.sandbox.page = { waitForTimeout: async ms => { clock += ms; },
    evaluate: async () => ({ bodyText: '', generating: false,
      textBlocks: [old, '<!DOCTYPE html><html><body>NEW INCOMPLETE'] }) };
  a.run('CONFIG.deepSeekTimeoutMs = 200000; saveDebugSnapshot = async () => {};');
  await assert.rejects(a.run('waitForDeepSeekHtml(page)'), /complete|timeout/);
});

test('AI output limit continues and joins response chunks without fabricated closing tags', async t => {
  let clock = Date.now();
  class FakeDate extends Date { static now() { return clock; } }
  const a = loadAutomation(t, { Date: FakeDate });
  let clicks = 0;
  const partial = '<!DOCTYPE html><html><body><p>' + 'FIRST '.repeat(100);
  a.sandbox.page = { waitForTimeout: async ms => { clock += ms; },
    getByText: () => ({ last: () => ({ isVisible: async () => clicks === 0,
      click: async () => { clicks++; } }) }),
    evaluate: async () => ({ bodyText: '', generating: false, canContinue: clicks === 0,
      textBlocks: clicks === 0 ? [partial] : [partial, 'FINAL END</p></body></html>'] }) };
  a.run('CONFIG.deepSeekTimeoutMs = 200000; saveDebugSnapshot = async () => {};');
  const html = await a.run('waitForDeepSeekHtml(page)');
  assert.equal(clicks, 1);
  assert.ok(html.includes('FIRST') && html.includes('FINAL END'));
});

for (const scenario of ['doctype-only', 'new-answer-outside-old-pre']) {
  test(`latest document boundary rejects historical HTML: ${scenario}`, async t => {
    let clock = Date.now();
    class FakeDate extends Date { static now() { return clock; } }
    const a = loadAutomation(t, { Date: FakeDate });
    const old = '<!DOCTYPE html><html><body>' + 'OLD ARTICLE '.repeat(100) + '</body></html>';
    a.sandbox.page = { waitForTimeout: async ms => { clock += ms; },
      evaluate: async () => ({ generating: false,
        bodyText: scenario === 'doctype-only' ? '' : old + '\n<html><body>NEW INCOMPLETE',
        textBlocks: scenario === 'doctype-only' ? [old, '<!DOCTYPE html>'] : [old] }) };
    a.run('CONFIG.deepSeekTimeoutMs = 200000; saveDebugSnapshot = async () => {};');
    await assert.rejects(a.run('waitForDeepSeekHtml(page)'), /complete|timeout/);
  });
}

test('AI wait never treats a synthetically closed streaming fragment as complete', async t => {
  let clock = Date.now();
  class FakeDate extends Date { static now() { return clock; } }
  const a = loadAutomation(t, { Date: FakeDate });
  let samples = 0;
  const partial = '<!DOCTYPE html><html><body><h1>Article</h1><p>' + 'streaming '.repeat(80);
  a.sandbox.page = {
    waitForTimeout: async ms => { clock += ms; samples++; },
    evaluate: async () => ({ bodyText: '', generating: false,
      textBlocks: [samples < 10 ? partial : partial + ' FINAL END</p></body></html>'] })
  };
  a.run('CONFIG.deepSeekTimeoutMs = 200000; saveDebugSnapshot = async () => {};');
  const html = await a.run('waitForDeepSeekHtml(page)');
  assert.ok(html.includes('FINAL END'), 'partial streaming document was saved as success');
});

test('starting transcription never kills another running automation task', t => {
  const a = loadAutomation(t);
  const commands = [];
  a.sandbox.capture = script => { commands.push(script); return { stdout: '' }; };
  a.run('runPowerShell = capture; cleanupLegacyProcesses();');
  assert.equal(commands.some(script => /Stop-Process|taskkill/i.test(script)), false);
});

test('starting AI never kills an existing DeepSeek browser', t => {
  const a = loadAutomation(t);
  const commands = [];
  a.sandbox.capture = script => { commands.push(script); return { stdout: '' }; };
  a.run('runPowerShell = capture; cleanupDeepSeekChromeProcesses({ includeDebugPort: true });');
  assert.equal(commands.some(script => /Stop-Process|taskkill/i.test(script)), false);
});

test('audio-only fallback never downloads the video stream', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-audio-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const requested = [];
  const helper = path.join(root, 'download.cjs');
  const realRequire = createRequire(helper);
  const sandbox = vm.createContext({ require: name => name === './lib/bilibili-downloader.cjs' ? {
    extractBVID: () => 'BV1aThi6AEAC', getVideoInfo: async () => ({ cid: 1 }),
    getVideoPlayurl: async () => ({ dash: { audio: [{ baseUrl: 'https://media/audio' }], video: [{ baseUrl: 'https://media/video' }] } }),
    downloadFile: async url => requested.push(url)
  } : realRequire(name), module: { exports: {} }, console: { log() {} }, process });
  vm.runInContext(fs.readFileSync(helper, 'utf8'), sandbox);
  await sandbox.module.exports.main(['https://www.bilibili.com/video/BV1aThi6AEAC/', dir, '--audio-only']);
  assert.deepEqual(requested, ['https://media/audio']);
});


test('offscreen verified record title scrolls into view before computing click coordinates',async t=>{
 const doc=recordDom([{text:'task_281930d5e39440a5\nCURRENT',icon:true}]);const row=doc.querySelectorAll('tr')[0];let y=816,scrolled=false;
 const title={innerText:'task_281930d5e39440a5',scrollIntoView:()=>{scrolled=true;y=360;},getBoundingClientRect:()=>({x:350,y,width:160,height:30})};
 row.querySelector=selector=>selector.includes('titleContent')?title:{};
 const a=loadAutomation(t,{document:doc,window:{innerWidth:1280,innerHeight:720}});const clicks=[];
 a.sandbox.page={evaluate:async(fn,arg)=>fn(arg),mouse:{click:async(x,y)=>clicks.push([x,y])},waitForTimeout:async()=>{}};a.run('CONFIG.taskMode=true;');
 await a.run("clickRecordEnterDetail(page,'task_281930d5e39440a5')");assert.equal(scrolled,true);assert.deepEqual(clicks,[[430,375]]);
});
