let config = {};
let selectedFiles = [];
let selectedMdFiles = [];
let latestTasks = { current: null, history: [] };
const MAX_LOG_LINES = 300;
const taskLogs = new Map();
let activeTaskId = null;
const MAX_TASK_LOG_LINES = 120;
const DEFAULT_AI_SUMMARY_PROMPT = `输出要求：
只输出一份完整 HTML5 文档，不要输出任何解释、规划、大纲、Markdown 代码围栏或“代码如下”等前后缀。
第一个可见字符必须是 <!DOCTYPE html>，最后一个可见内容必须是 </html>。
HTML 中不得使用省略号占位、示例占位、TODO、...、“略”等未完成内容。

基于以上内容，请你作为一个专业的网文编辑大师，给出一篇逻辑层层递进，由浅入深，观点新颖，用词精准排版精美的不少于1万个汉字文章，以一段核验过的、完整的、符合W3C标准的HTML5代码输出，确保代码可直接用你的接口下载运行

禁语：炼金术，G点

同时需要包含以下准则

1.黄金标题：
     吸引眼球：悬念、反差、数字、热词、疑问、承诺利益等。
     精彩开头 (黄金3秒/前100字)：
     迅速抓住用户注意力，提出问题、制造悬念、亮出观点、引发共鸣。

2.清晰结构与逻辑：
   在最开头标注 作者 以及 背景
   在开篇需要对整个文章结构进行简单介绍，每个段落需要序号标注
    段落清晰，重点突出，逻辑连贯。

3.生动有趣的表达：
     接地气：使用网感词汇、流行语、梗（适度且恰当）。
     多感官：调动视觉、听觉、嗅觉、味觉、触觉的描述。
     善用修辞：比喻、拟人、排比、反问等。
     制造反差：打破常规认知，带来惊喜。

4.情感共鸣与价值输出：
    戳痛点：说出用户想说但没说出来的话。
    给希望：提供解决方案或积极的情绪引导。
    引发思考：提出有深度的问题或观点。`;

const $ = selector => document.querySelector(selector);
const panels = ['create', 'tasks', 'settings'];

function activePanel(id) {
  panels.forEach(panel => $(`#${panel}`).classList.toggle('visible', panel === id));
  document.querySelectorAll('.nav').forEach(btn => btn.classList.toggle('active', btn.dataset.target === id));
  $('#pageTitle').textContent = { create: '新建任务', tasks: '任务中心', settings: '设置' }[id];
}

function collectConfig() {
  const headlessMirror = [...document.querySelectorAll('.headlessMirror')].find(input => input.checked);
  const deepSeekHeadlessMirror = [...document.querySelectorAll('.deepSeekHeadlessMirror')].find(input => input.checked);
  return {
    outputDir: $('#outputDir').value.trim(),
    uploadWaitSeconds: Number($('#uploadWait').value || 5),
    exportWaitSeconds: Number($('#exportWait').value || 5),
    headless: $('#headless').checked || !!headlessMirror,
    deepSeekHeadless: $('#deepSeekHeadless').checked || !!deepSeekHeadlessMirror,
    deepSeekThinkingMode: $('#deepSeekThinkingMode').value,
    aiProvider: $('#aiProvider').value,
    aiApiBaseUrl: $('#aiApiBaseUrl').value.trim(),
    aiApiKey: $('#aiApiKey').value.trim(),
    aiApiModel: $('#aiApiModel').value.trim(),
    aiSummaryPrompt: $('#aiSummaryPrompt').value.trim(),
    notifyOnComplete: $('#notifyOnComplete').checked,
    firstRunDone: config.firstRunDone || false,
  };
}

