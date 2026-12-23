let config = {};
let selectedFiles = [];
let selectedMdFiles = [];
let latestTasks = { tasks: [], active: [], current: null, history: [] };
const taskView = window.LumiTaskView;
let taskBusy = false;
const taskLogs = new Map();
let activeTaskId = null;
const MAX_TASK_LOG_LINES = 120;
let taskListView;
const loadedTaskLogs=new Set(),loadingTaskLogs=new Map(),taskLogVersions=new Map();
const flushTaskRender=window.LumiTaskList?.createScheduler(()=>renderTasks(latestTasks));
function scheduleTaskRender(snapshot){if(snapshot&&snapshot!==latestTasks)latestTasks=normalizeTaskSnapshot(snapshot);if(flushTaskRender)flushTaskRender();else renderTasks(latestTasks);}

const MAX_LOG_LINES = 300;
const APP_VERSION = '2.2';
let currentSubmissionRequestId;
const actionGate=window.LumiInteraction.createActionGate();
let settingsSaving=false;
// Preserve the engine's full generation target; UI defaults must not shorten AI work.
const DEFAULT_AI_SUMMARY_PROMPT = "输出要求：\n只输出一份完整 HTML5 文档，不要输出任何解释、规划、大纲、Markdown 代码围栏或“代码如下”等前后缀。\n第一个可见字符必须是 <!DOCTYPE html>，最后一个可见内容必须是 </html>。\nHTML 中不得使用省略号占位、示例占位、TODO、...、“略”等未完成内容。\n\n基于以上内容，请你作为一个专业的网文编辑大师，给出一篇逻辑层层递进，由浅入深，观点新颖，用词精准排版精美的不少于1万个汉字文章，以一段核验过的、完整的、符合W3C标准的HTML5代码输出，确保代码可直接用你的接口下载运行\n\n禁语：炼金术，G点\n\n同时需要包含以下准则\n\n1.黄金标题：\n     吸引眼球：悬念、反差、数字、热词、疑问、承诺利益等。\n     精彩开头 (黄金3秒/前100字)：\n     迅速抓住用户注意力，提出问题、制造悬念、亮出观点、引发共鸣。\n\n2.清晰结构与逻辑：\n   在最开头标注 作者 以及 背景\n   在开篇需要对整个文章结构进行简单介绍，每个段落需要序号标注\n    段落清晰，重点突出，逻辑连贯。\n\n3.生动有趣的表达：\n     接地气：使用网感词汇、流行语、梗（适度且恰当）。\n     多感官：调动视觉、听觉、嗅觉、味觉、触觉的描述。\n     善用修辞：比喻、拟人、排比、反问等。\n     制造反差：打破常规认知，带来惊喜。\n\n4.情感共鸣与价值输出：\n    戳痛点：说出用户想说但没说出来的话。\n    给希望：提供解决方案或积极的情绪引导。\n    引发思考：提出有深度的问题或观点。";
const $ = selector => document.querySelector(selector);
const panels = ['create', 'tasks', 'monitor', 'music', 'archive', 'settings'];
const MONITOR_ALL_FEED_KEY = '__all__';
const RECENT_THREE_DAYS_MS = 72 * 60 * 60 * 1000;
let latestMonitorState = { enabled: true, intervalMinutes: 20, taskType: 'download-transcribe-ai', urls: [], targets: [] };
let selectedMonitorUrl = '';
let selectedCreatorVideos = [];
let selectedCreatorVideoUrls = new Set();
let selectedTaskIds = new Set();
let monitorVideoKeyword = '';
let monitorCreatorKeyword = '';
let monitorCreatorPlatformFilter = 'all';
let monitorVideoStatusFilter = 'all';
let monitorCreatorSearchTimer = null;
let monitorVideoSearchTimer = null;
let lastMonitorTaskSignature = '';
let discoverPlatform = 'all';
let discoverCategory = 'all';
let discoverKeyword = '';
let discoverData = { categories: [], items: [], liveCount: 0, warning: '' };
let discoverLoading = false;
let discoverInitialized = false;
const monitorLoadErrors = new Map();
let monitorLoadingUrl = '';
let monitorLoadingMode = '';
let monitorNewlyAddedIds = new Set();
let monitorGlowTimer = null;
let saveToast;
function settingsToast(){
  return saveToast ||= window.LumiSettingsToast.createSettingsToast({element:$('#settingsToast')});
}

function api() {
  if (!window.qianwen) throw new Error('应用桥接尚未准备好，请重启程序后重试。');
  return window.qianwen;
}

function detectPlatform(input) {
  const value = String(input || '');
  if (/^https?:\/\/(?:www\.)?fs\.blog(?:\/|$)/i.test(value.trim())) return 'fsblog';
  if (/xiaoyuzhoufm\.com/i.test(value)) return 'xiaoyuzhou';
  if (/bilibili\.com|b23\.tv/i.test(value)) return 'bilibili';
  if (/youtube\.com|youtu\.be/i.test(value)) return 'youtube';
  return 'other';
}

function updatePlatformHint() {
  const hint = $('#platformHint');
  if (!hint) return;
  const platform = detectPlatform($('#linkInput')?.value);
  const mode = $('#downloadMode')?.value || 'audio';
  const messages = {
    fsblog: mode==='video'?'fs.blog 提供播客音频，请选择音频 MP3。':'fs.blog：自动匹配官方 RSS 整集音频，完整性核验后发布。',
    xiaoyuzhou: mode === 'video'
      ? '小宇宙视频模式：仅当单集页面提供视频流时可用；音频单集请改选 MP3。'
      : '小宇宙音频模式：支持公开单集链接，自动解析页面媒体地址并保存为 MP3。',
    bilibili: 'B 站：支持音频 MP3 与视频 MP4。',
    youtube: 'YouTube：需要本机 yt-dlp 与可用的登录状态。',
    other: '支持 B 站、YouTube、小宇宙与 fs.blog 播客单集链接。'
  };
  hint.textContent = messages[platform];
  hint.dataset.platform = platform;
  hint.hidden = !(platform === 'youtube' || platform==='fsblog' || (platform === 'xiaoyuzhou' && mode === 'video'));
}
function activePanel(id, force=false) {
  if(!force&&window.LumiUX?.confirmLeave(id))return;
  document.body.dataset.page = id;
  if(id==='settings')window.LumiUX?.markDirty();
  panels.forEach(panel => $(`#${panel}`)?.classList.toggle('visible', panel === id));
  document.querySelectorAll('.nav').forEach(btn => btn.classList.toggle('active', btn.dataset.target === id));
  const titles = { create: '新建任务', tasks: '任务中心', monitor: '博主监控', music: '音乐模式', archive: '知识归档', settings: '设置' };
  if ($('#pageTitle')) $('#pageTitle').textContent = titles[id] || titles.create;
  if (id === 'archive') {
    window.LumiV80UI?.refreshArchive?.();
  }
  if (id === 'monitor') {
    if (!discoverInitialized && !(latestMonitorState.targets || []).length) {
      setDiscoverDrawerOpen(true);
    }
    if (selectedMonitorUrl && selectedCreatorVideos.length) {
      const target = getSelectedMonitorTarget();
      renderCreatorVideos(target, selectedCreatorVideos, { preserveScroll: true });
    }
  }
}

function boundedNumber(value, fallback, max = 3600) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(max, number)) : fallback;
}

function collectConfig() {
  const geminiLevel=String($('#geminiThinkingLevel')?.value||'high').trim().toLowerCase();
  const geminiModel=String($('#geminiModel')?.value||'gemini-3.8-flash').trim();
  const allowedThinking=['minimal','low','medium','high'];
  const allowedModels=['gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-4-argon','gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite','gemini-3.1-pro-preview','gemini-3.1-flash-lite'];
  if(!allowedThinking.includes(geminiLevel)){window.LumiSettingsUI?.revealField($('#geminiThinkingLevel'));throw Error('Gemini Thinking Level 仅支持 Minimal / Low / Medium / High。');}
  if(!allowedModels.includes(geminiModel)){window.LumiSettingsUI?.revealField($('#geminiModel'));throw Error('请选择列表中的官方 Gemini 模型。');}
  if(geminiLevel==='minimal'&&['gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-4-argon','gemini-3.1-pro-preview'].includes(geminiModel)){window.LumiSettingsUI?.revealField($('#geminiThinkingLevel'));throw Error('当前模型不支持 Minimal 思考档，请改选 Low / Medium / High。');}
  const intervalInput=$('#feishuProgressIntervalSeconds');
  const interval=intervalInput ? intervalInput.value : config.feishuProgressIntervalSeconds ?? 5;
  if(!window.LumiFeishuProgress.validProgressInterval(interval)){
    window.LumiSettingsUI?.revealField(intervalInput);
    intervalInput?.reportValidity?.();
    throw new Error('进度同步间隔须为至少 5 秒的整数，范围为 5–2147483 秒。');
  }
  try{window.LumiVideo.videoOptions({videoFormat:$('#videoFormat')?.value,videoResolution:$('#videoResolution')?.value,videoFps:$('#videoFps')?.value,videoBitrateMbps:$('#videoBitrateMbps')?.value});}catch(error){window.LumiSettingsUI?.revealField($('#videoBitrateMbps'));throw error;}
  const headlessMirror = [...document.querySelectorAll('.headlessMirror')].some(input => input.checked);
  const deepSeekHeadlessMirror = [...document.querySelectorAll('.deepSeekHeadlessMirror')].some(input => input.checked);
  return {
    ...config,
    feishuEnabled: $('#feishuEnabled')?.checked !== false,
    feishuProgressIntervalSeconds: Number(interval),
    webMonitorEnabled: $('#webMonitorEnabled')?.checked !== false,
    webMonitorIntervalMinutes: Math.max(5, Math.min(1440, Math.round(Number($('#webMonitorIntervalMinutes')?.value) || 20))),
    webMonitorTaskType: $('#webMonitorTaskType')?.value === 'download-transcribe' ? 'download-transcribe' : 'download-transcribe-ai',
    webMonitorUrls: Array.isArray(config.webMonitorUrls) ? config.webMonitorUrls : ['https://space.bilibili.com/3706954182559948'],
    videoFormat: $('#videoFormat')?.value || 'mp4',
    videoResolution: Number($('#videoResolution')?.value || 0),
    videoFps: Number($('#videoFps')?.value || 0),
    videoBitrateMbps: Number($('#videoBitrateMbps')?.value || 0),
    videoAnalysisPrompt: $('#videoAnalysisPrompt')?.value || window.LumiVideo.VIDEO_PROMPT,
    downloadConcurrency: taskView.boundedConcurrency($('#downloadConcurrency')?.value, 2, 4),
    aiConcurrency: taskView.boundedConcurrency($('#apiAiConcurrency')?.value, 1, 3),
    apiAiConcurrency: taskView.boundedConcurrency($('#apiAiConcurrency')?.value, 1, 3),
    outputDir: $('#outputDir')?.value.trim() || '',
    uploadWaitSeconds: boundedNumber($('#uploadWait')?.value, 5),
    exportWaitSeconds: boundedNumber($('#exportWait')?.value, 5),
    headless: !!$('#headless')?.checked || headlessMirror,
    deepSeekHeadless: !!$('#deepSeekHeadless')?.checked || deepSeekHeadlessMirror,
    deepSeekThinkingMode: $('#deepSeekThinkingMode')?.value || 'deep',
    aiProvider: $('#aiProvider')?.value || 'deepseek',
    geminiThinkingLevel: geminiLevel,
    geminiModel,
    geminiBrowser: $('#geminiBrowser')?.value || 'chrome',
    aiApiBaseUrl: $('#aiApiBaseUrl')?.value.trim() || '',
    aiApiKey: $('#aiApiKey')?.value.trim() || '',
    aiApiModel: $('#aiApiModel')?.value.trim() || '',
    aiSummaryPrompt: $('#aiSummaryPrompt')?.value || DEFAULT_AI_SUMMARY_PROMPT,
    notifyOnComplete: $('#notifyOnComplete')?.checked !== false,
    minimizeToTrayOnClose: $('#minimizeToTrayOnClose')?.checked !== false,
    clipboardCaptureEnabled: $('#clipboardCaptureEnabled')?.checked !== false,
    clipboardToastSeconds: Math.max(3, Math.min(15, Math.round(Number($('#clipboardToastSeconds')?.value) || 4))),
    transcribeAudioProfile: $('#transcribeAudioProfile')?.value === 'original' ? 'original' : 'speech',
    transcribeEngine: ['qianwen', 'whisper', 'auto'].includes($('#transcribeEngine')?.value) ? $('#transcribeEngine').value : 'qianwen',
    whisperModel: $('#whisperModel')?.value || 'small',
    whisperDevice: $('#whisperDevice')?.value || 'auto',
    activePromptTemplateId: $('#createPromptTemplate')?.value || config.activePromptTemplateId || 'default-article',
    promptTemplates: Array.isArray(config.promptTemplates) ? config.promptTemplates : [],
    monitorCreatorTemplates: config.monitorCreatorTemplates && typeof config.monitorCreatorTemplates === 'object' ? config.monitorCreatorTemplates : {},
    firstRunDone: !!config.firstRunDone,
  };
}

function fillConfig(next = {}) {
  config = { ...config, ...next };
  if ($('#feishuEnabled')) $('#feishuEnabled').checked = config.feishuEnabled !== false;
  if ($('#feishuProgressIntervalSeconds')) $('#feishuProgressIntervalSeconds').value = window.LumiFeishuProgress.normalizeProgressInterval(config.feishuProgressIntervalSeconds);
  if ($('#webMonitorEnabled')) $('#webMonitorEnabled').checked = config.webMonitorEnabled !== false;
  if ($('#webMonitorIntervalMinutes')) $('#webMonitorIntervalMinutes').value = Math.max(5, Math.min(1440, Math.round(Number(config.webMonitorIntervalMinutes) || 20)));
  if ($('#webMonitorTaskType')) $('#webMonitorTaskType').value = config.webMonitorTaskType === 'download-transcribe' ? 'download-transcribe' : 'download-transcribe-ai';
  if (!Array.isArray(config.webMonitorUrls)) {
    config.webMonitorUrls = typeof config.webMonitorUrls === 'string'
      ? config.webMonitorUrls.split(/[\r\n,;，；]+/).map(s => s.trim()).filter(Boolean)
      : ['https://space.bilibili.com/3706954182559948'];
  }
  for(const [key,fallback]of Object.entries({videoFormat:'mp4',videoResolution:0,videoFps:0,videoBitrateMbps:0,videoAnalysisPrompt:window.LumiVideo.VIDEO_PROMPT})){const input=$('#'+key);if(input)input.value=(key==='videoAnalysisPrompt'?config[key]||fallback:config[key]??fallback);}
  if ($('#downloadConcurrency')) $('#downloadConcurrency').value = taskView.boundedConcurrency(config.downloadConcurrency, 2, 4);
  if ($('#apiAiConcurrency')) $('#apiAiConcurrency').value = taskView.boundedConcurrency(config.aiConcurrency ?? config.apiAiConcurrency, 1, 3);
  if ($('#outputDir')) $('#outputDir').value = config.outputDir || '';
  if ($('#uploadWait')) $('#uploadWait').value = boundedNumber(config.uploadWaitSeconds, 5);
  if ($('#exportWait')) $('#exportWait').value = boundedNumber(config.exportWaitSeconds, 5);
  if ($('#headless')) $('#headless').checked = !!config.headless;
  document.querySelectorAll('.headlessMirror').forEach(input => { input.checked = !!config.headless; });
  if ($('#deepSeekHeadless')) $('#deepSeekHeadless').checked = !!config.deepSeekHeadless;
  document.querySelectorAll('.deepSeekHeadlessMirror').forEach(input => { input.checked = !!config.deepSeekHeadless; });
  if ($('#deepSeekThinkingMode')) $('#deepSeekThinkingMode').value = config.deepSeekThinkingMode || 'deep';
  if ($('#aiProvider')) $('#aiProvider').value = config.aiProvider || 'deepseek';
  if ($('#geminiModel')) $('#geminiModel').value=String(config.geminiModel??'gemini-3.8-flash').trim();
  if ($('#geminiThinkingLevel')) $('#geminiThinkingLevel').value=String(config.geminiThinkingLevel??'high').trim().toLowerCase();
  if ($('#geminiBrowser')) $('#geminiBrowser').value = config.geminiBrowser || 'chrome';
  if ($('#aiApiBaseUrl')) $('#aiApiBaseUrl').value = config.aiApiBaseUrl || '';
  if ($('#aiApiKey')) $('#aiApiKey').value = config.aiApiKey || '';
  if ($('#aiApiModel')) $('#aiApiModel').value = config.aiApiModel || '';
  if ($('#aiSummaryPrompt')) $('#aiSummaryPrompt').value = config.aiSummaryPrompt || DEFAULT_AI_SUMMARY_PROMPT;
  if ($('#notifyOnComplete')) $('#notifyOnComplete').checked = config.notifyOnComplete !== false;
  if ($('#minimizeToTrayOnClose')) $('#minimizeToTrayOnClose').checked = config.minimizeToTrayOnClose !== false;
  if ($('#clipboardCaptureEnabled')) $('#clipboardCaptureEnabled').checked = config.clipboardCaptureEnabled !== false;
  if ($('#clipboardToastSeconds')) $('#clipboardToastSeconds').value = Math.max(3, Math.min(15, Math.round(Number(config.clipboardToastSeconds) || 4)));
  if ($('#transcribeAudioProfile')) $('#transcribeAudioProfile').value = config.transcribeAudioProfile === 'original' ? 'original' : 'speech';
  if ($('#transcribeEngine')) $('#transcribeEngine').value = ['qianwen', 'whisper', 'auto'].includes(config.transcribeEngine) ? config.transcribeEngine : 'qianwen';
  if ($('#whisperModel')) $('#whisperModel').value = config.whisperModel || 'small';
  if ($('#whisperDevice')) $('#whisperDevice').value = config.whisperDevice || 'auto';
  window.LumiV80UI?.renderPromptTemplateSelectors?.();
  toggleApiSettings();
  window.LumiUX?.saved();
  window.LumiSubmission?.ready();
}

