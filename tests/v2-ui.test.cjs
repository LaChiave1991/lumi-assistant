const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

test('V3.3 settings roundtrip and real save button show success only after saving',async()=>{
 const ui=loadUi();ui.run("fillConfig({geminiBrowser:'edge-dev',aiProvider:'gemini'})");assert.equal(ui.node('#geminiBrowser').value,'edge-dev');assert.equal(ui.run('collectConfig()').geminiBrowser,'edge-dev');
 ui.node('#settingsToast').hidden=true;let resolve;ui.bridge.saveConfig=value=>new Promise(r=>resolve=()=>r(value));
 const pending=ui.node('#saveSettings').listeners.click();assert.equal(ui.node('#settingsToast').hidden,true);resolve();await pending;assert.equal(ui.node('#settingsToast').hidden,false);assert.equal(ui.node('#settingsToast').textContent,'设置保存成功');
 ui.node('#settingsToast').hidden=true;ui.bridge.saveConfig=async()=>{throw Error('save failed');};await ui.node('#saveSettings').listeners.click();assert.equal(ui.node('#settingsToast').hidden,true);
});
test('Gemini login saves the current browser choice before asking native host to open',async()=>{
 const ui=loadUi();ui.run("fillConfig({geminiBrowser:'edge-dev',aiProvider:'gemini'})");const sequence=[];
 ui.bridge.saveConfig=async value=>{sequence.push('save:'+value.geminiBrowser);return value;};ui.bridge.openGeminiLogin=async()=>sequence.push('open');
 await ui.node('#openGeminiLogin').listeners.click();assert.deepEqual(sequence,['save:edge-dev','open']);
});

function loadUi() {
  const nodes = new Map();
  const documentListeners = new Map();
  const calls = [];
  const events = {};
  const buttons = [];
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: '', checked: false, disabled: false, hidden: false, dataset: {}, style: {}, textContent: '', innerHTML: '',
      classList: { toggle() {} }, listeners: {}, children: [],
      addEventListener(name, callback) { this.listeners[name] = callback; },
      closest() { return null; },
      matches(value) { return value.split(/,\s*/).includes(selector); },
      prepend(child) { this.children.unshift(child); }, append() {}, remove() {},
    });
    return nodes.get(selector);
  }
  ['#downloadOnly', '#downloadAndTranscribe', '#downloadTranscribeAi', '#chooseFiles', '#chooseMdFiles', '#saveSettings', '#chooseOutput', '#openOutput', '#stopTask'].forEach(id => buttons.push(node(id)));
  const bridge = {
    getTasks: async () => ({ tasks: [], active: [], current: null, history: [] }),
    stopTask: async payload => { calls.push(['stop', payload]); },
    openPath: async value => { calls.push(['open', value]); },
    download: async payload => { calls.push(['download', payload]); return { taskIds: ['new-1', 'new-2'] }; },
    retryAi: async payload => { calls.push(['retryAi', payload]); return { taskIds: ['retry'] }; },
    retryExport: async payload => { calls.push(['retryExport', payload]); return { taskIds: ['retry'] }; },
    onTaskState: callback => { events.state = callback; },
    onTasks: callback => { events.tasks = callback; },
    onProgress: callback => { events.progress = callback; },
    onLog() {},
  };
  const sandbox = {
    console, Map, Date, Blob, URL, setTimeout:()=>1, clearTimeout:()=>{},
    window: { qianwen: bridge, addEventListener() {} },
    document: {
      querySelector: node,
      querySelectorAll: selector => selector === 'button' ? buttons : [],
      addEventListener: (name, callback) => documentListeners.set(name, callback),
      createElement: () => node('#mock-log'), createTextNode: text => ({ textContent: text }), body: { dataset: {}, appendChild() {} },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'lib/settings-toast.cjs'),'utf8'),sandbox);
  node('#feishuProgressIntervalSeconds').value = '5';
  const progressPolicyPath = path.join(root, 'lib/feishu-progress-policy.cjs');
  if (fs.existsSync(progressPolicyPath)) vm.runInContext(fs.readFileSync(progressPolicyPath, 'utf8'), sandbox);
  const policyPath = path.join(root, 'lib/task-view-policy.cjs');
  if (fs.existsSync(policyPath) && fs.readFileSync(policyPath, 'utf8').includes('LumiTaskView')) vm.runInContext(fs.readFileSync(policyPath, 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'lib/interaction-policy.cjs'),'utf8'),sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'lib/video-policy.cjs'),'utf8'),sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8'), sandbox);
  return { run: expression => vm.runInContext(expression, sandbox), node, calls, bridge, events,
    click: (className, dataset) => documentListeners.get('click')({ target: { closest: selector => selector === className ? { dataset } : null } }),
  };
}
const running = { id: 'a', title: '作者原题', status: 'running', stage: 'transcribe', progress: 50, outputs: ['D:\\out\\作者原题.mp3'] };