function fillConfig(next) {
  config = next;
  $('#outputDir').value = config.outputDir;
  $('#uploadWait').value = config.uploadWaitSeconds;
  $('#exportWait').value = config.exportWaitSeconds;
  $('#headless').checked = !!config.headless;
  document.querySelectorAll('.headlessMirror').forEach(input => input.checked = !!config.headless);
  $('#deepSeekHeadless').checked = !!config.deepSeekHeadless;
  document.querySelectorAll('.deepSeekHeadlessMirror').forEach(input => input.checked = !!config.deepSeekHeadless);
  $('#deepSeekThinkingMode').value = config.deepSeekThinkingMode || 'deep';
  $('#aiProvider').value = config.aiProvider || 'deepseek';
  $('#aiApiBaseUrl').value = config.aiApiBaseUrl || '';
  $('#aiApiKey').value = config.aiApiKey || '';
  $('#aiApiModel').value = config.aiApiModel || '';
  $('#aiSummaryPrompt').value = config.aiSummaryPrompt || DEFAULT_AI_SUMMARY_PROMPT;
  $('#notifyOnComplete').checked = config.notifyOnComplete !== false;
  toggleApiSettings();
}

function resetAiPrompt() {
  $('#aiSummaryPrompt').value = DEFAULT_AI_SUMMARY_PROMPT;
}

function updateProgress(progress) {
  const percent = Math.max(0, Math.min(100, Number(progress.percent || 0)));
  $('#progressBar').style.width = `${percent}%`;
  $('#progressText').textContent = `${Math.round(percent)}%`;
  $('#progressLabel').textContent = progress.label || (percent ? '任务进行中' : '等待任务开始');
}

function setTopRunning(running) {
  $('#statusDot').classList.toggle('running', !!running);
  $('#statusText').textContent = running ? '运行中' : '空闲';
}

function appendTaskLog(entry) {
  const key = String(entry.taskId || entry.task?.id || activeTaskId || '').trim();
  if (!key) return false;
  const list = taskLogs.get(key) || [];
  list.unshift({ time: entry.time || new Date().toLocaleTimeString('zh-CN', { hour12: false }), type: entry.type || 'info', message: String(entry.message || entry.text || '') });
  taskLogs.set(key, list.slice(0, MAX_TASK_LOG_LINES));
  return true;
}

function renderTaskLogs(task) {
  const key = String(task?.taskId || task?.id || '').trim();
  const liveLogs = key ? taskLogs.get(key) : null;
  const logs = liveLogs?.length ? liveLogs : (Array.isArray(task.logs) ? task.logs : []);
  if (!logs.length) return '';
  const items = logs.map(entry => {
    const value = typeof entry === 'string' ? { message: entry } : entry || {};
    return `<div class="task-log-line ${escapeAttr(value.type || 'info')}"><small>${escapeHtml(value.time || '')}</small><span>${escapeHtml(value.message || value.text || '')}</span></div>`;
  }).join('');
  return `<details class="task-log"${task.status === 'running' ? ' open' : ''}><summary>进度日志（${logs.length}）</summary><div class="task-log-list">${items}</div></details>`;
}

function addLog(entry) {
  if (appendTaskLog(entry)) {
    renderTasks(latestTasks);
    return;
  }
  const line = document.createElement('div');
  line.className = `log-line ${entry.type || 'info'}`;
  const time = document.createElement('small');
  time.textContent = entry.time;
  line.append(time, document.createTextNode(entry.message));
  const log = $('#log');
  log.prepend(line);
  while (log.children.length > MAX_LOG_LINES) log.lastElementChild.remove();
}

async function runTask(fn) {
  activePanel('tasks');
  try {
    await fn();
    await refreshTasks();
  } catch {
    await refreshTasks();
  }
}

function fileNames(files) {
  return files.length ? files.map(file => file.split(/[\\/]/).pop()).join('\n') : '';
}

function syncHeadless(value) {
  $('#headless').checked = value;
  document.querySelectorAll('.headlessMirror').forEach(input => input.checked = value);
}

function syncDeepSeekHeadless(value) {
  $('#deepSeekHeadless').checked = value;
  document.querySelectorAll('.deepSeekHeadlessMirror').forEach(input => input.checked = value);
}