function nowText() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function formatDurationSec(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}` : `${m}:${String(rem).padStart(2, '0')}`;
}

function formatMonitorTime(iso) {
  if (!iso) return '未检查';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return String(iso);
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatRelativeMonitorTime(isoOrMs) {
  if (!isoOrMs) return '未检查';
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return formatMonitorTime(isoOrMs);
  const diff = Date.now() - ms;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 3600 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 24 * 3600 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  return formatMonitorTime(new Date(ms).toISOString());
}

function isVideoRecent3Days(video) {
  const ms = Number.isFinite(video?.publishedAtMs) ? video.publishedAtMs : Date.parse(video?.publishedAt || '');
  if (!Number.isFinite(ms)) return false;
  const age = Date.now() - ms;
  return age >= -60000 && age <= RECENT_THREE_DAYS_MS;
}

function getSelectedMonitorTarget() {
  if (selectedMonitorUrl === MONITOR_ALL_FEED_KEY) {
    return { url: MONITOR_ALL_FEED_KEY, author: '全部动态 · 最新聚合', isAllFeed: true };
  }
  return (latestMonitorState.targets || []).find(t => t.url === selectedMonitorUrl) || { url: selectedMonitorUrl, author: selectedMonitorUrl, videos: [] };
}

function detectMonitorPlatform(urlOrPlatform) {
  const s = String(urlOrPlatform || '').trim().toLowerCase();
  if (s === 'xiaoyuzhou' || /xiaoyuzhoufm\.com/i.test(s)) return 'xiaoyuzhou';
  if (s === 'github' || /^https?:\/\/(www\.)?github\.com\//i.test(s)) return 'github';
  if (s === 'x' || s === 'twitter' || /^https?:\/\/(www\.)?(x|twitter)\.com\//i.test(s)) return 'x';
  return 'bilibili';
}

function getPlatformTagMeta(platform) {
  if (platform === 'xiaoyuzhou') return { cls: 'xyz', label: '小宇宙' };
  if (platform === 'github') return { cls: 'gh', label: 'GitHub' };
  if (platform === 'x') return { cls: 'x', label: 'X' };
  return { cls: '', label: 'B站' };
}

function getAggregatedAllMonitorVideos(targets = []) {
  const merged = [];
  const seen = new Set();
  for (const target of Array.isArray(targets) ? targets : []) {
    const platform = detectMonitorPlatform(target.platform || target.url);
    for (const v of Array.isArray(target.videos) ? target.videos : []) {
      if (!v?.url || seen.has(v.url)) continue;
      seen.add(v.url);
      merged.push({
        ...v,
        _creatorUrl: target.url,
        _creatorAuthor: target.author || target.url,
        _creatorPlatform: platform
      });
    }
  }
  return sortCreatorVideosLatestFirst(merged);
}

function normalizeMonitorInputUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/^\d{5,16}$/.test(text)) return `https://space.bilibili.com/${text}`;
  try {
    const u = new URL(text);
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|spm_id_from|spm|from|share_|vd_source|buvid|is_story_h5|plat_id|unique_k|trackid)/i.test(k)) u.searchParams.delete(k);
    }
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    if (/(?:^|\.)space\.bilibili\.com$/i.test(u.hostname)) {
      const mid = u.pathname.match(/^\/(\d+)(?:\/(?:video|dynamic|lists|upload\/video))?$/i)?.[1];
      if (mid) return `https://space.bilibili.com/${mid}`;
    }
    return u.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function updateSelectedVideoCount() {
  const boxes = [...document.querySelectorAll('.monitor-video-check')];
  let checkedVisible = 0;
  for (const box of boxes) {
    if (box.checked) checkedVisible++;
    box.closest('.monitor-video-row')?.classList.toggle('is-checked', box.checked);
  }
  if ($('#selectedVideoCount')) $('#selectedVideoCount').textContent = `已选 ${selectedCreatorVideoUrls.size} 个`;
  if ($('#selectAllCreatorVideos')) $('#selectAllCreatorVideos').checked = boxes.length > 0 && checkedVisible === boxes.length;
  if ($('#clearSelectedCreatorVideos')) $('#clearSelectedCreatorVideos').hidden = selectedCreatorVideoUrls.size === 0;
  $('.monitor-batch-bar')?.classList.toggle('has-selection', selectedCreatorVideoUrls.size > 0);
}

function sortCreatorVideosLatestFirst(videos) {
  const list = Array.isArray(videos) ? videos : [];
  return list
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const aHas = Number.isFinite(a.item?.publishedAtMs);
      const bHas = Number.isFinite(b.item?.publishedAtMs);
      if (aHas && bHas && b.item.publishedAtMs !== a.item.publishedAtMs) return b.item.publishedAtMs - a.item.publishedAtMs;
      if (aHas !== bHas) return aHas ? -1 : 1;
      return a.idx - b.idx;
    })
    .map(entry => entry.item);
}

function getFilteredCreatorVideos(completedIndex) {
  const kw = String(monitorVideoKeyword || '').trim().toLowerCase();
  return sortCreatorVideosLatestFirst(selectedCreatorVideos).filter(video => {
    if (monitorVideoStatusFilter === 'recent') {
      if (!isVideoRecent3Days(video)) return false;
    } else if (monitorVideoStatusFilter !== 'all') {
      const done = Boolean(findCompletedTaskForVideo(video, completedIndex));
      if (monitorVideoStatusFilter === 'done' && !done) return false;
      if (monitorVideoStatusFilter === 'todo' && done) return false;
    }
    if (!kw) return true;
    return String(video.title || '').toLowerCase().includes(kw)
      || String(video.id || '').toLowerCase().includes(kw)
      || String(video.url || '').toLowerCase().includes(kw)
      || String(video._creatorAuthor || '').toLowerCase().includes(kw);
  });
}

function extractVideoIdentityKeys(raw) {
  const keys = new Set();
  const text = String(raw || '').trim();
  if (!text) return keys;
  const bv = text.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
  if (bv) keys.add('bv:' + bv);
  const eid = text.match(/\/episode\/([A-Za-z0-9]{16,32})/i)?.[1]
    || (/^[0-9a-f]{24}$/i.test(text) ? text : '');
  if (eid) keys.add('xyz:' + eid.toLowerCase());
  const yt = text.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/i)?.[1];
  if (yt) keys.add('yt:' + yt);
  try {
    const u = new URL(text);
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|spm_id_from|spm|from|share_|vd_source)/i.test(k)) u.searchParams.delete(k);
    }
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    keys.add('url:' + u.href.toLowerCase());
  } catch {}
  return keys;
}

function buildCompletedTaskIndex(tasks = []) {
  const map = new Map();
  const list = Array.isArray(tasks) ? tasks : [];
  for (const task of list) {
    if (!task || task.deletedAt || task.status !== 'success') continue;
    const candidates = [task.input, task.source, task.sourceInfo?.url, task.sourceInfo?.bvid, task.sourceInfo?.id];
    const score = (String(task.type || '').endsWith('-ai') ? 3 : (String(task.type || '').includes('transcribe') ? 2 : 1));
    const ts = Date.parse(task.finishedAt || task.updatedAt || task.createdAt || '') || 0;
    for (const c of candidates) {
      for (const k of extractVideoIdentityKeys(c)) {
        const prev = map.get(k);
        if (!prev || score > prev.score || (score === prev.score && ts >= prev.ts)) {
          map.set(k, { task, score, ts });
        }
      }
    }
  }
  return map;
}

function buildActiveTaskIndex(tasks = []) {
  const map = new Map();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || task.deletedAt) continue;
    if (task.status !== 'running' && task.status !== 'queued' && task.status !== 'pending') continue;
    const candidates = [task.input, task.source, task.sourceInfo?.url, task.sourceInfo?.bvid, task.sourceInfo?.id];
    for (const c of candidates) {
      for (const k of extractVideoIdentityKeys(c)) {
        if (!map.has(k) || task.status === 'running') map.set(k, task);
      }
    }
  }
  return map;
}

function findActiveTaskForVideo(video, activeIndex) {
  if (!video || !activeIndex || !activeIndex.size) return null;
  for (const c of [video.id, video.url]) {
    for (const k of extractVideoIdentityKeys(c)) {
      const hit = activeIndex.get(k);
      if (hit) return hit;
    }
  }
  return null;
}

function computeMonitorTaskSignature(tasks = []) {
  return (Array.isArray(tasks) ? tasks : [])
    .filter(t => t && !t.deletedAt && (t.status === 'success' || t.status === 'running' || t.status === 'queued' || t.status === 'pending'))
    .map(t => `${taskKey(t)}:${t.status}:${t.taskNumber || ''}`)
    .join('|');
}

function findCompletedTaskForVideo(video, completedIndex) {
  if (!video || !completedIndex || !completedIndex.size) return null;
  let best = null;
  for (const c of [video.id, video.url]) {
    for (const k of extractVideoIdentityKeys(c)) {
      const hit = completedIndex.get(k);
      if (hit && (!best || hit.score > best.score || (hit.score === best.score && hit.ts >= best.ts))) {
        best = hit;
      }
    }
  }
  return best ? best.task : null;
}

function jumpToTask(taskId) {
  const key = String(taskId || '').trim();
  if (!key) return;
  activePanel('tasks', true);
  let card = document.querySelector(`#taskList [data-task-id="${CSS.escape ? CSS.escape(key) : key}"]`);
  if (!card) {
    if ($('#taskFilter') && $('#taskFilter').value !== 'all') $('#taskFilter').value = 'all';
    if ($('#taskSearch') && $('#taskSearch').value) $('#taskSearch').value = '';
    renderTasks(latestTasks);
    card = document.querySelector(`#taskList [data-task-id="${CSS.escape ? CSS.escape(key) : key}"]`);
  }
  if (!card) return;
  card.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  card.classList.remove('task-jump-highlight');
  void card.offsetWidth;
  card.classList.add('task-jump-highlight');
  setTimeout(() => card.classList.remove('task-jump-highlight'), 2600);
}

function createSkeletonRows(count = 6) {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const row = document.createElement('div');
    row.className = 'monitor-skeleton-row';
    row.setAttribute('aria-hidden', 'true');
    row.innerHTML = '<div class="monitor-skeleton-main"><div class="monitor-skeleton-box monitor-skeleton-cover"></div><div class="monitor-skeleton-lines"><div class="monitor-skeleton-box monitor-skeleton-title"></div><div class="monitor-skeleton-box monitor-skeleton-sub"></div></div></div><div class="monitor-skeleton-actions"><div class="monitor-skeleton-box monitor-skeleton-btn"></div><div class="monitor-skeleton-box monitor-skeleton-btn"></div></div>';
    frag.appendChild(row);
  }
  return frag;
}

function syncMonitorLoadingChrome(loading, mode = '') {
  const panel = $('#monitorVideoPanel');
  if (panel) panel.classList.toggle('is-loading', Boolean(loading));
  const map = [
    ['#refreshCreatorVideos', 'refresh', '刷新最新', '刷新中'],
    ['#loadMoreCreatorVideos', 'more', '加载更多 (+20)', '加载中'],
    ['#loadAllCreatorVideos', 'all', '加载全部', '加载中']
  ];
  for (const [sel, key, idleText, busyText] of map) {
    const btn = $(sel);
    if (!btn) continue;
    const isThisBusy = Boolean(loading) && mode === key;
    btn.classList.toggle('is-busy', isThisBusy);
    btn.disabled = Boolean(loading);
    btn.textContent = isThisBusy ? busyText : idleText;
  }
}