test('Feishu interval settings default to five seconds and preserve a saved non-multiple value', () => {
  const ui = loadUi();ui.run('fillConfig({})');
  assert.equal(Number(ui.node('#feishuProgressIntervalSeconds').value),5);
  ui.run('fillConfig({feishuProgressIntervalSeconds:8,customFlag:"keep"})');
  assert.equal(Number(ui.node('#feishuProgressIntervalSeconds').value),8);
  const result=ui.run('collectConfig()');assert.equal(result.feishuProgressIntervalSeconds,8);assert.equal(result.customFlag,'keep');
});
test('Feishu interval validation rejects bad edits instead of saving or clamping them silently', () => {
  const ui=loadUi();ui.run('fillConfig({})');
  for(const invalid of ['','4','5.5','NaN','2147484']) {ui.node('#feishuProgressIntervalSeconds').value=invalid;assert.throws(()=>ui.run('collectConfig()'),/整数|至少|范围/);}
});
test('Feishu status shows actual effective interval without overwriting unsaved input', () => {
  const ui=loadUi();ui.run('fillConfig({feishuProgressIntervalSeconds:8})');ui.node('#feishuProgressIntervalSeconds').value='30';
  ui.run('renderFeishuState({connection:"listening",intervalSeconds:8})');
  assert.match(ui.node('#feishuIntervalStatus').textContent,/8 秒/);assert.equal(ui.node('#feishuProgressIntervalSeconds').value,'30');
});
test('an invalid unsaved interval never prevents stopping Feishu reception', async () => {
  const ui=loadUi();ui.run('fillConfig({feishuEnabled:true,feishuProgressIntervalSeconds:8})');
  ui.node('#feishuProgressIntervalSeconds').value='4';
  ui.bridge.stopFeishu=async()=>{ui.calls.push(['stopFeishu']);return{connection:'stopped',intervalSeconds:8};};
  ui.bridge.saveConfig=async value=>{ui.calls.push(['save',value]);return value;};
  await ui.node('#stopFeishu').listeners.click();
  assert.equal(ui.calls.some(call=>call[0]==='stopFeishu'),true);
  const saved=ui.calls.find(call=>call[0]==='save')[1];assert.equal(saved.feishuEnabled,false);assert.equal(saved.feishuProgressIntervalSeconds,8);
});

test('multiple active tasks and queued entries all render once', () => {
  const ui = loadUi();
  ui.run(`renderTasks(${JSON.stringify({ tasks: [running, { id: 'b', status: 'queued', stage: 'download' }], active: [running, { id: 'b', status: 'queued', stage: 'download' }], current: running, history: [] })})`);
  assert.equal((ui.node('#taskList').innerHTML.match(/history-card/g) || []).length, 2);
  assert.match(ui.node('#taskStatusText').textContent, /运行.*1.*等待.*1/);
  assert.match(ui.node('#taskList').innerHTML, /等待下载/);
});

test('running tasks permit another multiline submission and keep configuration/output controls enabled', async () => {
  const ui = loadUi();
  ui.bridge.getTasks = async () => ({ current: running, history: [] });
  ui.run(`renderTasks(${JSON.stringify({ current: running, history: [] })})`);
  for (const id of ['#downloadOnly', '#chooseFiles', '#chooseMdFiles', '#saveSettings', '#chooseOutput', '#openOutput']) assert.equal(ui.node(id).disabled, false, id);
  ui.node('#linkInput').value = 'https://example.org/one\nhttps://example.org/two';
  await ui.node('#downloadOnly').listeners.click();
  assert.equal(ui.calls[0][0], 'download');
  assert.equal(ui.calls[0][1].input, 'https://example.org/one\nhttps://example.org/two');
  assert.match(ui.node('#submissionStatus').textContent, /2/);
});