function toggleApiSettings() {
  $('#apiSettings').style.display = $('#aiProvider').value === 'api' ? '' : 'none';
}

function taskHasText(value) {
  return typeof value === 'string' ? value.trim().length > 0 : value !== null && value !== undefined;
}

function isRenderableTask(task) {
  if (!task || typeof task !== 'object') return false;
  const status = String(task.status || '').toLowerCase();
  const hasOutputs = Array.isArray(task.outputs) && task.outputs.some(taskHasText);
  const hasFiles = Array.isArray(task.files) && task.files.some(taskHasText);
  const hasIdentity = [task.title, task.source, task.type, task.inputPreview, task.error].some(taskHasText);
  return hasIdentity || hasOutputs || hasFiles || (status && status !== 'pending');
}

function normalizeTaskSnapshot(snapshot = {}) {
  const value = snapshot && typeof snapshot === 'object' ? snapshot : {};
  return {
    ...value,
    current: isRenderableTask(value.current) ? value.current : null,
    history: Array.isArray(value.history) ? value.history.filter(isRenderableTask) : [],
  };
}
function renderTaskCard(task, current = false) {
  if (!task) return '';
  const statusClass = task.status || 'pending';
  const userOutputs = (task.outputs || []).filter(path => !/qianwen-audioread\.log$/i.test(path) && !/\.log$/i.test(path));
  const outputs = userOutputs.slice(0, current ? 6 : 3).map(path => (
    `<button class="button secondary output-open" data-path="${escapeAttr(path)}">${escapeHtml(path.split(/[\\/]/).pop())}</button>`
  )).join('');
  const actions = task.status === 'failed'
    ? `<button class="button secondary retry-ai" data-task="${task.id}">只重试 AI</button><button class="button secondary retry-export" data-task="${task.id}">只重试导出</button>`
    : '';
  return `
    <div class="history-card ${current ? 'current' : 'compact'}">
      <header>
        <div>
          <strong>${escapeHtml(task.title || task.type || '任务')}</strong>
          <p class="muted">${escapeHtml(task.source || '')}</p>
        </div>
        <span class="pill ${statusClass}">${statusText(task.status)}</span>
      </header>
      <div class="progress-track"><div class="progress-bar" style="width:${Math.max(0, Math.min(100, task.progress || 0))}%"></div></div>
      <p>${escapeHtml(task.stage || '准备中')} · ${task.progress || 0}%</p>
      ${task.inputPreview ? `<details class="input-preview"><summary>查看输入文档和内容</summary><pre>${escapeHtml(task.inputPreview)}</pre></details>` : ''}
      ${task.error ? `<p class="muted">失败原因：${escapeHtml(task.error)}</p>` : ''}
      ${outputs ? `<div class="outputs">${outputs}</div>` : ''}
      ${actions ? `<div class="action-row">${actions}</div>` : ''}
      ${renderTaskLogs(task)}
    </div>`;
}