function renderCreatorVideos(target, videos, { preserveScroll = false, animateEnter = false } = {}) {
  const panel = $('#monitorVideoPanel');
  const listEl = $('#monitorVideoList');
  if (!panel || !listEl) return;
  panel.hidden = false;
  const isAllFeed = selectedMonitorUrl === MONITOR_ALL_FEED_KEY || Boolean(target?.isAllFeed);
  const currentPlat = !isAllFeed && selectedMonitorUrl ? detectMonitorPlatform(target?.platform || selectedMonitorUrl) : '';
  const isFeedOnlyCreator = currentPlat === 'github' || currentPlat === 'x';
  const isCurrentLoading = Boolean(selectedMonitorUrl && !isAllFeed && monitorLoadingUrl === selectedMonitorUrl);
  syncMonitorLoadingChrome(isCurrentLoading, monitorLoadingMode);
  if ($('#loadMoreCreatorVideos')) $('#loadMoreCreatorVideos').hidden = isAllFeed || isFeedOnlyCreator;
  if ($('#loadAllCreatorVideos')) $('#loadAllCreatorVideos').hidden = isAllFeed || isFeedOnlyCreator;
  if ($('.v80-monitor-tpl-bind')) $('.v80-monitor-tpl-bind').hidden = isAllFeed || isFeedOnlyCreator;
  if ($('.monitor-batch-bar')) $('.monitor-batch-bar').hidden = isFeedOnlyCreator;
  if ($('#monitorVideoSearch')) {
    $('#monitorVideoSearch').placeholder = isFeedOnlyCreator ? '搜索动态标题或正文关键词' : '搜索视频标题、博主或 BV 号';
  }
  if (isFeedOnlyCreator && (monitorVideoStatusFilter === 'todo' || monitorVideoStatusFilter === 'done')) {
    monitorVideoStatusFilter = 'all';
  }
  if ($('#openCreatorHome')) $('#openCreatorHome').hidden = isAllFeed || !selectedMonitorUrl;
  const openMdBtn = $('#openCreatorMarkdown');
  if (openMdBtn) {
    const mdPath = !isAllFeed ? String(target?.markdownPath || '').trim() : '';
    openMdBtn.hidden = !mdPath;
    openMdBtn.dataset.path = mdPath;
    openMdBtn.title = mdPath ? `打开该博主的文字动态合集：${mdPath}` : '';
  }
  if (!selectedMonitorUrl) {
    if ($('#monitorSelectedAuthor')) $('#monitorSelectedAuthor').textContent = '请选择左侧博主';
    if ($('#monitorVideoCount')) $('#monitorVideoCount').textContent = '点击左侧任意博主或上方「发现博主」添加推荐';
    listEl.innerHTML = '<div class="monitor-empty-state"><p>尚未选择博主，点击左侧博主或展开上方「发现博主」一键添加热门 UP 主与播客。</p></div>';
    updateSelectedVideoCount();
    return;
  }
  const prevScrollTop = preserveScroll ? listEl.scrollTop : 0;
  if (Array.isArray(videos)) selectedCreatorVideos = sortCreatorVideosLatestFirst(videos);
  const completedIndex = buildCompletedTaskIndex(latestTasks.tasks || []);
  const activeIndex = buildActiveTaskIndex(latestTasks.tasks || []);
  const doneCount = selectedCreatorVideos.filter(v => Boolean(findCompletedTaskForVideo(v, completedIndex))).length;
  const recentCount = selectedCreatorVideos.filter(isVideoRecent3Days).length;
  const todoCount = selectedCreatorVideos.length - doneCount;
  document.querySelectorAll('.monitor-status-tab').forEach(tab => {
    const f = tab.dataset.filter;
    const hideTab = isFeedOnlyCreator && (f === 'todo' || f === 'done');
    tab.hidden = hideTab;
    tab.classList.toggle('active', f === monitorVideoStatusFilter);
    if (f === 'all') tab.textContent = `全部 (${selectedCreatorVideos.length})`;
    else if (f === 'recent') tab.textContent = `近 3 天 (${recentCount})`;
    else if (f === 'todo') tab.textContent = `未完成 (${todoCount})`;
    else if (f === 'done') tab.textContent = `已完成 (${doneCount})`;
  });

  const filtered = getFilteredCreatorVideos(completedIndex);
  if ($('#monitorSelectedAuthor')) $('#monitorSelectedAuthor').textContent = isAllFeed ? '全部动态 · 最新聚合' : `${target?.author || '博主'}`;
  if ($('#monitorVideoCount')) {
    $('#monitorVideoCount').textContent = isCurrentLoading
      ? (isFeedOnlyCreator ? '正在拉取最新文字动态并更新合集 MD…' : (monitorLoadingMode === 'more' ? '正在加载更多历史视频…' : '正在通过多级链路拉取并补全最新视频…'))
      : (isAllFeed
        ? `已聚合 ${(latestMonitorState.targets || []).length} 位博主共 ${selectedCreatorVideos.length} 条内容 · 近 3 天 ${recentCount} 条 · 当前显示 ${filtered.length} 条`
        : (isFeedOnlyCreator
          ? `共 ${selectedCreatorVideos.length} 条动态 · 近 3 天 ${recentCount} 条 · 当前显示 ${filtered.length} 条 · 已自动整合至合集 MD`
          : `共 ${selectedCreatorVideos.length} 个视频 · 近 3 天 ${recentCount} 个 · 已完成 ${doneCount} 个 · 当前显示 ${filtered.length} 个`));
  }
  const frag = document.createDocumentFragment();
  if (!filtered.length) {
    if (isCurrentLoading) {
      frag.appendChild(createSkeletonRows(6));
      listEl.replaceChildren(frag);
      updateSelectedVideoCount();
      return;
    }
    const emptyWrap = document.createElement('div');
    emptyWrap.className = 'monitor-empty-state';
    const empty = document.createElement('p');
    const errText = monitorLoadErrors.get(selectedMonitorUrl) || target?.lastError || '';
    if (monitorVideoKeyword || monitorVideoStatusFilter !== 'all') {
      empty.textContent = monitorVideoStatusFilter === 'recent'
        ? '最近 3 天内暂无新发布的视频或播客。'
        : '当前筛选条件下没有匹配的视频。';
    } else if (errText) {
      empty.textContent = `加载失败：${errText}`;
    } else if (isAllFeed) {
      empty.textContent = '暂无已缓存内容，点击上方「立即检查」拉取全部博主最新动态。';
    } else {
      empty.textContent = '暂无已缓存视频，点击下方按钮立即拉取该博主最新视频。';
    }
    emptyWrap.appendChild(empty);
    if (!monitorVideoKeyword && monitorVideoStatusFilter === 'all' && !isAllFeed) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'button primary small monitor-retry-load';
      retryBtn.textContent = '立即重试加载最新视频';
      emptyWrap.appendChild(retryBtn);
    }
    frag.appendChild(emptyWrap);
    listEl.replaceChildren(frag);
    updateSelectedVideoCount();
    return;
  }
  filtered.forEach((video, idx) => {
    const doneTask = findCompletedTaskForVideo(video, completedIndex);
    const activeTask = !doneTask ? findActiveTaskForVideo(video, activeIndex) : null;
    const isRecent = isVideoRecent3Days(video);
    const row = document.createElement('div');
    const isChecked = selectedCreatorVideoUrls.has(video.url);
    const isNew = Boolean(video.id && monitorNewlyAddedIds.has(video.id));
    row.className = 'monitor-video-row'
      + (isChecked ? ' is-checked' : '')
      + (isNew ? ' is-newly-added' : (animateEnter && idx < 12 ? ' is-entering' : ''));
    if (animateEnter && idx < 12 && !isNew) {
      row.style.setProperty('--stagger-idx', String(idx));
    }

    const main = document.createElement('label');
    main.className = 'monitor-video-main';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'monitor-video-check';
    cb.dataset.url = video.url;
    cb.checked = isChecked;

    const info = document.createElement('div');
    info.className = 'monitor-video-info';
    const titleRow = document.createElement('div');
    titleRow.className = 'monitor-video-title-row';
    if (isAllFeed && video._creatorAuthor) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'monitor-video-author-chip';
      chip.dataset.creatorUrl = video._creatorUrl || '';
      chip.textContent = video._creatorAuthor;
      chip.title = `切换到博主：${video._creatorAuthor}`;
      titleRow.appendChild(chip);
    }
    const title = document.createElement('span');
    title.className = 'monitor-video-title';
    title.textContent = video.title || video.id || video.url;
    title.title = video.title || video.id || video.url;
    titleRow.appendChild(title);
    if (isRecent) {
      const newBadge = document.createElement('span');
      newBadge.className = 'monitor-video-new-badge';
      newBadge.textContent = 'NEW';
      newBadge.title = '最近 3 天内新发布';
      titleRow.appendChild(newBadge);
    }
    if (doneTask) {
      const doneBadge = document.createElement('span');
      doneBadge.className = 'monitor-video-done-badge';
      doneBadge.textContent = doneTask.taskNumber ? `已完成 · #${doneTask.taskNumber}` : '已完成';
      doneBadge.title = '该视频已完成过任务，可点击右侧「查看任务」直接跳转';
      titleRow.appendChild(doneBadge);
    } else if (activeTask) {
      const actBadge = document.createElement('span');
      actBadge.className = 'monitor-video-active-badge';
      actBadge.textContent = activeTask.status === 'running'
        ? (activeTask.taskNumber ? `处理中 · #${activeTask.taskNumber}` : '处理中')
        : (activeTask.taskNumber ? `排队中 · #${activeTask.taskNumber}` : '排队中');
      actBadge.title = '已在任务队列中处理，点击右侧「查看进度」可跳转';
      titleRow.appendChild(actBadge);
    }
    const sub = document.createElement('span');
    sub.className = 'monitor-video-sub';
    const metaParts = [];
    if (video.publishedAt) {
      metaParts.push(`${formatRelativeMonitorTime(video.publishedAtMs || video.publishedAt)} (${formatMonitorTime(video.publishedAt)})`);
    }
    const videoPlat = detectMonitorPlatform(video.platform || video._creatorPlatform || video.url);
    const isFeedOnly = Boolean(video.isFeedOnly || videoPlat === 'github' || videoPlat === 'x');
    if (isFeedOnly && video.kind) metaParts.push(video.kind);
    const dur = isFeedOnly ? '' : formatDurationSec(video.duration);
    if (dur) metaParts.push(`时长 ${dur}`);
    if (isFeedOnly && video.summary) metaParts.push(String(video.summary).slice(0, 80));
    else metaParts.push(video.id || video.url);
    sub.textContent = metaParts.join(' · ');
    info.append(titleRow, sub);
    if (video.cover && /^https?:\/\//i.test(video.cover)) {
      const coverImg = document.createElement('img');
      coverImg.className = 'monitor-video-cover';
      coverImg.loading = 'lazy';
      coverImg.referrerPolicy = 'no-referrer';
      coverImg.alt = '';
      coverImg.src = video.cover;
      if (coverImg.complete && coverImg.naturalWidth > 0) coverImg.classList.add('is-loaded');
      coverImg.addEventListener('load', () => { coverImg.classList.add('is-loaded'); });
      coverImg.addEventListener('error', () => { coverImg.hidden = true; });
      main.append(cb, coverImg, info);
    } else if (isFeedOnly) {
      main.append(info);
    } else {
      main.append(cb, info);
    }

    const actions = document.createElement('div');
    actions.className = 'monitor-video-actions';
    if (isFeedOnly) {
      const readBtn = document.createElement('button');
      readBtn.type = 'button';
      readBtn.className = 'button secondary small monitor-feed-open-link';
      readBtn.dataset.openUrl = video.url;
      readBtn.title = '在浏览器中打开原文';
      readBtn.textContent = '查看原文 ↗';
      actions.appendChild(readBtn);
    } else {
      const openLinkBtn = document.createElement('button');
      openLinkBtn.type = 'button';
      openLinkBtn.className = 'monitor-video-open-link';
      openLinkBtn.dataset.openUrl = video.url;
      openLinkBtn.title = '在浏览器中打开原链接';
      openLinkBtn.setAttribute('aria-label', '打开原链接');
      openLinkBtn.textContent = '↗';
      actions.appendChild(openLinkBtn);
      if (doneTask || activeTask) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'button primary small monitor-video-jump';
        jumpBtn.textContent = doneTask ? '查看任务' : '查看进度';
        jumpBtn.dataset.task = taskKey(doneTask || activeTask);
        actions.appendChild(jumpBtn);
      }
      for (const [label, kind, cls] of [['+ 歌单', 'music-add', 'subtle'], ['仅下载', 'download', 'secondary'], ['转写', 'download-transcribe', 'primary'], ['AI 文章', 'download-transcribe-ai', 'accent']]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `button ${cls} small monitor-video-action`;
        btn.textContent = label;
        btn.dataset.url = video.url;
        btn.dataset.action = kind;
        actions.appendChild(btn);
      }
    }
    row.append(main, actions);
    frag.appendChild(row);
  });
  if (isCurrentLoading && monitorLoadingMode === 'more') {
    frag.appendChild(createSkeletonRows(3));
  }
  listEl.replaceChildren(frag);
  if (preserveScroll) listEl.scrollTop = prevScrollTop;
  updateSelectedVideoCount();
}

async function openCreatorVideos(url, { limit = 20, forceFetch = false, mode = '' } = {}) {
  const switching = selectedMonitorUrl !== url;
  selectedMonitorUrl = url;
  window.LumiV80UI?.syncMonitorCreatorTemplateSelect?.(url);
  if (switching) {
    selectedCreatorVideoUrls = new Set();
    monitorVideoKeyword = '';
    monitorNewlyAddedIds = new Set();
    if ($('#monitorVideoSearch')) $('#monitorVideoSearch').value = '';
  }
  if (url === MONITOR_ALL_FEED_KEY) {
    monitorLoadingUrl = '';
    monitorLoadingMode = '';
    renderMonitorCreatorList(latestMonitorState.targets || []);
    const allVideos = getAggregatedAllMonitorVideos(latestMonitorState.targets || []);
    renderCreatorVideos(getSelectedMonitorTarget(), allVideos, { preserveScroll: !switching, animateEnter: switching });
    return;
  }
  const target = (latestMonitorState.targets || []).find(t => t.url === url) || { url, author: url, videos: [] };
  const cachedVideos = Array.isArray(target.videos) ? target.videos : [];
  if (!forceFetch && cachedVideos.length > 0) {
    monitorLoadingUrl = '';
    monitorLoadingMode = '';
    renderMonitorCreatorList(latestMonitorState.targets || []);
    renderCreatorVideos(target, cachedVideos, { preserveScroll: !switching, animateEnter: switching });
    return;
  }
  const prevIds = new Set(cachedVideos.map(v => v.id).filter(Boolean));
  monitorLoadingUrl = url;
  monitorLoadingMode = mode || (cachedVideos.length === 0 ? 'initial' : (limit === 0 ? 'all' : 'refresh'));
  renderMonitorCreatorList(latestMonitorState.targets || []);
  renderCreatorVideos(target, cachedVideos, { preserveScroll: !switching });
  try {
    if (api().getMonitorVideos) {
      monitorLoadErrors.delete(url);
      const result = await api().getMonitorVideos({ url, limit });
      const fetched = Array.isArray(result?.videos) ? result.videos : [];
      monitorLoadingUrl = '';
      monitorLoadingMode = '';
      if (selectedMonitorUrl === url) {
        if (prevIds.size > 0) {
          monitorNewlyAddedIds = new Set(fetched.filter(v => v?.id && !prevIds.has(v.id)).map(v => v.id));
          if (monitorGlowTimer) clearTimeout(monitorGlowTimer);
          if (monitorNewlyAddedIds.size > 0) {
            monitorGlowTimer = setTimeout(() => { monitorNewlyAddedIds = new Set(); }, 1800);
          }
        }
        renderCreatorVideos({ url, author: result.author || target.author }, fetched, { preserveScroll: !switching, animateEnter: true });
        if (result?.warning) {
          settingsToast().show(result.warning);
        }
      }
      if (api().getMonitorStatus) renderMonitorState(await api().getMonitorStatus());
    }
  } catch (error) {
    monitorLoadingUrl = '';
    monitorLoadingMode = '';
    monitorLoadErrors.set(url, String(error?.message || error));
    renderCreatorVideos({ ...target, lastError: String(error?.message || error) }, cachedVideos, { preserveScroll: !switching });
    reportError(error, '加载博主视频列表');
  }
}

async function submitMonitorDownload(urls, action) {
  const list = [...new Set((urls || []).filter(Boolean))];
  if (!list.length) throw new Error('请先选择至少一个视频。');
  const mode = $('#monitorDownloadMode')?.value || 'audio';
  const creator = selectedMonitorUrl !== MONITOR_ALL_FEED_KEY
    ? (latestMonitorState.targets || []).find(t => t.url === selectedMonitorUrl)
    : null;
  const fallbackAuthor = String(creator?.author || '').trim();
  const monitorTitleHints = {};
  const monitorAuthorHints = {};
  for (const video of selectedCreatorVideos || []) {
    if (!video?.url || !list.includes(video.url)) continue;
    const title = String(video.title || '').trim();
    if (title && !/^BV[0-9A-Za-z]{10}$/.test(title)) {
      monitorTitleHints[video.url] = title;
      if (video.id) monitorTitleHints[video.id] = title;
    }
    const videoAuthor = String(video._creatorAuthor || fallbackAuthor || '').trim();
    if (videoAuthor) {
      monitorAuthorHints[video.url] = videoAuthor;
      if (video.id) monitorAuthorHints[video.id] = videoAuthor;
    }
  }
  const payload = { input: list.join('\n'), mode, config: { ...collectConfig(), monitorTitleHints, monitorAuthorHints } };
  if (action === 'download') await runTask(() => api().download(payload));
  else if (action === 'download-transcribe') await runTask(() => api().downloadTranscribe(payload));
  else await runTask(() => api().downloadTranscribeAi(payload));
  addLog({ type: 'success', message: `已提交 ${list.length} 个博主视频到任务队列。` });
}

let monitorCheckHideTimer = null;
let monitorWasChecking = false;