test('author title is exact escaped text and missing title never falls back to AI or filename', () => {
  const ui = loadUi();
  const original = '  原题 <访谈> & "作者"\n第二行  ';
  const rendered = ui.run(`renderTaskCard(${JSON.stringify({ id: 'x', title: original, status: 'running', aiTitle: 'AI改写', source: 'BV123' })})`);
  assert.match(rendered, /<strong[^>]*>  原题 &lt;访谈&gt; &amp; &quot;作者&quot;\n第二行  <\/strong>/);
  const missing = ui.run(`renderTaskCard({id:'y',status:'queued',title:'',type:'AI改写',source:'BV123',filename:'假标题.mp3'})`);
  assert.match(missing, /获取原标题/);
  assert.doesNotMatch(missing, /<strong[^>]*>AI改写/);
});

test('each queued or running card has an individually addressed stop action', async () => {
  const ui = loadUi();
  const html = ui.run(`renderTaskCard(${JSON.stringify(running)})`);
  assert.match(html, /class="[^"]*task-stop[^"]*"[^>]*data-task="a"/);
  ui.click('.task-stop', { task: 'a' });
  await Promise.resolve();
  assert.equal(ui.calls[0][0], 'stop');
  assert.equal(ui.calls[0][1].taskId, 'a');
});

test('published files open while running and remain visible after another task fails', async () => {
  const ui = loadUi();
  const complete = { id: 'done', title: '完成标题', status: 'success', outputs: ['D:\\out\\原文.md', 'D:\\out\\导读.html'] };
  const failed = { id: 'broken', title: '失败标题', status: 'failed', error: '超时', outputs: ['D:\\out\\先完成.mp3'] };
  ui.run(`renderTasks(${JSON.stringify({ tasks: [running, complete], active: [running], history: [complete] })})`);
  assert.match(ui.node('#taskList').innerHTML, /data-path="D:\\out\\原文.md"/);
  assert.doesNotMatch(ui.node('#taskList').innerHTML, /output-open[^>]*disabled/);
  ui.click('.output-open', { path: 'D:\\out\\原文.md' });
  await Promise.resolve();
  assert.deepEqual(ui.calls[0], ['open', 'D:\\out\\原文.md']);
  ui.run(`renderTasks(${JSON.stringify({ tasks: [running, complete, failed], active: [running], history: [complete, failed] })})`);
  assert.match(ui.node('#taskList').innerHTML, /原文.md/);
  assert.match(ui.node('#taskList').innerHTML, /导读.html/);
  assert.match(ui.node('#taskList').innerHTML, /先完成.mp3/);
  assert.match(ui.node('#outputCount').textContent, /4/);
});

test('legacy snapshot remains compatible and terminal history does not duplicate current', () => {
  const ui = loadUi();
  const done = { id: 'done', title: '旧任务', status: 'success', outputs: [] };
  const result = ui.run(`normalizeTaskSnapshot(${JSON.stringify({ current: running, history: [running, done] })})`);
  assert.equal(result.tasks.length, 2);
  assert.equal(result.active.length, 1);
  assert.equal(result.history.length, 1);
});

test('config adds bounded concurrency while preserving unrepresented existing fields', () => {
  const ui = loadUi();
  ui.run(`fillConfig({ outputDir:'D:\\out', customFlag:'keep', downloadConcurrency:3, apiAiConcurrency:2, uploadWaitSeconds:7, aiSummaryPrompt:'原用户提示词' })`);
  const result = ui.run('collectConfig()');
  assert.equal(result.customFlag, 'keep');
  assert.equal(result.downloadConcurrency, 3);
  assert.equal(result.apiAiConcurrency, 2);
  assert.equal(result.aiSummaryPrompt, '原用户提示词');
  ui.node('#downloadConcurrency').value = '99';
  ui.node('#apiAiConcurrency').value = '0';
  const bounded = ui.run('collectConfig()');
  assert.equal(bounded.downloadConcurrency, 4);
  assert.equal(bounded.apiAiConcurrency, 1);
});