function renderTasks(snapshot) {
  latestTasks = normalizeTaskSnapshot(snapshot);
  const history = latestTasks.history;
  const currentKey = String(latestTasks.current?.taskId || latestTasks.current?.id || '').trim();
  const runningTasks = [
    ...(latestTasks.current?.status === 'running' ? [latestTasks.current] : []),
    ...history.filter(task => task.status === 'running' && (!currentKey || String(task.taskId || task.id || '').trim() !== currentKey)),
  ];
  const focus = runningTasks[0] || latestTasks.current || history[0];
  if (runningTasks[0]) activeTaskId = String(runningTasks[0].taskId || runningTasks[0].id || activeTaskId);
  const visibleTasks = latestTasks.current
    ? [{ task: latestTasks.current, current: true }, ...history.filter(task => !currentKey || String(task.taskId || task.id || '').trim() !== currentKey).map(task => ({ task, current: false }))]
    : history.map(task => ({ task, current: task.status === 'running' }));
  setTopRunning(runningTasks.length > 0);
  $('#currentTaskCard').outerHTML = `<div id="currentTaskCard" class="hidden"></div>`;
  $('#taskList').innerHTML = visibleTasks.map(item => renderTaskCard(item.task, item.current)).join('') || '<div class="task-card empty-card">暂无历史任务。</div>';
  $('#stageText').textContent = focus?.stage || '准备中';
  $('#taskStatusText').textContent = runningTasks.length ? `运行中 ${runningTasks.length}` : (focus ? statusText(focus.status) : '空闲');
  const focusOutputs = (focus?.outputs || []).filter(path => !/qianwen-audioread\.log$/i.test(path) && !/\.log$/i.test(path));
  $('#lastOutputText').textContent = focusOutputs.length ? focusOutputs[0].split(/[\\/]/).pop() : '等待产物';
}

function statusText(status) {
  return ({ running: '运行中', success: '完成', failed: '失败', stopped: '已停止', pending: '等待中' })[status] || '等待中';
}