function syncMonitorCheckProgress(state = {}) {
  const wrap = $('#monitorCheckProgress');
  const fill = $('#monitorCheckProgressFill');
  const text = $('#monitorCheckProgressText');
  const btn = $('#checkMonitorNow');
  const checking = Boolean(state.checking);
  const total = Number(state.checkProgress?.total) || (Array.isArray(state.targets) ? state.targets.length : (Array.isArray(state.urls) ? state.urls.length : 0));
  const completed = Math.min(total, Number(state.checkProgress?.completed) || 0);

  if (btn) {
    btn.classList.toggle('is-busy', checking);
    btn.disabled = checking;
    btn.textContent = checking ? (total > 0 ? `检查中 ${completed}/${total}` : '检查中') : '立即检查';
  }
  if (!wrap || !fill || !text) return;

  if (checking) {
    monitorWasChecking = true;
    if (monitorCheckHideTimer) { clearTimeout(monitorCheckHideTimer); monitorCheckHideTimer = null; }
    wrap.hidden = false;
    wrap.classList.remove('is-fading');
    const pct = total > 0 ? Math.max(8, Math.min(96, Math.round((completed / total) * 100))) : 25;
    fill.style.width = `${pct}%`;
    text.textContent = total > 0 ? `正在检查 ${completed}/${total}` : '正在检查…';
  } else if (monitorWasChecking) {
    monitorWasChecking = false;
    wrap.hidden = false;
    wrap.classList.remove('is-fading');
    fill.style.width = '100%';
    text.textContent = total > 0 ? `检查完成 ${total}/${total}` : '检查完成';
    if (monitorCheckHideTimer) clearTimeout(monitorCheckHideTimer);
    monitorCheckHideTimer = setTimeout(() => {
      wrap.classList.add('is-fading');
      monitorCheckHideTimer = setTimeout(() => {
        wrap.hidden = true;
        wrap.classList.remove('is-fading');
        fill.style.width = '0%';
        monitorCheckHideTimer = null;
      }, 260);
    }, 650);
  }
}

function getWatchedMonitorUrlSet() {
  const set = new Set();
  for (const raw of [...(config.webMonitorUrls || []), ...(latestMonitorState.urls || [])]) {
    const clean = normalizeMonitorInputUrl(raw) || String(raw || '').trim();
    if (clean) set.add(clean.toLowerCase());
  }
  return set;
}

function renderMonitorCreatorList(targets = []) {
  const listEl = $('#monitorCreatorList');
  if (!listEl) return;
  const prevScrollTop = listEl.scrollTop;
  if ($('#monitorCreatorCount')) $('#monitorCreatorCount').textContent = String(targets.length);
  const frag = document.createDocumentFragment();
  if (!targets.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '尚未添加监控博主，点击上方「发现博主」或粘贴链接即可添加。';
    frag.appendChild(empty);
    listEl.replaceChildren(frag);
    return;
  }

  // Top pinned "All Feed" aggregate card when >= 2 creators
  if (targets.length >= 2) {
    const allCard = document.createElement('div');
    allCard.className = 'creator-card is-all-feed' + (selectedMonitorUrl === MONITOR_ALL_FEED_KEY ? ' selected' : '');
    allCard.dataset.url = MONITOR_ALL_FEED_KEY;
    const allHead = document.createElement('div');
    allHead.className = 'creator-card-head';
    const allWrap = document.createElement('div');
    allWrap.className = 'creator-name-wrap';
    const allTag = document.createElement('span');
    allTag.className = 'creator-platform-tag all';
    allTag.textContent = '聚合';
    const allName = document.createElement('div');
    allName.className = 'creator-name';
    allName.textContent = '全部动态（最新）';
    allWrap.append(allTag, allName);

    const allAgg = getAggregatedAllMonitorVideos(targets);
    const allRecent = allAgg.filter(isVideoRecent3Days).length;
    const allPill = document.createElement('span');
    allPill.className = 'creator-count-pill' + (allRecent > 0 ? ' has-new' : '');
    allPill.textContent = allRecent > 0 ? `近3天 ${allRecent}` : String(allAgg.length);
    allHead.append(allWrap, allPill);

    const allMeta = document.createElement('div');
    allMeta.className = 'creator-meta';
    allMeta.textContent = `${targets.length} 位博主按时间倒序汇总 · 共 ${allAgg.length} 条`;
    allCard.append(allHead, allMeta);
    frag.appendChild(allCard);
  }

  const creatorKw = String(monitorCreatorKeyword || '').trim().toLowerCase();
  const visibleTargets = targets.filter(t => {
    const plat = detectMonitorPlatform(t.platform || t.url);
    if (monitorCreatorPlatformFilter !== 'all' && plat !== monitorCreatorPlatformFilter) return false;
    if (!creatorKw) return true;
    return `${t.author || ''} ${t.url || ''}`.toLowerCase().includes(creatorKw);
  });

  if (!visibleTargets.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '没有匹配的博主。';
    frag.appendChild(empty);
  }

  for (const target of visibleTargets) {
    const card = document.createElement('div');
    card.className = 'creator-card' + (target.url === selectedMonitorUrl ? ' selected' : '');
    card.dataset.url = target.url;

    const head = document.createElement('div');
    head.className = 'creator-card-head';
    const nameWrap = document.createElement('div');
    nameWrap.className = 'creator-name-wrap';
    const plat = detectMonitorPlatform(target.platform || target.url);
    const platMeta = getPlatformTagMeta(plat);
    const tag = document.createElement('span');
    tag.className = 'creator-platform-tag' + (platMeta.cls ? ` ${platMeta.cls}` : '');
    tag.textContent = platMeta.label;
    const name = document.createElement('div');
    name.className = 'creator-name';
    name.textContent = target.author || target.url;
    name.title = target.author || target.url;
    nameWrap.append(tag, name);

    const videoList = Array.isArray(target.videos) ? target.videos : [];
    const videoCount = target.cachedVideoCount || videoList.length;
    const recentCnt = videoList.filter(isVideoRecent3Days).length;
    const hasErr = Boolean(target.lastError || monitorLoadErrors.get(target.url));
    const pill = document.createElement('span');
    pill.className = 'creator-count-pill' + (hasErr ? ' has-error' : (recentCnt > 0 ? ' has-new' : ''));
    pill.textContent = hasErr ? '异常' : (recentCnt > 0 ? `+${recentCnt}新` : String(videoCount));
    pill.title = hasErr ? String(target.lastError || monitorLoadErrors.get(target.url)) : `共缓存 ${videoCount} 条${recentCnt > 0 ? `，最近 3 天新更 ${recentCnt} 条` : ''}`;
    head.append(nameWrap, pill);

    const meta = document.createElement('div');
    meta.className = 'creator-meta' + (hasErr ? ' is-error' : '');
    meta.textContent = hasErr
      ? `异常：${target.lastError || monitorLoadErrors.get(target.url)}`
      : `${formatRelativeMonitorTime(target.lastCheckedAt)} · ${videoCount} 条`;
    meta.title = hasErr
      ? meta.textContent
      : `上次检查：${formatMonitorTime(target.lastCheckedAt)} · ${videoCount} 条`;

    const actions = document.createElement('div');
    actions.className = 'creator-card-actions';
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'button secondary small creator-refresh-btn';
    refreshBtn.dataset.url = target.url;
    refreshBtn.textContent = hasErr ? '重试' : '刷新';
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'button subtle small creator-remove-btn';
    removeBtn.dataset.url = target.url;
    removeBtn.textContent = '移除';
    actions.append(refreshBtn, removeBtn);

    card.append(head, meta, actions);
    frag.appendChild(card);
  }
  listEl.replaceChildren(frag);
  listEl.scrollTop = prevScrollTop;
}

function renderMonitorState(state = {}) {
  latestMonitorState = { ...latestMonitorState, ...state };
  syncMonitorCheckProgress(latestMonitorState);
  const targets = Array.isArray(state.targets) ? state.targets : [];
  const statusEl = $('#monitorStatus');
  if (statusEl) {
    const count = targets.length || (Array.isArray(state.urls) ? state.urls.length : 0);
    const prefix = state.checking ? '正在检查博主更新…' : (state.enabled ? `定时监控中（每 ${state.intervalMinutes || 20} 分钟 · ${count} 位博主）` : '定时监控已暂停');
    const summary = state.lastSummary ? ` · ${state.lastSummary}` : '';
    statusEl.textContent = prefix + summary;
  }
  if ($('#monitorError')) $('#monitorError').textContent = state.lastError || '';

  if (!targets.length) {
    selectedMonitorUrl = '';
    selectedCreatorVideos = [];
    renderMonitorCreatorList([]);
    renderCreatorVideos(null, []);
    syncDiscoverWatchedStates();
    return;
  }
  if (selectedMonitorUrl !== MONITOR_ALL_FEED_KEY && (!selectedMonitorUrl || !targets.some(t => t.url === selectedMonitorUrl))) {
    selectedMonitorUrl = targets.length >= 2 ? MONITOR_ALL_FEED_KEY : targets[0].url;
    selectedCreatorVideos = selectedMonitorUrl === MONITOR_ALL_FEED_KEY
      ? getAggregatedAllMonitorVideos(targets)
      : (Array.isArray(targets[0].videos) ? targets[0].videos : []);
  }
  renderMonitorCreatorList(targets);
  if (selectedMonitorUrl && !monitorLoadingUrl) {
    if (selectedMonitorUrl === MONITOR_ALL_FEED_KEY) {
      renderCreatorVideos(getSelectedMonitorTarget(), getAggregatedAllMonitorVideos(targets), { preserveScroll: true });
    } else {
      const current = targets.find(t => t.url === selectedMonitorUrl);
      if (current) {
        renderCreatorVideos(current, Array.isArray(current.videos) ? current.videos : [], { preserveScroll: true });
      }
    }
  }
  syncDiscoverWatchedStates();
}

function syncDiscoverWatchedStates() {
  const drawer = $('#monitorDiscoverDrawer');
  if (!drawer || drawer.hidden || !Array.isArray(discoverData.items)) return;
  const watched = getWatchedMonitorUrlSet();
  discoverData.items = discoverData.items.map(item => ({
    ...item,
    alreadyWatched: watched.has((normalizeMonitorInputUrl(item.url) || item.url || '').toLowerCase())
  }));
  renderDiscoverGridOnly();
}

function setDiscoverDrawerOpen(open) {
  const drawer = $('#monitorDiscoverDrawer');
  const btn = $('#toggleMonitorDiscover');
  if (!drawer) return;
  const next = Boolean(open);
  drawer.hidden = !next;
  if (btn) {
    btn.setAttribute('aria-expanded', String(next));
    btn.textContent = next ? '发现博主 ▴' : '发现博主 ▾';
  }
  if (next && !discoverInitialized) {
    discoverInitialized = true;
    safeAction(() => loadDiscoverRecommendations(), '加载博主推荐');
  } else if (next) {
    syncDiscoverWatchedStates();
  }
}

async function loadDiscoverRecommendations() {
  if (!api().getMonitorRecommendations) return;
  discoverLoading = true;
  renderDiscoverPanel();
  try {
    const res = await api().getMonitorRecommendations({
      platform: discoverPlatform,
      category: discoverCategory,
      query: ''
    });
    discoverData = {
      categories: Array.isArray(res?.categories) ? res.categories : [],
      items: Array.isArray(res?.items) ? res.items : [],
      liveCount: 0,
      warning: ''
    };
  } finally {
    discoverLoading = false;
    renderDiscoverPanel();
  }
}

async function runDiscoverSearch(rawKeyword) {
  const kw = String(rawKeyword ?? $('#discoverCreatorSearch')?.value ?? '').trim();
  discoverKeyword = kw;
  if ($('#discoverSearchClear')) $('#discoverSearchClear').hidden = !kw;
  if (!kw) {
    await loadDiscoverRecommendations();
    return;
  }
  if (!api().searchDiscoverCreators) {
    await loadDiscoverRecommendations();
    return;
  }
  discoverLoading = true;
  renderDiscoverPanel();
  try {
    const res = await api().searchDiscoverCreators({
      keyword: kw,
      platform: discoverPlatform
    });
    discoverData = {
      ...discoverData,
      items: Array.isArray(res?.items) ? res.items : [],
      liveCount: Number(res?.liveCount) || 0,
      warning: String(res?.warning || '')
    };
  } finally {
    discoverLoading = false;
    renderDiscoverPanel();
  }
}

function renderDiscoverPanel() {
  document.querySelectorAll('#discoverPlatformTabs .monitor-platform-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.discoverPlatform === discoverPlatform);
  });
  const catBar = $('#discoverCategoryBar');
  if (catBar) {
    const frag = document.createDocumentFragment();
    for (const cat of discoverData.categories || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'discover-cat-pill' + (!discoverKeyword && cat.id === discoverCategory ? ' active' : '');
      btn.dataset.category = cat.id;
      const label = document.createElement('span');
      label.textContent = cat.label;
      const cnt = document.createElement('span');
      cnt.className = 'discover-cat-count';
      cnt.textContent = String(cat.count ?? 0);
      btn.append(label, cnt);
      frag.appendChild(btn);
    }
    catBar.replaceChildren(frag);
  }
  const activeCat = (discoverData.categories || []).find(c => c.id === discoverCategory);
  if ($('#discoverSubtitle')) {
    if (discoverLoading) {
      $('#discoverSubtitle').textContent = discoverKeyword ? `正在检索「${discoverKeyword}」相关博主与播客…` : '正在加载精选博主推荐…';
    } else if (discoverKeyword) {
      $('#discoverSubtitle').textContent = discoverData.warning || `关键词「${discoverKeyword}」共找到 ${(discoverData.items || []).length} 位创作者${discoverData.liveCount ? `（含 ${discoverData.liveCount} 位 B 站实时结果）` : ''}`;
    } else {
      $('#discoverSubtitle').textContent = activeCat?.subtitle || '精选 B 站头部 UP 主与小宇宙高口碑播客，点击即可一键加入监控';
    }
  }
  renderDiscoverGridOnly();
}

function renderDiscoverGridOnly() {
  const grid = $('#discoverCreatorGrid');
  if (!grid) return;
  const items = Array.isArray(discoverData.items) ? discoverData.items : [];
  const unwatchedCount = items.filter(i => !i.alreadyWatched).length;
  if ($('#discoverCountHint')) {
    $('#discoverCountHint').textContent = discoverLoading ? '' : `共 ${items.length} 位 · 未监控 ${unwatchedCount} 位`;
  }
  if ($('#discoverAddCategoryBtn')) {
    const batchBtn = $('#discoverAddCategoryBtn');
    batchBtn.disabled = discoverLoading || unwatchedCount === 0;
    batchBtn.textContent = unwatchedCount > 0
      ? (discoverKeyword ? `一键监控结果 (+${Math.min(unwatchedCount, 6)})` : `一键监控本领域 (+${Math.min(unwatchedCount, 6)})`)
      : '本组已全部监控 ✓';
  }
  const frag = document.createDocumentFragment();
  if (discoverLoading) {
    const tip = document.createElement('div');
    tip.className = 'discover-empty';
    tip.textContent = '正在加载优质创作者列表…';
    frag.appendChild(tip);
    grid.replaceChildren(frag);
    return;
  }
  if (!items.length) {
    const tip = document.createElement('div');
    tip.className = 'discover-empty';
    tip.textContent = discoverData.warning || '当前筛选条件下没有找到匹配的博主，试试切换领域或换个关键词。';
    frag.appendChild(tip);
    grid.replaceChildren(frag);
    return;
  }
  for (const item of items) {
    const card = document.createElement('div');
    card.className = 'discover-creator-card' + (item.alreadyWatched ? ' is-watched' : '');

    const top = document.createElement('div');
    top.className = 'discover-card-top';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'discover-card-title-wrap';
    const pMeta = getPlatformTagMeta(detectMonitorPlatform(item.platform || item.url));
    const pTag = document.createElement('span');
    pTag.className = 'creator-platform-tag' + (pMeta.cls ? ` ${pMeta.cls}` : '');
    pTag.textContent = pMeta.label;
    const nameEl = document.createElement('span');
    nameEl.className = 'discover-card-name';
    nameEl.textContent = item.name || item.url;
    nameEl.title = item.name || item.url;
    titleWrap.append(pTag, nameEl);

    const tagsWrap = document.createElement('div');
    tagsWrap.className = 'discover-card-tags';
    for (const t of (item.tags || []).slice(0, 2)) {
      const chip = document.createElement('span');
      chip.className = 'discover-tag';
      chip.textContent = t;
      tagsWrap.appendChild(chip);
    }
    top.append(titleWrap, tagsWrap);

    const desc = document.createElement('div');
    desc.className = 'discover-card-desc';
    desc.textContent = item.tagline || item.url;
    desc.title = item.tagline || '';

    const footer = document.createElement('div');
    footer.className = 'discover-card-footer';
    const homeBtn = document.createElement('button');
    homeBtn.type = 'button';
    homeBtn.className = 'discover-home-link';
    homeBtn.dataset.homeUrl = item.url;
    homeBtn.textContent = '主页 ↗';
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'button ' + (item.alreadyWatched ? 'subtle is-added' : 'primary') + ' small discover-add-btn';
    addBtn.dataset.url = item.url;
    addBtn.dataset.name = item.name || '';
    addBtn.disabled = Boolean(item.alreadyWatched);
    addBtn.textContent = item.alreadyWatched ? '已监控 ✓' : '+ 监控';
    footer.append(homeBtn, addBtn);

    card.append(top, desc, footer);
    frag.appendChild(card);
  }
  grid.replaceChildren(frag);
}