test('a terminal legacy event cannot clear other active tasks or disable results', () => {
  const ui = loadUi();
  ui.run('bindBridgeEvents()');
  ui.run(`renderTasks(${JSON.stringify({ tasks: [running], active: [running], current: running, history: [] })})`);
  ui.events.state({ taskId: 'other', running: false });
  assert.match(ui.node('#taskStatusText').textContent, /运行/);
  assert.equal(ui.node('#stopTask').hidden, false);
  assert.equal(ui.node('#openOutput').disabled, false);
});


test('failed missing author title is an explicit metadata failure', () => {
  const ui = loadUi();
  const html = ui.run(`renderTaskCard({id:'missing',title:'',status:'failed',stage:'metadata',error:'no title'})`);
  assert.match(html, /原标题获取失败/);
});

test('top stop does not send an unaddressed cancellation when the queue empties', async () => {
  const ui = loadUi();
  await ui.node('#stopTask').listeners.click();
  assert.equal(ui.calls.length, 0);
});

test('retry resumes only the addressed task with current config', async () => {
  const ui = loadUi();
  ui.bridge.retryTask = async payload => { ui.calls.push(['retry', payload]); return { taskIds: ['x'] }; };
  ui.click('.retry-task', { task: 'failed-2' });
  await Promise.resolve();
  assert.equal(ui.calls[0][0], 'retry');
  assert.equal(ui.calls[0][1].taskId, 'failed-2');
  assert.equal(ui.calls[0][1].config.downloadConcurrency, 2);
});

test('submission failure is visible on the creation panel', async () => {
  const ui = loadUi();
  ui.node('#linkInput').value='invalid-link';
  ui.bridge.download = async () => { throw new Error('无有效链接'); };
  await ui.node('#downloadOnly').listeners.click();
  assert.match(ui.node('#submissionStatus').textContent, /无有效链接/);
});

test('pure policy keeps all published outputs and exact author title independent of status', () => {
  const policy = require('../lib/task-view-policy.cjs');
  const title = ' 原题\n<不改写> ';
  const task = { id: 'raw', title, status: 'failed', outputs: ['D:\\one.md', { path: 'D:\\two.html' }, 'D:\\private.log', 'D:\\one.md'] };
  assert.equal(policy.taskTitle(task), title);
  assert.deepEqual(policy.outputPaths(task), ['D:\\one.md', 'D:\\two.html']);
  const snapshot = policy.normalizeTaskSnapshot({ tasks: [task, { id: 'wait', status: 'queued', stage: 'ai' }], active: [{ id: 'wait', status: 'queued', stage: 'ai' }] });
  assert.equal(snapshot.tasks.length, 2);
  assert.equal(snapshot.active.length, 1);
  assert.equal(policy.stageLabel(snapshot.active[0]), '等待AI 总结');
  assert.equal(policy.taskCounts(snapshot).outputs, 2);
});

test('descriptive queue stage labels are not prefixed twice', () => {
  const ui = loadUi();
  const html = ui.run(`renderTaskCard({id:'wait',status:'queued',stage:'等待转写',stageKey:'download'})`);
  assert.match(html, /等待转写/);
  assert.doesNotMatch(html, /等待等待转写/);
});

test('canonical backend API concurrency setting survives fill and collect', () => {
  const ui = loadUi();
  ui.run('fillConfig({aiConcurrency:3})');
  assert.equal(ui.node('#apiAiConcurrency').value, 3);
  ui.node('#apiAiConcurrency').value = '2';
  assert.equal(ui.run('collectConfig()').aiConcurrency, 2);
});

test('legacy current focus remains the running task while all active cards are visible', () => {
  const ui = loadUi();
  const queued = { id: 'earlier', status: 'queued', stage: 'download' };
  ui.run(`renderTasks(${JSON.stringify({ tasks: [queued, running], active: [queued, running], current: running, history: [] })})`);
  assert.equal(ui.node('#stageText').textContent, '转写');
  ui.node('#stopTask').listeners.click();
  assert.equal(ui.calls[0][1].taskId, 'a');
});