function escapeHtml(text) {
  return String(text || '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function escapeAttr(text) {
  return escapeHtml(text).replace(/`/g, '&#96;');
}

async function refreshTasks() {
  renderTasks(await window.qianwen.getTasks());
}

function renderHealth(result) {
  const labels = { node: 'Node.js', 'yt-dlp': 'yt-dlp', powershell: 'PowerShell', chrome: 'Chrome', output: '输出目录' };
  $('#healthList').innerHTML = (result.checks || []).map(item => `
    <div class="health-item ${item.ok ? 'ok' : 'bad'}">
      <span>${labels[item.code] || item.code}</span>
      <strong>${item.ok ? '正常' : '需要处理'}</strong>
    </div>
  `).join('');
}

document.querySelectorAll('.nav').forEach(btn => btn.addEventListener('click', () => activePanel(btn.dataset.target)));
$('#headless').addEventListener('change', event => syncHeadless(event.target.checked));
document.querySelectorAll('.headlessMirror').forEach(input => input.addEventListener('change', event => syncHeadless(event.target.checked)));
$('#deepSeekHeadless').addEventListener('change', event => syncDeepSeekHeadless(event.target.checked));
document.querySelectorAll('.deepSeekHeadlessMirror').forEach(input => input.addEventListener('change', event => syncDeepSeekHeadless(event.target.checked)));
$('#aiProvider').addEventListener('change', toggleApiSettings);
$('#resetAiPrompt').addEventListener('click', resetAiPrompt);

$('#chooseOutput').addEventListener('click', async () => {
  const dir = await window.qianwen.chooseDirectory();
  if (dir) $('#outputDir').value = dir;
});
$('#saveSettings').addEventListener('click', async () => {
  fillConfig(await window.qianwen.saveConfig(collectConfig()));
  addLog({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), type: 'success', message: '设置已保存。' });
});
$('#openOutput').addEventListener('click', () => window.qianwen.openOutput($('#outputDir').value));

$('#downloadOnly').addEventListener('click', () => runTask(() => window.qianwen.download({ input: $('#linkInput').value, mode: $('#downloadMode').value, config: collectConfig() })));
$('#downloadAndTranscribe').addEventListener('click', () => runTask(() => window.qianwen.downloadTranscribe({ input: $('#linkInput').value, mode: $('#downloadMode').value, config: collectConfig() })));
$('#downloadTranscribeAi').addEventListener('click', () => runTask(() => window.qianwen.downloadTranscribeAi({ input: $('#linkInput').value, mode: $('#downloadMode').value, config: collectConfig() })));
$('#chooseFiles').addEventListener('click', async () => {
  selectedFiles = await window.qianwen.chooseFiles();
  $('#fileList').textContent = fileNames(selectedFiles) || '尚未选择文件';
});
$('#transcribeFiles').addEventListener('click', () => runTask(() => window.qianwen.transcribeFiles({ files: selectedFiles, config: collectConfig(), aiSummary: false })));
$('#transcribeFilesAi').addEventListener('click', () => runTask(() => window.qianwen.transcribeFiles({ files: selectedFiles, config: collectConfig(), aiSummary: true })));
$('#chooseMdFiles').addEventListener('click', async () => {
  selectedMdFiles = await window.qianwen.chooseMarkdownFiles();
  $('#mdFileList').textContent = fileNames(selectedMdFiles) || '尚未选择 MD 文件';
});
$('#summarizeMarkdown').addEventListener('click', () => runTask(() => window.qianwen.summarizeMarkdown({ files: selectedMdFiles, config: collectConfig() })));

$('#openLogin').addEventListener('click', () => window.qianwen.openQianwenLogin());
$('#resetRuntime').addEventListener('click', async () => {
  try {
    await window.qianwen.stopTask().catch(() => {});
    await window.qianwen.openQianwenLogin();
    addLog({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), type: 'success', message: '运行环境已重置，并已重新连接千问登录 Chrome。登录状态保留。' });
  } catch (error) {
    addLog({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), type: 'error', message: `重置运行环境失败：${error.message || error}` });
  }
});
$('#openDeepSeekLogin').addEventListener('click', () => window.qianwen.openDeepSeekLogin());
$('#markLoginDone').addEventListener('click', async () => {
  config.firstRunDone = true;
  fillConfig(await window.qianwen.saveConfig(collectConfig()));
  addLog({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), type: 'success', message: '登录状态已记录。后续可以直接运行任务。' });
});
$('#stopTask').addEventListener('click', () => window.qianwen.stopTask());
$('#copyDiagnostics').addEventListener('click', async () => {
  const result = await window.qianwen.copyDiagnostics(collectConfig());
  addLog({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), type: 'success', message: `诊断信息已保存：${result.file}` });
});
$('#runHealthCheck').addEventListener('click', async () => renderHealth(await window.qianwen.healthCheck(collectConfig())));
$('#runHealthCheckSettings').addEventListener('click', async () => renderHealth(await window.qianwen.healthCheck(collectConfig())));
$('#retryAiFromCurrent').addEventListener('click', () => runTask(() => window.qianwen.retryAi({ taskId: latestTasks.current?.id })));
$('#retryExportFromCurrent').addEventListener('click', () => window.qianwen.retryExport({ taskId: latestTasks.current?.id }));

document.addEventListener('click', event => {
  const open = event.target.closest('.output-open');
  if (open) window.qianwen.openPath(open.dataset.path);
  const retryAi = event.target.closest('.retry-ai');
  if (retryAi) runTask(() => window.qianwen.retryAi({ taskId: retryAi.dataset.task }));
  const retryExport = event.target.closest('.retry-export');
  if (retryExport) window.qianwen.retryExport({ taskId: retryExport.dataset.task });
});

window.qianwen.onLog(addLog);
window.qianwen.onTaskState(state => {
  const taskId = state?.taskId || state?.task?.id || state?.id;
  if (taskId) activeTaskId = String(taskId);
  setTopRunning(!!state.running);
});
window.qianwen.onProgress(progress => {
  if (progress?.taskId) activeTaskId = String(progress.taskId);
  updateProgress(progress);
});
window.qianwen.onTasks(renderTasks);

window.addEventListener('DOMContentLoaded', async () => {
  fillConfig(await window.qianwen.getConfig());
  $('#appVersion').textContent = await window.qianwen.getVersion();
  updateProgress({ percent: 0, label: '等待任务开始' });
  activePanel(config.firstRunDone ? 'create' : 'settings');
  await refreshTasks();
  renderHealth(await window.qianwen.healthCheck(collectConfig()));
  addLog({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), message: '软件已启动。可以开始下载、转写或 AI 总结任务。' });
});