async function addMonitorUrlsBatch(urls = [], { openFirst = true, label = '' } = {}) {
  const cleanList = [...new Set(urls.map(u => normalizeMonitorInputUrl(u) || String(u || '').trim()).filter(Boolean))];
  if (!cleanList.length) return 0;
  const current = Array.isArray(config.webMonitorUrls)
    ? config.webMonitorUrls.map(u => normalizeMonitorInputUrl(u) || u).filter(Boolean)
    : [];
  const added = [];
  for (const url of cleanList) {
    if (!current.includes(url)) {
      current.push(url);
      added.push(url);
    }
  }
  if (!added.length) {
    settingsToast().show('所选博主已在监控列表中');
    if (openFirst) await openCreatorVideos(cleanList[0], { limit: 20, forceFetch: false });
    return 0;
  }
  config.webMonitorUrls = [...new Set(current)];
  fillConfig(await api().saveConfig(collectConfig()));
  if (api().getMonitorStatus) renderMonitorState(await api().getMonitorStatus());
  settingsToast().show(label ? `已添加监控：${label}` : `已新增 ${added.length} 位监控博主`);
  if (openFirst && added.length === 1) {
    await openCreatorVideos(added[0], { limit: 20, forceFetch: true });
  } else if (added.length > 1 && api().checkMonitorNow) {
    safeAction(() => api().checkMonitorNow().then(renderMonitorState), '拉取新博主基线');
  }
  return added.length;
}

$('#toggleMonitorDiscover')?.addEventListener('click', () => {
  const drawer = $('#monitorDiscoverDrawer');
  setDiscoverDrawerOpen(drawer ? drawer.hidden : true);
});
$('#closeMonitorDiscover')?.addEventListener('click', () => setDiscoverDrawerOpen(false));

$('#discoverPlatformTabs')?.addEventListener('click', event => {
  const btn = event.target.closest('.monitor-platform-pill');
  if (!btn) return;
  discoverPlatform = btn.dataset.discoverPlatform || 'all';
  safeAction(() => discoverKeyword ? runDiscoverSearch(discoverKeyword) : loadDiscoverRecommendations(), '切换推荐平台');
});

$('#discoverCategoryBar')?.addEventListener('click', event => {
  const btn = event.target.closest('.discover-cat-pill');
  if (!btn) return;
  discoverCategory = btn.dataset.category || 'all';
  discoverKeyword = '';
  if ($('#discoverCreatorSearch')) $('#discoverCreatorSearch').value = '';
  if ($('#discoverSearchClear')) $('#discoverSearchClear').hidden = true;
  safeAction(() => loadDiscoverRecommendations(), '切换推荐领域');
});

$('#discoverSearchBtn')?.addEventListener('click', () => safeAction(() => runDiscoverSearch(), '搜索推荐博主'));
$('#discoverCreatorSearch')?.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    safeAction(() => runDiscoverSearch(), '搜索推荐博主');
  }
});
$('#discoverSearchClear')?.addEventListener('click', () => {
  if ($('#discoverCreatorSearch')) $('#discoverCreatorSearch').value = '';
  discoverKeyword = '';
  if ($('#discoverSearchClear')) $('#discoverSearchClear').hidden = true;
  safeAction(() => loadDiscoverRecommendations(), '重置博主推荐');
});

$('#discoverAddCategoryBtn')?.addEventListener('click', () => safeAction(async () => {
  const unwatched = (discoverData.items || []).filter(i => !i.alreadyWatched).slice(0, 6);
  if (!unwatched.length) return;
  await addMonitorUrlsBatch(unwatched.map(i => i.url), { openFirst: false });
}, '批量添加推荐博主'));

$('#discoverCreatorGrid')?.addEventListener('click', event => {
  const homeBtn = event.target.closest('.discover-home-link');
  if (homeBtn?.dataset.homeUrl) {
    window.open(homeBtn.dataset.homeUrl, '_blank', 'noopener');
    return;
  }
  const addBtn = event.target.closest('.discover-add-btn');
  if (!addBtn || addBtn.disabled) return;
  const targetUrl = addBtn.dataset.url;
  const targetName = addBtn.dataset.name || '';
  if (!targetUrl) return;
  addBtn.disabled = true;
  addBtn.textContent = '添加中…';
  safeAction(async () => {
    try {
      await addMonitorUrlsBatch([targetUrl], { openFirst: true, label: targetName });
    } catch (err) {
      addBtn.disabled = false;
      addBtn.textContent = '+ 监控';
      throw err;
    }
  }, '一键监控推荐博主');
});

$('#monitorPlatformFilter')?.addEventListener('click', event => {
  const btn = event.target.closest('.monitor-platform-pill');
  if (!btn) return;
  monitorCreatorPlatformFilter = btn.dataset.creatorPlatform || 'all';
  document.querySelectorAll('#monitorPlatformFilter .monitor-platform-pill').forEach(el => {
    el.classList.toggle('active', el.dataset.creatorPlatform === monitorCreatorPlatformFilter);
  });
  renderMonitorCreatorList(latestMonitorState.targets || []);
});

$('#saveMonitorSettings')?.addEventListener('click', () => safeAction(async () => {
  fillConfig(await api().saveConfig(collectConfig()));
  if (api().getMonitorStatus) renderMonitorState(await api().getMonitorStatus());
  settingsToast().show('监控设置已保存');
}, '保存监控设置'));

$('#checkMonitorNow')?.addEventListener('click', () => safeAction(async () => {
  const total = (latestMonitorState.targets || latestMonitorState.urls || []).length;
  syncMonitorCheckProgress({ ...latestMonitorState, checking: true, checkProgress: { completed: 0, total } });
  try {
    fillConfig(await api().saveConfig(collectConfig()));
    if (api().checkMonitorNow) renderMonitorState(await api().checkMonitorNow());
  } catch (err) {
    syncMonitorCheckProgress({ ...latestMonitorState, checking: false });
    throw err;
  }
}, '检查博主更新'));

$('#toggleMonitorSettings')?.addEventListener('click', () => {
  const drawer = $('#monitorSettingsDrawer');
  const btn = $('#toggleMonitorSettings');
  if (!drawer) return;
  drawer.hidden = !drawer.hidden;
  if (btn) {
    btn.setAttribute('aria-expanded', String(!drawer.hidden));
    btn.textContent = drawer.hidden ? '监控设置 ▾' : '监控设置 ▴';
  }
});

$('#newMonitorUrl')?.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('#addMonitorCreator')?.click();
  }
});

$('#addMonitorCreator')?.addEventListener('click', () => safeAction(async () => {
  const input = $('#newMonitorUrl');
  const rawValue = String(input?.value || '').trim();
  if (!rawValue) throw new Error('请输入有效的 B 站主页/视频链接、纯数字 UID 或小宇宙播客/单集链接。');
  const addBtn = $('#addMonitorCreator');
  if (addBtn) { addBtn.disabled = true; addBtn.classList.add('is-busy'); }
  try {
    let resolvedItems = [];
    if (api().resolveMonitorCreator) {
      const res = await api().resolveMonitorCreator({ input: rawValue });
      resolvedItems = Array.isArray(res?.items) ? res.items : [];
    }
    const urls = resolvedItems.length
      ? resolvedItems.map(i => i.url)
      : [normalizeMonitorInputUrl(rawValue)].filter(Boolean);
    if (!urls.length) throw new Error('未能识别有效链接，请粘贴 B 站主页/视频链接、纯数字 UID 或小宇宙播客/单集链接。');
    if (input) input.value = '';
    const firstAuthor = resolvedItems.length === 1 && resolvedItems[0].author ? resolvedItems[0].author : '';
    await addMonitorUrlsBatch(urls, { openFirst: true, label: firstAuthor });
  } finally {
    if (addBtn) { addBtn.disabled = false; addBtn.classList.remove('is-busy'); }
  }
}, '添加监控博主'));

$('#monitorCreatorSearch')?.addEventListener('input', event => {
  monitorCreatorKeyword = String(event.target.value || '');
  clearTimeout(monitorCreatorSearchTimer);
  monitorCreatorSearchTimer = setTimeout(() => {
    renderMonitorCreatorList(latestMonitorState.targets || []);
  }, 110);
});

let pendingRemoveMonitorUrl = '';

function openRemoveMonitorConfirm(targetUrl) {
  const target = (latestMonitorState.targets || []).find(t => t.url === targetUrl);
  const label = target?.author ? `${target.author}（${targetUrl}）` : targetUrl;
  const dialog = $('#monitorRemoveDialog');
  if (dialog && typeof dialog.showModal === 'function') {
    pendingRemoveMonitorUrl = targetUrl;
    if ($('#monitorRemoveSubject')) $('#monitorRemoveSubject').textContent = label;
    dialog.showModal();
    $('#monitorRemoveCancel')?.focus();
    return;
  }
  if (typeof window.confirm === 'function' && !window.confirm(`确认移除监控博主：${label}？\n已创建的任务记录和本地文件将保留。`)) return;
  executeRemoveMonitorCreator(targetUrl);
}

async function executeRemoveMonitorCreator(targetUrl) {
  if (!targetUrl) return;
  config.webMonitorUrls = (config.webMonitorUrls || []).filter(u => (normalizeMonitorInputUrl(u) || u) !== targetUrl && u !== targetUrl);
  monitorLoadErrors.delete(targetUrl);
  if (selectedMonitorUrl === targetUrl) {
    selectedMonitorUrl = '';
    selectedCreatorVideos = [];
  }
  fillConfig(await api().saveConfig(collectConfig()));
  if (api().getMonitorStatus) renderMonitorState(await api().getMonitorStatus());
  settingsToast().show('已移除监控博主');
}

$('#monitorRemoveCancel')?.addEventListener('click', () => {
  pendingRemoveMonitorUrl = '';
  $('#monitorRemoveDialog')?.close();
});
$('#monitorRemoveDialog')?.addEventListener('cancel', () => {
  pendingRemoveMonitorUrl = '';
});
$('#monitorRemoveConfirm')?.addEventListener('click', () => {
  const targetUrl = pendingRemoveMonitorUrl;
  pendingRemoveMonitorUrl = '';
  $('#monitorRemoveDialog')?.close();
  if (targetUrl) safeAction(() => executeRemoveMonitorCreator(targetUrl), '移除监控博主');
});

$('#monitorCreatorList')?.addEventListener('click', event => {
  const refreshBtn = event.target.closest('.creator-refresh-btn');
  if (refreshBtn) {
    event.stopPropagation();
    const targetUrl = refreshBtn.dataset.url;
    if (targetUrl) safeAction(() => openCreatorVideos(targetUrl, { limit: 20, forceFetch: true }), '刷新博主视频');
    return;
  }
  const removeBtn = event.target.closest('.creator-remove-btn');
  if (removeBtn) {
    event.stopPropagation();
    const targetUrl = removeBtn.dataset.url;
    if (targetUrl) openRemoveMonitorConfirm(targetUrl);
    return;
  }
  const card = event.target.closest('.creator-card');
  const url = card?.dataset.url;
  if (url) safeAction(() => openCreatorVideos(url, { limit: 20, forceFetch: false }), '打开博主视频列表');
});

$('#openCreatorHome')?.addEventListener('click', () => {
  if (selectedMonitorUrl && selectedMonitorUrl !== MONITOR_ALL_FEED_KEY) window.open(selectedMonitorUrl, '_blank', 'noopener');
});

$('#openCreatorMarkdown')?.addEventListener('click', () => {
  const p = $('#openCreatorMarkdown')?.dataset.path;
  if (p) safeAction(() => api().openPath(p), '打开博主动态合集 MD');
});

document.querySelectorAll('.monitor-status-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    monitorVideoStatusFilter = tab.dataset.filter || 'all';
    renderCreatorVideos(getSelectedMonitorTarget(), selectedCreatorVideos);
  });
});