function engineDefaultPrompt() {
  const engine = fs.readFileSync(path.join(root, 'qianwen-audioread-auto.js'), 'utf8');
  const start = engine.indexOf('function buildDeepSeekPrompt(');
  const end = engine.indexOf('\nfunction isCompleteHtmlDocument', start);
  const build = new Function('CONFIG', `${engine.slice(start, end)}; return buildDeepSeekPrompt('');`);
  return build({ aiSummaryPrompt: '' }).split('////\n')[1];
}

test('empty configuration uses the complete original ten-thousand-character author/background prompt', () => {
  const ui = loadUi();
  ui.run('fillConfig({})');
  const prompt = ui.node('#aiSummaryPrompt').value;
  assert.match(prompt, /不少于1万个汉字/);
  assert.match(prompt, /作者/);
  assert.match(prompt, /背景/);
  assert.match(prompt, /清晰结构与逻辑/);
  assert.match(prompt, /生动有趣的表达/);
  assert.equal(prompt, engineDefaultPrompt());
  assert.equal(ui.run('collectConfig()').aiSummaryPrompt, prompt);
});

test('reset restores the full original prompt while custom prompt remains exact until reset', () => {
  const ui = loadUi();
  const custom = '  我的自定义提示词\n不改任何内容  ';
  ui.run(`fillConfig({aiSummaryPrompt:${JSON.stringify(custom)}})`);
  assert.equal(ui.node('#aiSummaryPrompt').value, custom);
  assert.equal(ui.run('collectConfig()').aiSummaryPrompt, custom);
  ui.node('#resetAiPrompt').listeners.click();
  assert.equal(ui.node('#aiSummaryPrompt').value, engineDefaultPrompt());
  assert.match(ui.run('collectConfig()').aiSummaryPrompt, /不少于1万个汉字/);
});

test('UI concurrency config directly drives the real queue API-stage limit without Chrome', () => {
  const ui = loadUi();
  const { TaskQueue } = require('../lib/task-queue.cjs');
  ui.run("fillConfig({aiProvider:'api',aiConcurrency:3})");
  const config = ui.run('collectConfig()');
  assert.equal(TaskQueue.prototype._limit.call({}, 'ai', { config }), 3);
  ui.node('#apiAiConcurrency').value = '2';
  assert.equal(TaskQueue.prototype._limit.call({}, 'ai', { config: ui.run('collectConfig()') }), 2);
});
test('successful historical card shows completion even when legacy progress is absent',()=>{const ui=loadUi();const html=ui.run("renderTaskCard({id:'legacy-done',status:'success',title:'原题',outputs:[]})");assert.match(html,/100%/);assert.doesNotMatch(html,/已完成 · 0%/);});

test('V4.9.1 Gemini Thinking Level roundtrip supports all three levels and rejects invalid edit',()=>{const ui=loadUi();ui.run('fillConfig({})');assert.equal(ui.node('#geminiThinkingLevel').value,'high');for(const level of ['low','medium','high']){ui.run('fillConfig({geminiThinkingLevel:"'+level+'"})');assert.equal(ui.node('#geminiThinkingLevel').value,level);assert.equal(ui.run('collectConfig()').geminiThinkingLevel,level);}ui.node('#geminiThinkingLevel').value='invalid';assert.throws(()=>ui.run('collectConfig()'),/Thinking Level/);});

test('V4.9.3 Gemini model and thinking mode roundtrip, and Carbon rejects Minimal',()=>{
 const ui=loadUi();ui.run('fillConfig({})');
 assert.equal(ui.node('#geminiModel').value,'gemini-3.8-flash');
 assert.equal(ui.node('#geminiThinkingLevel').value,'high');
 ui.run('fillConfig({aiProvider:"gemini",geminiModel:"gemini-4-carbon",geminiThinkingLevel:"medium"})');
 const cfg=ui.run('collectConfig()');
 assert.equal(cfg.geminiModel,'gemini-4-carbon');
 assert.equal(cfg.geminiThinkingLevel,'medium');
 ui.node('#geminiThinkingLevel').value='minimal';
 assert.throws(()=>ui.run('collectConfig()'),/Minimal/);
 ui.node('#geminiModel').value='gemini-3.8-flash';
 assert.equal(ui.run('collectConfig()').geminiThinkingLevel,'minimal');
 ui.node('#geminiModel').value='not-a-model';
 assert.throws(()=>ui.run('collectConfig()'),/官方 Gemini 模型|列表中的官方/);
});