$('#refreshCreatorVideos')?.addEventListener('click', () => {
  if (selectedMonitorUrl === MONITOR_ALL_FEED_KEY) {
    $('#checkMonitorNow')?.click();
  } else if (selectedMonitorUrl) {
    safeAction(() => openCreatorVideos(selectedMonitorUrl, { limit: 20, forceFetch: true, mode: 'refresh' }), '刷新博主最新视频');
  }
});
$('#loadMoreCreatorVideos')?.addEventListener('click', () => {
  if (selectedMonitorUrl && selectedMonitorUrl !== MONITOR_ALL_FEED_KEY) {
    const nextLimit = Math.max(40, (selectedCreatorVideos?.length || 0) + 20);
    safeAction(() => openCreatorVideos(selectedMonitorUrl, { limit: nextLimit, forceFetch: true, mode: 'more' }), '加载更多博主视频');
  }
});
$('#loadAllCreatorVideos')?.addEventListener('click', () => {
  if (selectedMonitorUrl && selectedMonitorUrl !== MONITOR_ALL_FEED_KEY) {
    safeAction(() => openCreatorVideos(selectedMonitorUrl, { limit: 0, forceFetch: true, mode: 'all' }), '加载博主全部视频');
  }
});
$('#closeCreatorVideos')?.addEventListener('click', () => {
  selectedMonitorUrl = '';
  selectedCreatorVideos = [];
  if ($('#monitorVideoPanel')) $('#monitorVideoPanel').hidden = true;
  renderMonitorState(latestMonitorState);
});
$('#selectAllCreatorVideos')?.addEventListener('change', event => {
  const checked = !!event.target.checked;
  document.querySelectorAll('.monitor-video-check').forEach(cb => {
    cb.checked = checked;
    if (checked) selectedCreatorVideoUrls.add(cb.dataset.url);
    else selectedCreatorVideoUrls.delete(cb.dataset.url);
  });
  updateSelectedVideoCount();
});
$('#clearSelectedCreatorVideos')?.addEventListener('click', () => {
  selectedCreatorVideoUrls.clear();
  document.querySelectorAll('.monitor-video-check').forEach(cb => { cb.checked = false; });
  updateSelectedVideoCount();
});
$('#monitorVideoSearch')?.addEventListener('input', event => {
  monitorVideoKeyword = String(event.target.value || '');
  clearTimeout(monitorVideoSearchTimer);
  monitorVideoSearchTimer = setTimeout(() => {
    renderCreatorVideos(getSelectedMonitorTarget(), selectedCreatorVideos);
  }, 110);
});
$('#monitorVideoList')?.addEventListener('change', event => {
  const cb = event.target.closest('.monitor-video-check');
  if (!cb) return;
  if (cb.checked) selectedCreatorVideoUrls.add(cb.dataset.url);
  else selectedCreatorVideoUrls.delete(cb.dataset.url);
  updateSelectedVideoCount();
});
$('#monitorVideoList')?.addEventListener('click', event => {
  const authorChip = event.target.closest('.monitor-video-author-chip');
  if (authorChip?.dataset.creatorUrl) {
    event.preventDefault();
    event.stopPropagation();
    safeAction(() => openCreatorVideos(authorChip.dataset.creatorUrl, { limit: 20, forceFetch: false }), '切换到博主');
    return;
  }
  const openLinkBtn = event.target.closest('.monitor-video-open-link, .monitor-feed-open-link');
  if (openLinkBtn?.dataset.openUrl) {
    event.preventDefault();
    event.stopPropagation();
    window.open(openLinkBtn.dataset.openUrl, '_blank', 'noopener');
    return;
  }
  const retryBtn = event.target.closest('.monitor-retry-load');
  if (retryBtn && selectedMonitorUrl && selectedMonitorUrl !== MONITOR_ALL_FEED_KEY) {
    event.preventDefault();
    safeAction(() => openCreatorVideos(selectedMonitorUrl, { limit: 20, forceFetch: true }), '重试加载博主视频');
    return;
  }
  const jumpBtn = event.target.closest('.monitor-video-jump');
  if (jumpBtn) {
    event.preventDefault();
    jumpToTask(jumpBtn.dataset.task);
    return;
  }
  const btn = event.target.closest('.monitor-video-action');
  if (!btn || btn.disabled) return;
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '提交中…';
  safeAction(async () => {
    try {
      if (btn.dataset.action === 'music-add') {
        const video = (selectedCreatorVideos || []).find(v => v.url === btn.dataset.url) || { url: btn.dataset.url };
        const creator = selectedMonitorUrl !== MONITOR_ALL_FEED_KEY
          ? (latestMonitorState.targets || []).find(t => t.url === selectedMonitorUrl)
          : null;
        await window.LumiMusicUI?.addFromMonitor({ ...video, author: video._creatorAuthor || creator?.author || '' });
        btn.textContent = '已加歌单 ✓';
      } else {
        await submitMonitorDownload([btn.dataset.url], btn.dataset.action);
        btn.textContent = '已入队 ✓';
      }
      setTimeout(() => { btn.textContent = originalText; btn.disabled = false; }, 1600);
    } catch (error) {
      btn.textContent = originalText;
      btn.disabled = false;
      throw error;
    }
  }, '下载博主视频');
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    const discover = $('#monitorDiscoverDrawer');
    if (discover && !discover.hidden) setDiscoverDrawerOpen(false);
  }
});
for (const [btnId, action] of [['batchDownloadOnly', 'download'], ['batchDownloadTranscribe', 'download-transcribe'], ['batchDownloadTranscribeAi', 'download-transcribe-ai']]) {
  $('#' + btnId)?.addEventListener('click', () => safeAction(async () => {
    const urls = [...selectedCreatorVideoUrls];
    await submitMonitorDownload(urls, action);
  }, '批量下载博主视频'));
}

function renderFeishuState(state = {}) {
  const labels = {listening:'已连接 · 正在监听本人私聊',connecting:'连接中',reconnecting:'断线重连中',stopped:'已停止接收链接',error:'连接失败'};
  if ($('#feishuStatus')) $('#feishuStatus').textContent = labels[state.connection] || '等待连接';
  if ($('#feishuBotName')) $('#feishuBotName').textContent = state.appName || '读取本机 lark-cli 机器人';
  if ($('#feishuError')) $('#feishuError').textContent = state.lastError || '';
  if ($('#feishuIntervalStatus')) $('#feishuIntervalStatus').textContent = `当前生效：每 ${window.LumiFeishuProgress.normalizeProgressInterval(state.intervalSeconds)} 秒同步进度。`;
  if ($('#feishuOwner')) $('#feishuOwner').textContent = state.ownerOpenId ? `默认仅接收当前 CLI 登录账号的私聊：${state.ownerOpenId}` : '默认仅接收当前 CLI 登录账号的私聊，不处理群聊和其他人消息。';
}

$('#startFeishu')?.addEventListener('click', () => safeAction(async () => {
  if ($('#feishuEnabled')) $('#feishuEnabled').checked = true;
  fillConfig(await api().saveConfig(collectConfig()));
  renderFeishuState(await api().startFeishu());
}, '连接飞书'));
$('#stopFeishu')?.addEventListener('click', () => safeAction(async () => {
  const stopped=await api().stopFeishu();
  renderFeishuState(stopped);
  if ($('#feishuEnabled')) $('#feishuEnabled').checked = false;
  // Reception can always be stopped, even when another setting contains an
  // invalid unsaved edit. Preserve those drafts and save just the stop flag.
  config = { ...config, ...await api().saveConfig({ ...config, feishuEnabled:false }) };
  window.LumiUX?.patchSaved('#feishuEnabled');
}, '停止接收飞书链接'));

function addLog(entry = {}) {
  if(/LUMI-STATE-RECOVERED|LUMI-STATE-BACKUP/.test(entry.message||'')&&$('#appNotice')){$('#appNotice').textContent=String(entry.message).split(/\r?\n/)[0];$('#appNotice').hidden=false;}
  if (appendTaskLog(entry)) {
    scheduleTaskRender(latestTasks);
    return;
  }
  const log = $('#log');
  if (!log) return;
  const line = document.createElement('div');
  line.className = `log-line ${entry.type || 'info'}`;
  const time = document.createElement('small');
  time.textContent = entry.time || nowText();
  line.append(time, document.createTextNode(String(entry.message || '')));
  log.prepend(line);
  while (log.children.length > MAX_LOG_LINES) log.lastElementChild?.remove();
}

function reportError(error, action = '任务') {
  const message = error?.message || String(error || '未知错误');
  if(/LUMI-STATE-CORRUPT/.test(message))window.LumiSubmission?.lockStorage();
  if(/LUMI-STATE-/.test(message)&&$('#appNotice')){$('#appNotice').textContent=String(message).split(/\r?\n/)[0];$('#appNotice').hidden=false;$('#appNotice').classList.add('error');}
  addLog({ type: 'error', message: `${action}失败：${message}` });
  if(document.body.dataset.page==='settings')window.LumiSettingsUI?.feedback(`${action}失败：${message}`,true);
}

function setUiBusy(busy) {
  taskBusy = !!busy;
  // Running work never locks task submission, configuration, or published files.
  if ($('#resetRuntime')) $('#resetRuntime').disabled = taskBusy;
}

async function safeAction(action, label) {
  try {
    return await action();
  } catch (error) {
    reportError(error, label);
    return null;
  }
}

async function runTask(action, options={}) {
  const key=options.taskId?'retry:'+options.taskId:'submit';
  return actionGate.run(key,async()=>{
    const submitting=!options.taskId;
    if(submitting)window.LumiUX?.submissionBusy(true);else window.LumiUX?.retryBusy(options.taskId,true);
    try {
      if(options.source&&window.LumiSubmission?.pending())throw Error('[LUMI-REQUEST-UNCERTAIN] 上次提交正在自动核对，无需手动确认。');
      if(options.source==='links'&&!String($('#linkInput')?.value||'').trim())throw new Error('请先输入至少一个视频或播客链接。');
      if(options.source==='media'&&!selectedFiles.length)throw new Error('请先选择音视频文件。');
      if(options.source==='markdown'&&!selectedMdFiles.length)throw new Error('请先选择原文 MD 文件。');
      if(options.source)currentSubmissionRequestId=window.LumiSubmission?.begin();
      const result=await action();
      if(options.source)window.LumiSubmission?.clear();
      if(result?.taskIds?.length){const message=`已加入 ${result.taskIds.length} 个任务。`;if($('#submissionStatus'))$('#submissionStatus').textContent=message;window.LumiUX?.showSubmission(message);addLog({type:'success',message});}
      activePanel('tasks');await safeAction(refreshTasks,'刷新任务状态');return result;
    }catch(error){if(options.source&&/LUMI-REQUEST-UNCERTAIN/.test(error?.message||'')){window.LumiUX?.showSubmission('正在自动核对提交结果，无需手动确认；未重复发送。');window.LumiSubmission?.recover();return null;}if(options.source)window.LumiSubmission?.clear();const message=`提交失败：${error?.message||String(error)}`;if($('#submissionStatus'))$('#submissionStatus').textContent=message;window.LumiUX?.showSubmission(message,true);reportError(error);return null;
    }finally{if(submitting)window.LumiUX?.submissionBusy(!!window.LumiSubmission?.pending()||!!window.LumiSubmission?.blocked());else window.LumiUX?.retryBusy(options.taskId,false);}
  });
}
async function saveCurrentSettings(){
 if(settingsSaving)return false;settingsSaving=true;
 try{const next=collectConfig();window.LumiUX?.setSaving(true);window.LumiSettingsUI?.feedback('');await window.LumiSettingsToast.saveSettings({save:()=>api().saveConfig(next),apply:fillConfig,toast:settingsToast()});window.LumiSettingsUI?.feedback('设置已保存。');addLog({type:'success',message:'设置已保存。'});return true;}
 catch(error){reportError(error,'保存设置');return false;}
 finally{settingsSaving=false;window.LumiUX?.setSaving(false);}
}

function fileNames(files) {
  const list = Array.isArray(files) ? files : [];
  return list.map(file => String(file).split(/[\\/]/).pop()).filter(Boolean).join('\n');
}

function updateProgress(progress = {}) {
  const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
  if ($('#progressBar')) $('#progressBar').style.width = `${percent}%`;
  if ($('#progressText')) $('#progressText').textContent = `${Math.round(percent)}%`;
  if ($('#progressLabel')) $('#progressLabel').textContent = progress.label || (percent ? '任务进行中' : '等待任务开始');
}

function setTopRunning(running) {
  $('#statusDot')?.classList.toggle('running', !!running);
  if ($('#statusText')) $('#statusText').textContent = running ? '运行中' : '空闲';
  const stopTask = $('#stopTask');
  if (stopTask) stopTask.hidden = !running;
  if (!running) activeTaskId = null;
}

function syncHeadless(value) {
  if ($('#headless')) $('#headless').checked = !!value;
  document.querySelectorAll('.headlessMirror').forEach(input => { input.checked = !!value; });
}

function syncDeepSeekHeadless(value) {
  if ($('#deepSeekHeadless')) $('#deepSeekHeadless').checked = !!value;
  document.querySelectorAll('.deepSeekHeadlessMirror').forEach(input => { input.checked = !!value; });
}

function toggleApiSettings() {
  const modeRow=$('#deepSeekThinkingMode')?.closest('.setting-row');
  if(modeRow)modeRow.hidden=$('#aiProvider')?.value!=='deepseek';
  const gemini=$('#aiProvider')?.value==='gemini';
  if ($('#geminiSettings')) $('#geminiSettings').style.display = gemini ? '' : 'none';
  if ($('#geminiBrowserSettings')) $('#geminiBrowserSettings').style.display = gemini ? '' : 'none';
  if ($('#geminiHint')) $('#geminiHint').style.display = gemini ? '' : 'none';
  if ($('#apiSettings')) $('#apiSettings').style.display = $('#aiProvider')?.value === 'api' ? '' : 'none';
}

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function escapeAttr(text) {
  return escapeHtml(text).replace(/`/g, '&#96;');
}

function statusText(status) {
  return ({ queued: '等待中', running: '运行中', success: '完成', failed: '失败', stopped: '已停止', pending: '等待中' })[status] || '等待中';
}

function isRenderableTask(task) { return taskView.isRenderableTask(task); }
function normalizeTaskSnapshot(snapshot = {}) { return taskView.normalizeTaskSnapshot(snapshot); }
function taskKey(task) { return taskView.taskKey(task); }

function appendTaskLog(entry = {}) {
  const key = String(entry.taskId || entry.task?.id || (latestTasks.active.length === 1 ? taskKey(latestTasks.active[0]) : '') || '').trim();
  if (!key) return false;
  const list = taskLogs.get(key) || [];
  list.unshift({
    time: entry.time || nowText(),
    type: entry.type || 'info',
    message: String(entry.message ?? entry.text ?? ''),
  });
  taskLogs.set(key, list.slice(0, MAX_TASK_LOG_LINES));
  taskLogVersions.set(key,(taskLogVersions.get(key)||0)+1);
  return true;
}

function renderTaskLogs(task) {
  const key = taskKey(task);
  const logCount=Math.max(Number(task.logCount)||0,taskLogs.get(key)?.length||0,task.logs?.length||0);
  if (!logCount) return '';
  const exportBtn = key ? `<button class="button secondary export-log" data-task="${escapeAttr(key)}">导出日志</button>` : '';
  return `<details class="task-log" data-task="${escapeAttr(key)}"><summary>进度日志（${logCount}）${exportBtn}</summary><div class="task-log-list"></div></details>`;
}

async function ensureTaskLogs(key){
 if(loadedTaskLogs.has(key))return;
 if(loadingTaskLogs.has(key))return loadingTaskLogs.get(key);
 const task=latestTasks.tasks.find(t=>taskKey(t)===key);
 const operation=(async()=>{
  const response=api().getTaskLogs?await api().getTaskLogs(key):{logs:task?.logs||[]};
  if(!latestTasks.tasks.some(t=>taskKey(t)===key))return; // A deleted card's late read must not repopulate its cache.
  // Events received during the read must not disappear behind an older response.
  const combined=[...(taskLogs.get(key)||[]),...(response.logs||[]).slice().reverse()];
  const seen=new Set();const logs=combined.filter(e=>{const id=JSON.stringify([e.time,e.type,e.message||e.text]);if(seen.has(id))return false;seen.add(id);return true;}).sort((a,b)=>(Date.parse(b.time)||0)-(Date.parse(a.time)||0)).slice(0,MAX_TASK_LOG_LINES);
  taskLogs.set(key,logs);loadedTaskLogs.add(key);taskLogVersions.set(key,(taskLogVersions.get(key)||0)+1);
 })().finally(()=>loadingTaskLogs.delete(key));
 loadingTaskLogs.set(key,operation);return operation;
}
function updateOpenTaskLogs(){
 for(const details of document.querySelectorAll('#taskList details.task-log[open]')){
  const key=details.dataset.task,box=details.querySelector('.task-log-list');if(!box||!loadedTaskLogs.has(key))continue;
  const version=String(taskLogVersions.get(key)||0);if(box.dataset.version===version)continue;
  box.innerHTML=(taskLogs.get(key)||[]).map(e=>`<div class="task-log-line ${escapeAttr(e.type||'info')}"><small>${escapeHtml(e.time||'')}</small><span>${escapeHtml(e.message||e.text||'')}</span></div>`).join('');box.dataset.version=version;
 }
}
document.addEventListener('toggle',event=>{
 const details=event.target;if(!details?.matches?.('details.task-log')||!details.open)return;
 safeAction(async()=>{const box=details.querySelector('.task-log-list');if(!loadedTaskLogs.has(details.dataset.task)&&box)box.textContent='正在读取日志…';await ensureTaskLogs(details.dataset.task);updateOpenTaskLogs();},'读取任务日志');
},true);

async function exportTaskLogsToFile(key) {
  await ensureTaskLogs(key);
  const list = taskLogs.get(key) || [];
  const header = `lumi助手 任务日志导出\n任务ID: ${key}\n导出时间: ${new Date().toLocaleString()}\n日志条数: ${list.length}\n\n`;
  const body = list.map(e => `[${e.time || ''}] [${e.type || 'info'}] ${e.message || ''}`).join('\n');
  const blob = new Blob([header + body], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `task-${key}-logs.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
window.exportTaskLogsToFile = exportTaskLogsToFile;
function taskFolderTarget(task, paths = []) {
  if (paths.length) return paths[0];
  if (task?.outputDir && !/[\\\/]\.lumi-state-v3[\\\/]pending[\\\/]/i.test(task.outputDir)) return task.outputDir;
  return '';
}

function updateSelectedTaskSummary() {
  const existingKeys = new Set((latestTasks.tasks || []).map(taskKey));
  for (const id of [...selectedTaskIds]) {
    if (!existingKeys.has(id)) selectedTaskIds.delete(id);
  }
  if ($('#selectedTaskCount')) $('#selectedTaskCount').textContent = `已选 ${selectedTaskIds.size} 个`;
  const selectAll = $('#selectAllTasks');
  if (selectAll) {
    const visibleChecks = [...document.querySelectorAll('#taskList .task-select-check')];
    selectAll.checked = visibleChecks.length > 0 && visibleChecks.every(cb => cb.checked);
  }
}

function renderTaskCard(task, current = false) {
  if (!task) return '';
  const progress = task.status === 'success' ? 100 : Math.max(0, Math.min(100, Number(task.progress) || 0));
  const key = taskKey(task);
  const paths = taskView.outputPaths(task);
  const folderTarget = taskFolderTarget(task, paths);
  const inactive=!taskView.isActive(task);
  const checked = key && selectedTaskIds.has(key);
  const menu=key?`<details class="task-more"><summary aria-label="更多任务操作" title="更多操作">⋯</summary><div class="task-menu"><button type="button" class="task-rerun-ai" data-task="${escapeAttr(key)}" ${task.canRerunAi?'':'disabled'} title="${task.canRerunAi?'创建新任务和新文章，旧文件保留':'需原任务结束且已有可用原文或视频'}">重新执行 AI</button><button type="button" class="task-delete" data-task="${escapeAttr(key)}" ${inactive?'':'disabled'} title="${inactive?'只删除任务记录，磁盘文件保留':'请先停止任务并等待收尾'}">删除任务</button></div></details>`:'';
  const outputs = paths.map(file => `<button class="button secondary output-open" data-path="${escapeAttr(file)}" title="点击直接打开：${escapeAttr(file)}">${escapeHtml(String(file).split(/[\\/]/).pop())}</button>`).join('');
  const folderBtn = folderTarget ? `<button type="button" class="button subtle small output-open-folder" data-folder="${escapeAttr(folderTarget)}" title="打开该任务所在文件夹">打开对应文件夹</button>` : '';
  const stop = taskView.isActive(task) && key ? `<button class="button danger task-stop" data-task="${escapeAttr(key)}">${task.status === 'running' ? '停止此任务' : '取消排队'}</button>` : '';
  const retry = ['failed', 'stopped'].includes(task.status) && key
    ? `<div class="recovery-box"><p>${escapeHtml(window.LumiInteraction.recoveryHint(task).split('；')[0])}</p><button class="button primary retry-task" data-task="${escapeAttr(key)}" ${actionGate.has('retry:'+key)?'disabled aria-busy="true"':''}>继续未完成步骤</button><details><summary>其他重试方式</summary><div class="action-row"><button class="button secondary retry-ai" data-task="${escapeAttr(key)}">只重试 AI</button>${window.LumiVideo.isVideoTask(task)?'':`<button class="button secondary retry-export" data-task="${escapeAttr(key)}">只重试导出</button>`}</div></details></div>` : '';
  const authorName = String(task.author || task.sourceInfo?.author || '').trim();
  const authorBadge = authorName ? `<span class="task-author-tag" title="作者：${escapeAttr(authorName)}">作者：${escapeHtml(authorName)}</span>` : '';
  return `<article class="history-card ${current ? 'current' : 'compact'}" data-task-id="${escapeAttr(key)}"><header><div class="task-identity"><div class="task-heading">${key ? `<input type="checkbox" class="task-select-check" data-task="${escapeAttr(key)}" aria-label="选择任务用于保存记录" ${checked ? 'checked' : ''}/>` : ''}${task.taskNumber ? `<span class="task-number">任务 ${escapeHtml(task.taskNumber)}</span>` : ''}${authorBadge}<strong class="task-title">${escapeHtml(taskView.taskTitle(task))}</strong>${task.rerunOf?'<span class="task-rerun-tag" title="复用本任务素材创建的新任务，旧文件保留">AI 重做</span>':''}</div><p class="muted task-source" title="${escapeAttr(task.source || task.input || '')}">${escapeHtml(task.source || task.input || '')}</p></div><div class="task-header-actions"><span class="pill ${escapeAttr(task.status || 'queued')}">${statusText(task.status)}</span>${menu}</div></header><div class="progress-track"><div class="progress-bar" style="width:${progress}%"></div></div><p class="task-stage">${escapeHtml(taskView.stageLabel(task))}${task.progressDetail ? ' · ' + escapeHtml(task.progressDetail) : ''} · ${Math.round(progress)}%</p>${task.inputPreview ? `<details class="input-preview"><summary>查看输入文档和内容</summary><pre>${escapeHtml(task.inputPreview)}</pre></details>` : ''}${task.error ? `<p class="task-error">失败原因：${task.errorCode ? escapeHtml(task.errorCode)+' · ' : ''}${escapeHtml(task.error)}</p>` : ''}${task.nextAction ? `<p class="task-stage">${escapeHtml(task.nextAction)}</p>` : ''}${outputs || folderBtn ? `<div class="published-outputs"><div class="published-outputs-head"><p>${paths.length} 个文件</p>${folderBtn}</div>${outputs ? `<div class="outputs">${outputs}</div>` : ''}</div>` : ''}${stop ? `<div class="action-row">${stop}</div>` : ''}${retry}${renderTaskLogs(task)}</article>`;
}

function renderTasks(snapshot = {}) {
  latestTasks = normalizeTaskSnapshot(snapshot);
  const counts = taskView.taskCounts(latestTasks);
  const active = latestTasks.active;
  document.body.dataset.hasActive = String(active.length > 0);
  const focus = latestTasks.current || active[0] || latestTasks.history[0];
  activeTaskId = taskKey(latestTasks.current) || null;
  setUiBusy(active.length > 0);
  setTopRunning(active.length > 0);
  if ($('#statusText')) $('#statusText').textContent = active.length ? `运行 ${counts.running} · 等待 ${counts.queued}` : '空闲';
  if ($('#currentTaskCard')) $('#currentTaskCard').hidden = true;
  const ordered=[...active,...latestTasks.history];const visible=window.LumiUX?.filter(ordered)||ordered;
  if($('#filterCount'))$('#filterCount').textContent=`显示 ${visible.length} / ${ordered.length} 个任务`;
  const list=$('#taskList');
  if(list){
   const emptyHtml=()=>`<div class="task-card empty-card">${ordered.length?'没有匹配任务。':'暂无任务。'}</div>`;
   if(window.LumiTaskList&&list.ownerDocument){taskListView ||= window.LumiTaskList.createKeyedList({container:list,renderCard:t=>renderTaskCard(t,taskView.isActive(t)),keyOf:taskKey,emptyHtml:()=>`<div class="task-card empty-card">${latestTasks.tasks.length?'没有匹配任务。':'暂无任务。'}</div>`});taskListView.render(visible);taskListView.prune(latestTasks.tasks.map(taskKey));updateOpenTaskLogs();}
   else list.innerHTML=visible.map(t=>renderTaskCard(t,taskView.isActive(t))).join('')||emptyHtml();
  }
  if ($('#taskCounts')) $('#taskCounts').textContent = [`${counts.total} 个任务`,counts.running?`运行 ${counts.running}`:'',counts.queued?`排队 ${counts.queued}`:'',counts.success?`完成 ${counts.success}`:'',counts.failed?`失败 ${counts.failed}`:'',counts.stopped?`停止 ${counts.stopped}`:''].filter(Boolean).join(' · ');
  if ($('#outputCount')) $('#outputCount').textContent = `${counts.outputs} 个文件`;
  if ($('#stageText')) $('#stageText').textContent = focus ? taskView.stageLabel(focus) : '等待添加任务';
  if ($('#taskStatusText')) $('#taskStatusText').textContent = `运行 ${counts.running} · 等待 ${counts.queued}`;
  const output = [...latestTasks.tasks].reverse().flatMap(taskView.outputPaths).find(Boolean);
  if ($('#lastOutputText')) $('#lastOutputText').textContent = output ? String(output).split(/[\\/]/).pop() : '等待产物';
  const retryTarget = latestTasks.history.find(task => ['failed', 'stopped'].includes(task.status));
  ['#retryAiFromCurrent', '#retryExportFromCurrent'].forEach(selector => {
    const button = $(selector);
    if (button) { button.hidden = !retryTarget||(selector==='#retryExportFromCurrent'&&window.LumiVideo.isVideoTask(retryTarget)); button.dataset.task = taskKey(retryTarget); }
  });
  if (latestTasks.current) updateProgress({ percent: latestTasks.current.progress, label: `${taskView.stageLabel(latestTasks.current)} · ${counts.outputs} 个成品已就绪` });
  else updateProgress({ percent: counts.total ? 100 : 0, label: counts.total ? `${counts.success} 个完成 · ${counts.failed} 个失败 · ${counts.outputs} 个成品已就绪` : '等待添加任务' });
  updateSelectedTaskSummary();
  const nextMonitorSig = computeMonitorTaskSignature(latestTasks.tasks || []);
  if (nextMonitorSig !== lastMonitorTaskSignature) {
    lastMonitorTaskSignature = nextMonitorSig;
    if (document.body.dataset.page === 'monitor' && selectedMonitorUrl && Array.isArray(selectedCreatorVideos) && selectedCreatorVideos.length) {
      renderCreatorVideos(getSelectedMonitorTarget(), selectedCreatorVideos, { preserveScroll: true });
    }
  }
}

async function refreshTasks() {
  renderTasks(await api().getTasks());
}

function renderHealth(result = {}) {
  const labels = { node: 'Node.js', 'yt-dlp': 'yt-dlp', ffmpeg: 'FFmpeg 视频转码', ffprobe: 'FFprobe 视频核验', powershell: 'PowerShell', chrome: 'Chrome', playwright: 'Playwright 驱动', output: '输出目录' };
  const html = (result.checks || []).map(item => `<div class="health-item ${item.ok ? 'ok' : 'bad'}"><span>${labels[item.code] || escapeHtml(item.code)}</span><strong>${item.ok ? '✓ 正常' : '✗ 待安装'}</strong></div>`).join('');
  if ($('#healthList')) $('#healthList').innerHTML = html;
  if ($('#onboardingHealthList')) {
    $('#onboardingHealthList').innerHTML = html || '<p class="muted">暂无体检结果。</p>';
    const missing = (result.checks || []).filter(i => !i.ok);
    if ($('#onboardingHealthSummary')) {
      $('#onboardingHealthSummary').textContent = missing.length
        ? `还有 ${missing.length} 项待安装（请先运行 1_首次使用点我_一键安装环境.bat）`
        : '✓ 全部必备环境已就绪，可直接下一步！';
    }
  }
}

let onboardingCurrentStep = 1;
let onboardingSelectedProvider = 'deepseek';

function syncOnboardingProviderUi(provider) {
  onboardingSelectedProvider = ['api', 'gemini', 'deepseek'].includes(provider) ? provider : 'deepseek';
  document.querySelectorAll('#onboardingProviderGrid .onboarding-provider-card').forEach(card => {
    card.classList.toggle('selected', card.dataset.provider === onboardingSelectedProvider);
  });
  if ($('#onboardingApiBox')) $('#onboardingApiBox').hidden = onboardingSelectedProvider !== 'api';
  if ($('#onboardingWebLoginBox')) $('#onboardingWebLoginBox').hidden = onboardingSelectedProvider === 'api';
  if ($('#onboardingWebLoginTip')) {
    $('#onboardingWebLoginTip').textContent = onboardingSelectedProvider === 'gemini'
      ? '点击下方按钮将弹出 Chrome 登录 Google AI Studio，完成登录后直接关闭窗口即可。'
      : '点击下方按钮将弹出 Chrome 登录 DeepSeek 网页版，完成登录后直接关闭窗口即可。';
  }
  if ($('#onboardingOpenAiLogin')) {
    $('#onboardingOpenAiLogin').textContent = onboardingSelectedProvider === 'gemini' ? '打开 Gemini 登录窗口' : '打开 DeepSeek 登录窗口';
  }
}

function setOnboardingStep(step) {
  onboardingCurrentStep = Math.max(1, Math.min(4, Number(step) || 1));
  document.querySelectorAll('#onboardingStepBar .onboarding-step-pill').forEach(btn => {
    const s = Number(btn.dataset.step);
    btn.classList.toggle('active', s === onboardingCurrentStep);
    btn.classList.toggle('is-done', s < onboardingCurrentStep);
  });
  document.querySelectorAll('.onboarding-pane').forEach(pane => {
    pane.hidden = Number(pane.dataset.stepPane) !== onboardingCurrentStep;
  });
  if ($('#onboardingPrev')) $('#onboardingPrev').hidden = onboardingCurrentStep <= 1;
  if ($('#onboardingNext')) $('#onboardingNext').hidden = onboardingCurrentStep >= 4;
  if ($('#onboardingStepText')) $('#onboardingStepText').textContent = `第 ${onboardingCurrentStep} / 4 步`;
}

async function openOnboardingWizardDialog() {
  const dlg = $('#onboardingDialog');
  if (!dlg || typeof dlg.showModal !== 'function') return;
  if ($('#onboardingOutputDir')) $('#onboardingOutputDir').value = $('#outputDir')?.value || config.outputDir || '';
  if ($('#onboardingApiBaseUrl')) $('#onboardingApiBaseUrl').value = $('#aiApiBaseUrl')?.value || config.aiApiBaseUrl || '';
  if ($('#onboardingApiKey')) $('#onboardingApiKey').value = $('#aiApiKey')?.value || config.aiApiKey || '';
  if ($('#onboardingApiModel')) $('#onboardingApiModel').value = $('#aiApiModel')?.value || config.aiApiModel || '';
  if ($('#onboardingQuietAll')) $('#onboardingQuietAll').checked = true;
  if ($('#onboardingTrayOnClose')) $('#onboardingTrayOnClose').checked = true;
  syncOnboardingProviderUi($('#aiProvider')?.value || config.aiProvider || 'api');
  setOnboardingStep(1);
  if (!dlg.open) dlg.showModal();
  if (api().healthCheck) {
    safeAction(async () => renderHealth(await api().healthCheck(collectConfig())), '新手引导环境体检');
  }
}

async function finishOnboardingWizard(targetPanel = 'create') {
  if ($('#onboardingOutputDir')?.value.trim() && $('#outputDir')) {
    $('#outputDir').value = $('#onboardingOutputDir').value.trim();
  }
  if ($('#aiProvider')) $('#aiProvider').value = onboardingSelectedProvider;
  toggleApiSettings();
  if (onboardingSelectedProvider === 'api') {
    if ($('#aiApiBaseUrl')) $('#aiApiBaseUrl').value = $('#onboardingApiBaseUrl')?.value.trim() || '';
    if ($('#aiApiKey')) $('#aiApiKey').value = $('#onboardingApiKey')?.value.trim() || '';
    if ($('#aiApiModel')) $('#aiApiModel').value = $('#onboardingApiModel')?.value.trim() || '';
  }
  const quietAll = $('#onboardingQuietAll')?.checked !== false;
  syncHeadless(quietAll);
  syncDeepSeekHeadless(quietAll);
  if ($('#minimizeToTrayOnClose')) $('#minimizeToTrayOnClose').checked = $('#onboardingTrayOnClose')?.checked !== false;
  config.firstRunDone = true;
  fillConfig(await api().saveConfig(collectConfig()));
  $('#onboardingDialog')?.close();
  activePanel(targetPanel, true);
  settingsToast().show('初始化设置已保存，祝使用愉快！');
}

$('#openOnboardingWizard')?.addEventListener('click', () => openOnboardingWizardDialog());
$('#onboardingSkipAll')?.addEventListener('click', () => safeAction(async () => {
  config.firstRunDone = true;
  fillConfig(await api().saveConfig(collectConfig()));
  $('#onboardingDialog')?.close();
  activePanel('create', true);
}, '跳过新手引导'));
$('#onboardingStepBar')?.addEventListener('click', event => {
  const btn = event.target.closest('.onboarding-step-pill');
  if (btn) setOnboardingStep(btn.dataset.step);
});
$('#onboardingPrev')?.addEventListener('click', () => setOnboardingStep(onboardingCurrentStep - 1));
$('#onboardingNext')?.addEventListener('click', () => setOnboardingStep(onboardingCurrentStep + 1));
$('#onboardingRecheckEnv')?.addEventListener('click', () => safeAction(async () => renderHealth(await api().healthCheck(collectConfig())), '重新体检环境'));
$('#onboardingChooseDir')?.addEventListener('click', () => safeAction(async () => {
  const dir = await api().chooseDirectory();
  if (dir) {
    if ($('#onboardingOutputDir')) $('#onboardingOutputDir').value = dir;
    if ($('#outputDir')) $('#outputDir').value = dir;
  }
}, '选择保存文件夹'));
$('#onboardingProviderGrid')?.addEventListener('click', event => {
  const card = event.target.closest('.onboarding-provider-card');
  if (card) syncOnboardingProviderUi(card.dataset.provider);
});
$('#onboardingOpenAiLogin')?.addEventListener('click', () => safeAction(async () => {
  if ($('#aiProvider')) $('#aiProvider').value = onboardingSelectedProvider;
  fillConfig(await api().saveConfig(collectConfig()));
  if (onboardingSelectedProvider === 'gemini') await api().openGeminiLogin();
  else await api().openDeepSeekLogin();
}, '打开 AI 登录窗口'));
$('#onboardingOpenQianwen')?.addEventListener('click', () => safeAction(() => api().openQianwenLogin(), '打开千问登录窗口'));
document.querySelectorAll('.onboarding-finish-grid [data-finish-target]').forEach(btn => {
  btn.addEventListener('click', () => safeAction(() => finishOnboardingWizard(btn.dataset.finishTarget || 'create'), '完成新手引导'));
});

document.querySelectorAll('.nav').forEach(btn => btn.addEventListener('click', () => activePanel(btn.dataset.target)));
$('#headless')?.addEventListener('change', event => syncHeadless(event.target.checked));
document.querySelectorAll('.headlessMirror').forEach(input => input.addEventListener('change', event => syncHeadless(event.target.checked)));
$('#deepSeekHeadless')?.addEventListener('change', event => syncDeepSeekHeadless(event.target.checked));
document.querySelectorAll('.deepSeekHeadlessMirror').forEach(input => input.addEventListener('change', event => syncDeepSeekHeadless(event.target.checked)));
$('#aiProvider')?.addEventListener('change', toggleApiSettings);
$('#resetAiPrompt')?.addEventListener('click', () => { if ($('#aiSummaryPrompt')) $('#aiSummaryPrompt').value = DEFAULT_AI_SUMMARY_PROMPT; window.LumiUX?.markDirty(); });
$('#linkInput')?.addEventListener('input', updatePlatformHint);
function updateVideoMode(){const video=$('#downloadMode')?.value==='video';$('#videoAnalysisChoice').hidden=!video;$('#downloadTranscribeAi').textContent=video&&$('#videoAnalysisLinks').checked?'下载 → Gemini 视频分析':'下载 → 转写 → AI 文章';updatePlatformHint();}
$('#downloadMode')?.addEventListener('change',updateVideoMode);$('#videoAnalysisLinks')?.addEventListener('change',updateVideoMode);updateVideoMode();
$('#resetVideoPrompt')?.addEventListener('click',()=>{$('#videoAnalysisPrompt').value=window.LumiVideo.VIDEO_PROMPT;window.LumiUX?.markDirty();});

$('#chooseOutput')?.addEventListener('click', () => safeAction(async () => {
  const dir = await api().chooseDirectory();
  if (dir && $('#outputDir')) $('#outputDir').value = dir; window.LumiUX?.markDirty();
}, '选择输出目录'));
$('#saveSettings')?.addEventListener('click', saveCurrentSettings);
$('#openOutput')?.addEventListener('click', () => safeAction(() => api().openOutput($('#outputDir')?.value || ''), '打开输出目录'));
$('#hideToTrayBtn')?.addEventListener('click', () => safeAction(async () => {
  if (api().hideToTray) await api().hideToTray();
  else settingsToast().show('系统托盘仅在桌面宿主环境下可用');
}, '隐藏到托盘'));
$('#enableFullQuietMode')?.addEventListener('click', () => safeAction(async () => {
  syncHeadless(true);
  syncDeepSeekHeadless(true);
  if ($('#minimizeToTrayOnClose')) $('#minimizeToTrayOnClose').checked = true;
  fillConfig(await api().saveConfig(collectConfig()));
  settingsToast().show('已开启全程后台无打扰模式（离屏静默 + 托盘常驻）');
  addLog({ type: 'success', message: '已开启全程后台无打扰模式：千问转写、网页 AI 离屏运行，关闭窗口最小化到托盘。' });
}, '开启全程后台无打扰'));

$('#downloadOnly')?.addEventListener('click', () => runTask(() => api().download({ input: $('#linkInput')?.value || '', mode: $('#downloadMode')?.value || 'audio', config: collectConfig(), requestId: currentSubmissionRequestId }), {source:'links'}));
$('#downloadAndTranscribe')?.addEventListener('click', () => runTask(() => api().downloadTranscribe({ input: $('#linkInput')?.value || '', mode: $('#downloadMode')?.value || 'audio', config: collectConfig(), requestId: currentSubmissionRequestId }), {source:'links'}));
$('#downloadTranscribeAi')?.addEventListener('click', () => runTask(() => api().downloadTranscribeAi({ videoAnalysis: $('#downloadMode')?.value==='video'&&$('#videoAnalysisLinks')?.checked, input: $('#linkInput')?.value || '', mode: $('#downloadMode')?.value || 'audio', config: collectConfig(), promptTemplateId: window.LumiV80UI?.getSelectedCreateTemplateId?.() || '', requestId: currentSubmissionRequestId }), {source:'links'}));

$('#chooseFiles')?.addEventListener('click', () => safeAction(async () => {
  selectedFiles = (await api().chooseFiles()) || [];
  if ($('#fileList')) $('#fileList').textContent = fileNames(selectedFiles) || '尚未选择文件';
}, '选择音视频文件'));
$('#transcribeFiles')?.addEventListener('click', () => runTask(() => api().transcribeFiles({ files: selectedFiles, config: collectConfig(), requestId: currentSubmissionRequestId, aiSummary: false }), {source:'media'}));
$('#analyzeVideoFiles')?.addEventListener('click',()=>runTask(()=>api().transcribeFiles({files:selectedFiles,config:collectConfig(),requestId:currentSubmissionRequestId,videoAnalysis:true}),{source:'media'}));
$('#transcribeFilesAi')?.addEventListener('click', () => runTask(() => api().transcribeFiles({ files: selectedFiles, config: collectConfig(), promptTemplateId: window.LumiV80UI?.getSelectedCreateTemplateId?.() || '', requestId: currentSubmissionRequestId, aiSummary: true }), {source:'media'}));
$('#chooseMdFiles')?.addEventListener('click', () => safeAction(async () => {
  selectedMdFiles = (await api().chooseMarkdownFiles()) || [];
  if ($('#mdFileList')) $('#mdFileList').textContent = fileNames(selectedMdFiles) || '尚未选择 MD 文件';
}, '选择 Markdown 文件'));
$('#summarizeMarkdown')?.addEventListener('click', () => runTask(() => api().summarizeMarkdown({ files: selectedMdFiles, config: collectConfig(), promptTemplateId: window.LumiV80UI?.getSelectedCreateTemplateId?.() || '', requestId: currentSubmissionRequestId }), {source:'markdown'}));

$('#openLogin')?.addEventListener('click', () => safeAction(() => api().openQianwenLogin(), '打开千问登录'));
$('#resetRuntime')?.addEventListener('click', () => safeAction(async () => {
  if (taskBusy) throw new Error('当前任务仍在运行，请先停止任务后再重置运行环境。');
  await api().openQianwenLogin();
  addLog({ type: 'success', message: '运行环境已重置，并已重新连接千问登录 Chrome。登录状态保留。' });
}, '重置运行环境'));
$('#openGeminiLogin')?.addEventListener('click', () => safeAction(async () => {
  fillConfig(await api().saveConfig(collectConfig()));
  await api().openGeminiLogin();
}, '打开 Gemini 登录'));
$('#openDeepSeekLogin')?.addEventListener('click', () => safeAction(() => api().openDeepSeekLogin(), '打开 DeepSeek 登录'));
$('#markLoginDone')?.addEventListener('click', () => safeAction(async () => {
  config.firstRunDone = true;
  fillConfig(await api().saveConfig(collectConfig()));
  addLog({ type: 'success', message: '登录状态已记录。' });
}, '记录登录状态'));
$('#stopTask')?.addEventListener('click', () => {
  const taskId = taskKey(latestTasks.current);
  if (taskId) return safeAction(() => api().stopTask({ taskId }), '停止首个活动任务');
});
$('#copyDiagnostics')?.addEventListener('click', () => safeAction(async () => {
  const result = await api().copyDiagnostics(collectConfig());
  addLog({ type: 'success', message: `诊断信息已保存：${result?.file || '未知路径'}` });
  if(result?.file){$('#diagnosticsResult').textContent='脱敏诊断包已保存，未上传。';$('#diagnosticsResult').hidden=false;$('#openDiagnostics').dataset.path=result.file;$('#openDiagnostics').hidden=false;}
}, '保存诊断信息'));
$('#runHealthCheck')?.addEventListener('click', () => safeAction(async () => renderHealth(await api().healthCheck(collectConfig())), '运行健康检查'));
$('#runHealthCheckSettings')?.addEventListener('click', () => safeAction(async () => renderHealth(await api().healthCheck(collectConfig())), '运行健康检查'));
$('#retryAiFromCurrent')?.addEventListener('click', () => runTask(() => api().retryAi({ taskId: $('#retryAiFromCurrent')?.dataset.task, config: collectConfig() }),{taskId:$('#retryAiFromCurrent')?.dataset.task}));
$('#retryExportFromCurrent')?.addEventListener('click', () => runTask(() => api().retryExport({ taskId: $('#retryExportFromCurrent')?.dataset.task, config: collectConfig() }),{taskId:$('#retryExportFromCurrent')?.dataset.task}));

document.addEventListener('click', event => {
  const stop = event.target.closest('.task-stop');
  if (stop) safeAction(() => api().stopTask({ taskId: stop.dataset.task }), '停止此任务');
  const retry = event.target.closest('.retry-task');
  if (retry) runTask(() => api().retryTask({ taskId: retry.dataset.task, config: collectConfig() }),{taskId:retry.dataset.task});
  const exportLog = event.target.closest('.export-log');
  if (exportLog) { event.preventDefault?.(); safeAction(()=>exportTaskLogsToFile(exportLog.dataset.task),'导出任务日志'); }
  const output = event.target.closest('.output-open');
  if (output) safeAction(() => api().openPath(output.dataset.path), '打开输出文件');
  const openFolderBtn = event.target.closest('.output-open-folder');
  if (openFolderBtn) safeAction(() => (api().openFolder ? api().openFolder(openFolderBtn.dataset.folder) : api().openOutput(openFolderBtn.dataset.folder)), '打开对应文件夹');
  const retryAi = event.target.closest('.retry-ai');
  if (retryAi) runTask(() => api().retryAi({ taskId: retryAi.dataset.task, config: collectConfig() }),{taskId:retryAi.dataset.task});
  const retryExport = event.target.closest('.retry-export');
  if (retryExport) runTask(() => api().retryExport({ taskId: retryExport.dataset.task, config: collectConfig() }),{taskId:retryExport.dataset.task});
});

$('#openDiagnostics')?.addEventListener('click',()=>safeAction(()=>api().openPath($('#openDiagnostics').dataset.path),'打开诊断包'));

$('#taskList')?.addEventListener('change', event => {
  const cb = event.target.closest('.task-select-check');
  if (!cb) return;
  if (cb.checked) selectedTaskIds.add(cb.dataset.task);
  else selectedTaskIds.delete(cb.dataset.task);
  updateSelectedTaskSummary();
});

$('#selectAllTasks')?.addEventListener('change', event => {
  const checked = Boolean(event.target.checked);
  for (const cb of document.querySelectorAll('#taskList .task-select-check')) {
    cb.checked = checked;
    if (checked) selectedTaskIds.add(cb.dataset.task);
    else selectedTaskIds.delete(cb.dataset.task);
  }
  updateSelectedTaskSummary();
});

$('#exportSelectedTasks')?.addEventListener('click', () => safeAction(async () => {
  const statusEl = $('#taskSubmissionStatus');
  if (!selectedTaskIds.size) {
    if (statusEl) { statusEl.textContent = '请先勾选要保存的任务记录。'; statusEl.hidden = false; }
    return;
  }
  const chosenTasks = (latestTasks.tasks || []).filter(t => selectedTaskIds.has(taskKey(t)));
  const files = [...new Set(chosenTasks.flatMap(t => taskView.outputPaths(t)))];
  if (!files.length) {
    if (statusEl) { statusEl.textContent = '所选任务暂无可导出的就绪文件（.MP3 / .MD / .HTML）。'; statusEl.hidden = false; }
    return;
  }
  const targetDir = await api().chooseDirectory();
  if (!targetDir) return;
  const res = await api().exportFiles({ files, targetDir });
  const msg = `已保存 ${res?.copiedCount || 0} 个文件到：${res?.targetDir || targetDir}${res?.skippedCount ? `（跳过 ${res.skippedCount} 个缺失文件）` : ''}`;
  if (statusEl) { statusEl.textContent = msg; statusEl.hidden = false; }
  addLog({ type: 'success', message: msg });
}, '保存任务记录'));

function bindBridgeEvents() {
  const bridge = api();
  bridge.onLog?.(addLog);
  bridge.onFeishuState?.(renderFeishuState);
  bridge.onMonitorState?.(renderMonitorState);
  bridge.onMusicState?.(state => window.LumiMusicUI?.renderState(state));
  bridge.onTaskState?.(state => {
    if (state?.tasks || state?.active || state?.history) scheduleTaskRender(state);
    else safeAction(refreshTasks, '刷新任务状态');
  });
  bridge.onProgress?.(progress => {
    const key = String(progress?.taskId || '');
    const task = latestTasks.tasks.find(item => taskKey(item) === key);
    if (task) {
      if (progress.percent !== undefined) task.progress = progress.percent;
      if (progress.stage) task.stage = progress.stage;
      scheduleTaskRender(latestTasks);
    } else if (!key || latestTasks.active.length === 1) updateProgress(progress);
  });
  bridge.onTasks?.(scheduleTaskRender);
}

window.LumiV80 = {
  getConfig: () => config,
  collectConfig,
  fillConfig,
  getDefaultPrompt: () => DEFAULT_AI_SUMMARY_PROMPT,
  getActiveTemplateId: () => config.activePromptTemplateId || 'default-article',
  getSelectedMonitorUrl: () => selectedMonitorUrl,
};

window.addEventListener('DOMContentLoaded', async () => {
  try {
    bindBridgeEvents();
    fillConfig(await api().getConfig());
    if ($('#appVersion')) $('#appVersion').textContent = 'V' + APP_VERSION;
    updatePlatformHint();
    updateProgress({ percent: 0, label: '等待任务开始' });
    activePanel(config.firstRunDone ? 'create' : 'settings');
    await refreshTasks();
    if (api().getFeishuStatus) renderFeishuState(await api().getFeishuStatus());
    if (api().getMonitorStatus) renderMonitorState(await api().getMonitorStatus());
    if (api().getMusicState) window.LumiMusicUI?.renderState(await api().getMusicState());
    renderHealth(await api().healthCheck(collectConfig()));
    if (!config.firstRunDone && !window.__intervalSmokeStarted) {
      openOnboardingWizardDialog();
    }
    addLog({ message: '软件已启动，可以开始下载、转写或 AI 总结任务。' });
  } catch (error) {
    reportError(error, '初始化应用');
    setTopRunning(false);
  }
});
