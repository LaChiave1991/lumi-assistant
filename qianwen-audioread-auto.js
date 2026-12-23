const { resolvePlaywrightChromium, resolveChromeExecutable } = require('./lib/chrome-session-policy.cjs');
const chromium = resolvePlaywrightChromium(undefined, require);
const fs = require('fs');
const {safeDiagnostic}=require('./lib/error-summary.cjs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const readline = require('readline');
const zlib = require('zlib');
const { shouldReuseExistingChrome } = require('./lib/profile-policy.cjs');
const { chooseChromeSession, collectProfileDebugPorts } = require('./lib/chrome-session-policy.cjs');
const {matchesRecordTitle,writeTranscriptProof,verifyTranscriptProof}=require('./lib/transcript-provenance.cjs');

const {waitMinutes,recordState}=require('./lib/transcription-wait-policy.cjs');
const {selectUploadFile,runUploadWithRecovery,attachUploadDiagnostics}=require('./lib/qianwen-upload.cjs');
const {boundedCall}=require('./lib/gemini-recovery.cjs');
const {restoreGeminiWindow,minimizeGeminiWindow}=require('./lib/gemini-native-browser.cjs');
const {
  isCompleteHtmlDocument: isCompleteHtmlDocumentCore,
  stripDeepSeekNoise,
  normalizeHtmlDocument,
  extractHtmlFromDeepSeekAnswer: extractHtmlFromDeepSeekAnswerCore,
  apiChatCompletionsUrl,
  extractApiText,
} = require('./lib/ai-html-extract.cjs');

const CONFIG = {
  targetDir: path.resolve(process.env.QW_TARGET_DIR || __dirname),
  taskMode: process.env.QW_V2_TASK_MODE === '1',
  transcriptionWaitMs:waitMinutes(process.env.QW_TRANSCRIPTION_WAIT_MINUTES)*60*1000,
  url: 'https://www.qianwen.com/discover/audioread',
  qianwenDebugPort: Number(process.env.QW_CHROME_DEBUG_PORT || 9222),
  cdpUrl: `http://127.0.0.1:${process.env.QW_CHROME_DEBUG_PORT || 9222}`,
  chromePath: resolveChromeExecutable(process.env.CHROME_PATH),
  chromeProfile: process.env.QW_CHROME_PROFILE || path.join(os.homedir(), '.openclaw', 'qianwen-audioread-profile'),
  chromeBaseProfile: process.env.QW_CHROME_BASE_PROFILE || path.join(os.homedir(), '.openclaw', 'qianwen-audioread-profile'),
  deepSeekUrl: 'https://chat.deepseek.com/',
  deepSeekProfile: process.env.QW_DEEPSEEK_PROFILE || path.join(os.homedir(), '.openclaw', 'deepseek-profile'),
  deepSeekBaseProfile: process.env.QW_DEEPSEEK_BASE_PROFILE || path.join(os.homedir(), '.openclaw', 'deepseek-profile'),
  deepSeekDebugPort: Number(process.env.QW_DEEPSEEK_DEBUG_PORT || 9223),
  deepSeekCdpUrl: `http://127.0.0.1:${process.env.QW_DEEPSEEK_DEBUG_PORT || 9223}`,
  deepSeekEnabled: process.env.QW_DEEPSEEK_ENABLED !== '0',
  deepSeekHeadless: process.env.QW_DEEPSEEK_HEADLESS === '1',
  deepSeekThinkingMode: (process.env.QW_DEEPSEEK_THINKING_MODE || 'deep').toLowerCase() === 'quick' ? 'quick' : 'deep',
  deepSeekTimeoutMs: Number(process.env.QW_DEEPSEEK_TIMEOUT_MINUTES || 40) * 60 * 1000,
  aiProvider: (process.env.QW_AI_PROVIDER || 'deepseek').toLowerCase() === 'api' ? 'api' : 'deepseek',
  aiApiBaseUrl: (process.env.QW_AI_API_BASE_URL || '').trim(),
  aiApiKey: process.env.QW_AI_API_KEY || '',
  aiApiModel: (process.env.QW_AI_API_MODEL || '').trim(),
  aiSummaryPrompt: (process.env.QW_AI_SUMMARY_PROMPT || '').trim(),
  aiApiTimeoutMs: Number(process.env.QW_AI_API_TIMEOUT_MINUTES || 40) * 60 * 1000,
  audioMaxBytes: 500 * 1024 * 1024,
  videoMaxBytes: 6 * 1024 * 1024 * 1024,
  maxFiles: 50,
  audioExts: new Set(['.mp3', '.wav', '.m4a', '.wma', '.aac', '.ogg', '.amr', '.flac', '.aiff']),
  videoExts: new Set(['.mp4', '.wmv', '.m4v', '.flv', '.rmvb', '.dat', '.mov', '.mkv', '.webm', '.avi', '.mpeg', '.3gp', '.ogg']),
  logFile: null,
  yes: process.argv.includes('--yes') || process.argv.includes('-y'),
  headless: process.argv.includes('--headless') || process.env.QW_HEADLESS === '1',
  uploadWaitMs: Number(process.env.QW_UPLOAD_WAIT_SECONDS || 60) * 1000,
  exportWaitMs: Number(process.env.QW_EXPORT_WAIT_SECONDS || 45) * 1000,
  lowResourceMode: process.env.QW_LOW_RESOURCE_MODE !== '0',
  isolatedSession: process.env.QW_ISOLATED_SESSION === '1',
  deleteAfterExport: process.env.QW_DELETE_AFTER_EXPORT !== '0',
};
CONFIG.logFile = path.join(CONFIG.targetDir, 'qianwen-audioread.log');
CONFIG.debugDir = path.join(CONFIG.targetDir, 'debug');

function now() {
  return new Date().toISOString();
}

const runtimeLogBuffer = [];
function log(message) {
  message = safeDiagnostic(message);
  const line = `[${now()}] ${message}`;
  console.log(line);
  fs.appendFileSync(CONFIG.logFile, line + os.EOL, 'utf8');
  runtimeLogBuffer.push(line);
  if (runtimeLogBuffer.length > 2000) runtimeLogBuffer.shift();
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function withTimeout(promise, timeoutMs, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}
function safeName(name) {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

function debugName(label) {
  return safeName(`${new Date().toISOString().replace(/[:.]/g, '-')}_${label}`);
}

function normalizeMatchText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/\s+/g, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/[.…·•_\-()[\]（）【】《》,，.。!！?？:：;；'"“”‘’]/g, '');
}

function extractBvAvIds(text) {
  const bvMatch = String(text || '').match(/BV[0-9A-Za-z]{10}/g);
  const avMatch = String(text || '').match(/av\d+/gi);
  const dateMatch = String(text || '').match(/(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})/);
  const dateToken = dateMatch ? `${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}` : null;
  // V18d: 提取分P号 _p1 / _P2 / p03 / -p4 / 【第3P】。同一BV多P时必须区分。
  let pNum = null;
  const str = String(text || '');
  const pM = str.match(/[_\-\s]p(\d{1,3})(?![a-zA-Z0-9])/i);
  if (pM) pNum = parseInt(pM[1], 10);
  if (pNum == null) {
    const pM2 = str.match(/第\s*(\d{1,3})\s*[pP集话期]/);
    if (pM2) pNum = parseInt(pM2[1], 10);
  }
  return {
    bvIds: bvMatch || [],
    avIds: avMatch ? avMatch.map(a => a.toLowerCase()) : [],
    dateToken,
    pNum,
  };
}

function matchSpecForStem(stem) {
  const normalized = normalizeMatchText(stem);
  const tokenLengths = [normalized.length, 48, 36, 28, 20, 14, 10];
  const tokens = [];
  for (const len of tokenLengths) {
    const token = normalized.slice(0, Math.min(len, normalized.length));
    if (token.length >= 8 && !tokens.includes(token)) tokens.push(token);
  }
  const baseNormalized = numberedBaseStem(stem) ? normalizeMatchText(numberedBaseStem(stem)) : null;
  const ids = extractBvAvIds(stem);
  return { raw: stem, normalized, tokens, baseNormalized, bvIds: ids.bvIds, avIds: ids.avIds, dateToken: ids.dateToken, pNum: ids.pNum };
}

function numberedBaseStem(stem) {
  const match = String(stem || '').match(/^(.*)_\d+$/u);
  return match ? match[1] : null;
}

function isNumberedDuplicateMedia(filePath) {
  const ext = path.extname(filePath);
  const stem = path.basename(filePath, ext);
  const baseStem = numberedBaseStem(stem);
  if (!baseStem) return false;
  return fs.existsSync(path.join(path.dirname(filePath), `${baseStem}${ext}`));
}

function removeFileIfExists(filePath) {
  if (!fs.existsSync(filePath)) return;
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`Refusing to replace non-file path: ${filePath}`);
  fs.unlinkSync(filePath);
}

function removeNumberedSiblings(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) return;
  const ext = path.extname(filePath);
  const stem = path.basename(filePath, ext);
  const escapedStem = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedExt = ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escapedStem}_\\d+${escapedExt}$`, 'u');
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !pattern.test(entry.name)) continue;
    const siblingPath = path.join(dir, entry.name);
    fs.unlinkSync(siblingPath);
    log(`REMOVED_NUMBERED_DUPLICATE ${siblingPath}`);
  }
}

function replacePath(dir, filename, { cleanNumbered = true } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const targetPath = path.join(dir, filename);
  if (cleanNumbered) removeNumberedSiblings(targetPath);
  removeFileIfExists(targetPath);
  return targetPath;
}

function moveReplacing(sourcePath, targetPath) {
  if (path.resolve(sourcePath) === path.resolve(targetPath)) return targetPath;
  if (fs.existsSync(targetPath)) removeFileIfExists(targetPath);
  fs.renameSync(sourcePath, targetPath);
  return targetPath;
}

function primaryExportName(stem, ext = '.md') {
  return `${stem}_\u539f\u6587${ext}`;
}

function guideExportName(stem, ext = '.md') {
  return `${stem}_\u5bfc\u8bfb${ext}`;
}

function mindmapExportName(stem, ext = '.md') {
  return `${stem}_\u5bfc\u56fe${ext}`;
}

function deepSeekHtmlNameFromOriginal(originalMdPath) {
  const originalStem = stripExportSuffix(path.basename(originalMdPath, path.extname(originalMdPath)));
  return `${originalStem}_\u6df1\u5ea6\u6587\u7ae0.html`;
}

function mediaLimitForExt(ext) {
  if (CONFIG.audioExts.has(ext) && CONFIG.videoExts.has(ext)) {
    return { kind: 'audio/video', maxBytes: CONFIG.videoMaxBytes, label: '6GB' };
  }
  if (CONFIG.audioExts.has(ext)) return { kind: 'audio', maxBytes: CONFIG.audioMaxBytes, label: '500MB' };
  if (CONFIG.videoExts.has(ext)) return { kind: 'video', maxBytes: CONFIG.videoMaxBytes, label: '6GB' };
  return null;
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, answer => {
    rl.close();
    resolve(answer.trim());
  }));
}

function runPowerShell(script, timeoutMs = 8000) {
  return spawnSync('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-Command', script,
  ], { encoding: 'utf8', windowsHide: true, timeout: timeoutMs });
}

function copyProfileIfNeeded(sourceDir, targetDir) {
  if (!CONFIG.isolatedSession) return;
  if (!sourceDir || !targetDir || path.resolve(sourceDir) === path.resolve(targetDir)) return;
  if (!fs.existsSync(sourceDir) || fs.existsSync(targetDir)) return;
  fs.mkdirSync(targetDir, { recursive: true });
  const skip = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'Crashpad', 'GrShaderCache', 'ShaderCache', 'GPUCache']);
  const copyDir = (src, dest) => {
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const from = path.join(src, entry.name);
      const to = path.join(dest, entry.name);
      try {
        if (entry.isDirectory()) {
          fs.mkdirSync(to, { recursive: true });
          copyDir(from, to);
        } else if (entry.isFile()) {
          fs.copyFileSync(from, to);
        }
      } catch {
        // Ignore locked cache/cookie files; Chrome can recreate non-critical state.
      }
    }
  };
  copyDir(sourceDir, targetDir);
  log(`PROFILE_CLONED source=${sourceDir} target=${targetDir}`);
}

function cleanupLegacyProcesses() {
  // A matching script name does not prove a process is stale. In particular,
  // an AI summary and a new transcription may legitimately run concurrently.
  log('LEGACY_PROCESS_CLEANUP disabled: other running tasks are preserved.');
}

function isChromeProfileInUse(profile = CONFIG.chromeProfile) {
  if (process.platform !== "win32" || !profile) return false;
  const escapedProfile = String(profile).replace(/'/g, "''");
  const result = runPowerShell(`
$ErrorActionPreference = "SilentlyContinue"
$profilePath = "${escapedProfile}"
Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -match "^(chrome|chrome.exe|msedge|msedge.exe)$" -and
    $_.CommandLine -like "*$profilePath*"
  } | Select-Object -First 1 -ExpandProperty ProcessId
`);
  return Boolean((result.stdout || "").trim());
}

function cleanupChromeProfileLocks() {
  if (isChromeProfileInUse()) {
    log(`CHROME_PROFILE_LOCK_CLEANUP_SKIPPED profile is currently in use: ${CONFIG.chromeProfile}`);
    return false;
  }
  const lockNames = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
  for (const lockName of lockNames) {
    const lockPath = path.join(CONFIG.chromeProfile, lockName);
    if (!fs.existsSync(lockPath)) continue;
    try {
      fs.rmSync(lockPath, { force: true });
      log(`CHROME_PROFILE_LOCK_REMOVED ${lockPath}`);
    } catch (err) {
      log(`CHROME_PROFILE_LOCK_REMOVE_WARNING ${lockPath}: ${err.message}`);
    }
  }
  return true;
}

async function setCurrentProcessBelowNormal() {
  if (process.platform !== 'win32' || !CONFIG.lowResourceMode) return;
  runPowerShell(`$ErrorActionPreference = 'SilentlyContinue'; (Get-Process -Id ${process.pid}).PriorityClass = 'BelowNormal'`);
}

async function applyLowResourcePageSettings(page) {
  if (!CONFIG.lowResourceMode) return;
  // Keep the browser process low priority, but do not block Qianwen assets.
  // AudioRead currently depends on its normal asset pipeline before the hidden
  // file input appears; blocking fonts/images can make the page look loaded
  // while the upload control never mounts in headless mode.
}

async function waitForEnter(message) {
  if (CONFIG.yes) return;
  await ask(`${message}\nPress Enter to continue...`);
}

async function isCdpReady() {
  try {
    const res = await fetch(`${CONFIG.cdpUrl}/json/version`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureChrome() {
  if (await isCdpReady()) {
    log(`Chrome remote debugging is already available on ${CONFIG.qianwenDebugPort}.`);
    return;
  }
  if (!fs.existsSync(CONFIG.chromePath)) {
    throw new Error(`Chrome not found: ${CONFIG.chromePath}`);
  }
  fs.mkdirSync(CONFIG.chromeProfile, { recursive: true });
  log(`Starting Chrome with remote debugging on port ${CONFIG.qianwenDebugPort}.`);
  const child = spawn(CONFIG.chromePath, [
    `--remote-debugging-port=${CONFIG.qianwenDebugPort}`,
    `--user-data-dir=${CONFIG.chromeProfile}`,
    CONFIG.url,
  ], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    if (await isCdpReady()) return;
  }
  throw new Error(`Chrome remote debugging did not become ready on port ${CONFIG.qianwenDebugPort}.`);
}

function scanAudioFiles() {
  fs.mkdirSync(CONFIG.targetDir, { recursive: true });
  const entries = fs.readdirSync(CONFIG.targetDir, { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(CONFIG.targetDir, entry.name));

  const candidates = [];
  const skipped = [];
  for (const filePath of entries) {
    const ext = path.extname(filePath).toLowerCase();
    const limit = mediaLimitForExt(ext);
    if (!limit) continue;
    if (isNumberedDuplicateMedia(filePath)) {
      skipped.push({ filePath, reason: 'numbered duplicate media skipped' });
      continue;
    }
    const stat = fs.statSync(filePath);
    const stem = path.basename(filePath, ext);
    const expectedExport = path.join(CONFIG.targetDir, primaryExportName(stem, '.md'));
    const expectedGuideExport = path.join(CONFIG.targetDir, guideExportName(stem, '.md'));
    const expectedMindmapExport = path.join(CONFIG.targetDir, mindmapExportName(stem, '.md'));
    const existingExports = findExistingExportFiles(stem);
    const finalExportExists = fs.existsSync(expectedExport) && fs.statSync(expectedExport).size > 0
      && (!CONFIG.taskMode || verifyTranscriptProof(expectedExport,{stem,mediaPath:filePath}));
    const companionExportExists = [expectedGuideExport, expectedMindmapExport]
      .some(exportPath => fs.existsSync(exportPath) && fs.statSync(exportPath).size > 0);
    const hasGuideDocx = existingExports.some(exportPath => {
      const name = path.basename(exportPath);
      return path.extname(name).toLowerCase() === '.docx' && name.includes('\u5bfc\u8bfb');
    });
    if (hasGuideDocx) {
      addDerivedMarkdownFromDocx(existingExports);
    }
    const refreshedExports = findExistingExportFiles(stem);
    const hasGuideMarkdown = refreshedExports.some(exportPath => {
      const name = path.basename(exportPath);
      return path.extname(name).toLowerCase() === '.md' && name.includes('\u5bfc\u8bfb');
    });
    if (stat.size > limit.maxBytes) {
      skipped.push({ filePath, reason: `${limit.kind} over ${limit.label}` });
      continue;
    }
    // V18c: 如果原文.md已经存在且达到合格长度，直接跳过（导读/导图缺失不算）
    // 避免已成功DOM抓取的文件被反复上传/重新跑，浪费180秒。
    if (finalExportExists) {
      try {
        const finalContent = fs.readFileSync(expectedExport, 'utf8');
        const finalSize = fs.statSync(expectedExport).size;
        // 合格条件：>5000字符（长视频/中等视频）或 文件≥6KB（短视频即使2000字符也算完成）
        // 即：ch >= 5000 或 (length >= 6KB 且 ch>=800)
        const ok = finalContent.length >= 5000 || (finalSize >= 6144 && finalContent.length >= 800);
        if (ok) {
          const htmlPath = path.join(CONFIG.targetDir, deepSeekHtmlNameFromOriginal(expectedExport));
          if (CONFIG.deepSeekEnabled && (!fs.existsSync(htmlPath) || fs.statSync(htmlPath).size === 0)) {
            candidates.push({ filePath, stem, size: stat.size, kind: limit.kind,
              existingExports: refreshedExports, resumeAiOnly: true, originalPath: expectedExport });
            continue;
          }
          skipped.push({ filePath, reason: `original md already final; size=${finalSize} chars=${finalContent.length}` });
          continue;
        }
      } catch (readErr) {
        log(`SCAN_READ_EXISTING_MD_WARN for ${filePath}: ${readErr.message}`);
      }
    }
    if (finalExportExists && (companionExportExists || hasGuideMarkdown)) {
      const htmlPath = path.join(CONFIG.targetDir, deepSeekHtmlNameFromOriginal(expectedExport));
      if (CONFIG.deepSeekEnabled && (!fs.existsSync(htmlPath) || fs.statSync(htmlPath).size === 0)) {
        candidates.push({ filePath, stem, size: stat.size, kind: limit.kind,
          existingExports: refreshedExports, resumeAiOnly: true, originalPath: expectedExport });
        continue;
      }
      skipped.push({ filePath, reason: 'export already exists; kept in place' });
      continue;
    }
    candidates.push({ filePath, stem, size: stat.size, kind: limit.kind, existingExports: refreshedExports });
  }
  return { candidates: candidates.slice(0, CONFIG.maxFiles), skipped };
}

function findExistingExportFiles(stem) {
  const exportExts = new Set(['.md', '.docx', '.txt', '.pdf', '.srt']);
  return fs.readdirSync(CONFIG.targetDir)
    .filter(name => exportExts.has(path.extname(name).toLowerCase()) && isExportForStem(name, stem))
      .map(name => path.join(CONFIG.targetDir, name))
      .filter(exportPath => fs.statSync(exportPath).isFile() && fs.statSync(exportPath).size > 0);
}

function cleanupOrphanExportFiles() {
  const exportExts = new Set(['.md', '.docx', '.txt', '.pdf', '.srt']);
  const exports = fs.readdirSync(CONFIG.targetDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && exportExts.has(path.extname(entry.name).toLowerCase()))
    .map(entry => path.join(CONFIG.targetDir, entry.name))
    .filter(exportPath => fs.statSync(exportPath).size > 0)
    .filter(exportPath => !hasSourceMediaForExport(exportPath));
  if (!exports.length) return;
  addDerivedMarkdownFromDocx(exports);
  log(`ORPHAN_EXPORTS_FOUND count=${exports.length} (kept in place; no archive move)`);
}

function hasSourceMediaForExport(exportPath) {
  const exportStem = stripExportSuffix(path.basename(exportPath, path.extname(exportPath)));
  return fs.readdirSync(CONFIG.targetDir, { withFileTypes: true })
    .some(entry => entry.isFile()
      && mediaLimitForExt(path.extname(entry.name).toLowerCase())
      && path.basename(entry.name, path.extname(entry.name)) === exportStem);
}

function stripExportSuffix(name) {
  return name
    .replace(/_\u5bfc\u56fe(?:_\d+)?$/u, '')
    .replace(/_\u539f\u6587\u5bfc\u8bfb(?:_\d+)?$/u, '')
    .replace(/_\u5bfc\u8bfb(?:_\d+)?$/u, '')
    .replace(/_\u539f\u6587(?:_\d+)?$/u, '');
}

function isExportForStem(name, stem) {
  const ext = path.extname(name).toLowerCase();
  if (!['.md', '.docx', '.txt', '.pdf', '.srt'].includes(ext)) return false;
  return stripExportSuffix(path.basename(name, ext)) === stem;
}

function printPlan(candidates, skipped) {
  console.log('\n=== Qianwen AudioRead Auto Transcribe ===');
  console.log(`Target: ${CONFIG.targetDir}`);
  console.log(`Pending: ${candidates.length}`);
  candidates.forEach((item, index) => {
    console.log(`${index + 1}. ${path.basename(item.filePath)} [${item.kind}] (${(item.size / 1024 / 1024).toFixed(2)} MB)`);
  });
  if (skipped.length) {
    console.log('\nSkipped:');
    skipped.forEach(item => console.log(`- ${path.basename(item.filePath)}: ${item.reason}`));
  }
  console.log('');
}

async function confirmRun(candidates) {
  if (!candidates.length) return false;
  if (CONFIG.yes) return true;
  const answer = await ask('Start upload and export? Type Y and press Enter to continue, anything else cancels: ');
  return answer.toLowerCase() === 'y';
}

async function openPage(context) {
  const page = CONFIG.taskMode ? await context.newPage() : context.pages().find(p => p.url().includes('qianwen.com'))
    || context.pages()[0]
    || await context.newPage();
  page.setDefaultTimeout(30000);
  await page.setViewportSize({ width: 1440, height: 1000 }).catch(() => {});
  await applyLowResourcePageSettings(page);
  if (!CONFIG.headless) await page.bringToFront();
  await ensureAudioReadPage(page);
  return page;
}

function getChromeProfileProcessCommandLines(profilePath) {
  if (process.platform !== 'win32' || !profilePath) return [];
  const escapedProfile = String(profilePath).replace(/"/g, '`"');
  const result = runPowerShell(`
$ErrorActionPreference = "SilentlyContinue"
$profilePath = "${escapedProfile}"
Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -match "^(chrome|chrome.exe|msedge|msedge.exe)$" -and
    $_.CommandLine -like "*$profilePath*"
  } | Select-Object -ExpandProperty CommandLine
`);
  if (result.error) {
    log(`CHROME_PROFILE_PROCESS_SCAN_WARNING ${result.error.message}`);
    return [];
  }
  return String(result.stdout || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

async function findReusableQianwenCdpUrl(profilePath = CONFIG.chromeBaseProfile || CONFIG.chromeProfile) {
  const {findReusableCdpUrl} = require('./lib/chrome-session-policy.cjs');
  const preferred = CONFIG.taskMode && process.env.QW_CHROME_DEBUG_PORT
    ? [CONFIG.qianwenDebugPort]
    : [CONFIG.qianwenDebugPort, 9222, 9330, 9334, 9338];
  const found = await findReusableCdpUrl({profilePath, preferredPorts: preferred, timeoutMs: 2000, fetchImpl: fetch, includeActivePort: !(CONFIG.taskMode && process.env.QW_CHROME_DEBUG_PORT)});
  if (found) {
    log(`Reusing existing Chrome CDP session for persistent profile on port ${found.port}.`);
    return found.cdpUrl;
  }
  if (CONFIG.taskMode && process.env.QW_CHROME_DEBUG_PORT) return null;
  // WMI is a last resort only. It has no diagnostic value when it hangs, so cap it.
  const processCommandLines = getChromeProfileProcessCommandLines(profilePath);
  const ports = collectProfileDebugPorts({
    fixedPorts: preferred,
    profilePath,
    processCommandLines,
  });
  for (const port of ports) {
    const url = await require('./lib/chrome-session-policy.cjs').probeCdpUrl(port, {timeoutMs: 2000, fetchImpl: fetch});
    if (url) {
      log(`Reusing existing Chrome CDP session discovered on port ${port}.`);
      return url;
    }
  }
  return null;
}
async function launchPersistentChrome(profilePath) {
  const owner=await require('./lib/qianwen-native-browser.cjs').launchNativeQianwen({executablePath:CONFIG.chromePath,profile:profilePath,port:CONFIG.qianwenDebugPort,headless:CONFIG.headless,chromium});
  const context=owner.context;
  context.__qwOwnerClose=owner.close;
  log('QIANWEN_BROWSER native-headed; quiet minimizes only after upload handoff');
  return context;
}

async function openAutomationSession() {
  const profilePath = CONFIG.chromeBaseProfile || CONFIG.chromeProfile;
  log('QIANWEN_STAGE 正在连接已重置并启动的千问浏览器');
  let reusableCdpUrl = await findReusableQianwenCdpUrl(profilePath);
  if (!reusableCdpUrl && CONFIG.taskMode && process.env.QW_CHROME_DEBUG_PORT) {
    reusableCdpUrl = CONFIG.cdpUrl;
    log('QIANWEN_STAGE 使用任务浏览器端口 ' + CONFIG.qianwenDebugPort + '，不另启第二个 Chrome');
  }
  const session = chooseChromeSession({ reusableCdpUrl, profilePath });
  const setupContextDownloads = async (browser, context) => {
    await context.addInitScript(() => {
      // Keep export popups alive until Chrome has committed the download.
      // Do not recursively re-wrap close on DOMContentLoaded or close any
      // working page from the Node download observer.
      if (window.opener) {
        try {
          if (window.opener.__qwDownloadGuardActive) {
            const originalClose = window.close.bind(window);
            window.close = () => { if (window.__qwAllowClose) return originalClose(); };
          }
        } catch (_) {}
      }
      const originalOpen = window.open;
      window.open = function () {
        const popup = originalOpen.apply(this, arguments);
        if (popup && window.__qwDownloadGuardActive) {
          try {
            const close = popup.close.bind(popup);
            popup.close = () => { if (popup.__qwAllowClose) return close(); };
          } catch (_) {}
        }
        return popup;
      };
    }).catch(err => log(`INIT_SCRIPT_HOOK_WARNING ${err.message}`));
    try {
      const client = await boundedCall(async()=>context.newCDPSession(context.pages()[0] || await context.newPage()),{timeoutMs:15000,label:'千问下载通道'});
      try {
        await client.send('Browser.setDownloadBehavior', {
          behavior: 'allow', downloadPath: CONFIG.targetDir, eventsEnabled: true,
        });
        log('GLOBAL_BROWSER_DOWNLOAD_PATH applied');
      } finally { await client.detach().catch(() => {}); }
    } catch (err) { log(`BROWSER_CDP_DOWNLOAD_WARNING ${err.message}`); }
  };
  if (session.kind === "cdp") {
    try {
      log(`Reusing logged-in Chrome CDP session: ${session.cdpUrl}`);
      const browser = await chromium.connectOverCDP(session.cdpUrl, { timeout: 20000 });
      if (CONFIG.headless) browser.__lumiQuietPort = CONFIG.qianwenDebugPort;
      const context = browser.contexts()[0] || await browser.newContext({ acceptDownloads: true });
      await setupContextDownloads(browser, context);
      context.__downloadGuard = attachDownloadGuard(context);
      const page = await openPage(context);
      return { context, page, close: async () => {
        try { context.__downloadGuard && await context.__downloadGuard.stop(); } catch (e) {}
        if(CONFIG.headless&&!page.isClosed())await boundedCall(()=>minimizeGeminiWindow(browser,page),{timeoutMs:10000,label:'千问导出后恢复静默'}).catch(error=>log('QIANWEN_EXPORT_QUIET_WARNING '+error.message.split('\n')[0]));
        if (CONFIG.taskMode) await boundedCall(()=>page.close(),{timeoutMs:8000,label:'千问任务页关闭'}).catch(() => {});
        // Playwright's CDP browser.close disconnects its transport, not the
        // service-owned browser (verified in the bundled Chromium transport).
        await browser.close().catch(() => {});
      } };
    } catch (error) {
      log(`CDP_REUSE_FAILED ${error.message}`);
      if (CONFIG.taskMode && process.env.QW_CHROME_DEBUG_PORT) {
        for (let attempt = 2; attempt <= 3; attempt++) {
          log(`QIANWEN_STAGE 任务浏览器连接失败，重试 ${attempt}/3`);
          await sleep(1500);
          try {
            const browser = await chromium.connectOverCDP(session.cdpUrl, { timeout: 20000 });
      if (CONFIG.headless) browser.__lumiQuietPort = CONFIG.qianwenDebugPort;
            const context = browser.contexts()[0] || await browser.newContext({ acceptDownloads: true });
            await setupContextDownloads(browser, context);
            context.__downloadGuard = attachDownloadGuard(context);
            const page = await openPage(context);
            return { context, page, close: async () => {
              try { context.__downloadGuard && await context.__downloadGuard.stop(); } catch (e) {}
              if(CONFIG.headless&&!page.isClosed())await boundedCall(()=>minimizeGeminiWindow(browser,page),{timeoutMs:10000,label:'千问导出后恢复静默'}).catch(error=>log('QIANWEN_EXPORT_QUIET_WARNING '+error.message.split('\n')[0]));
              if (CONFIG.taskMode) await boundedCall(()=>page.close(),{timeoutMs:8000,label:'千问任务页关闭'}).catch(() => {});
              await boundedCall(()=>browser.close(),{timeoutMs:10000,label:'千问 CDP 断开'}).catch(() => {});
            } };
          } catch (retryError) {
            log(`CDP_REUSE_RETRY_FAILED ${retryError.message}`);
          }
        }
        throw new Error('无法连接已启动的千问浏览器（端口 '+CONFIG.qianwenDebugPort+'）。未再启动第二个 Chrome。请重试转写，程序会先清理旧进程再干净启动，登录状态保留。原因：'+String(error.message).split('\n')[0].slice(0,240));
      }
    }
  }
  if (!fs.existsSync(CONFIG.chromePath)) {
    throw new Error(`Chrome not found: ${CONFIG.chromePath}`);
  }
  CONFIG.chromeProfile = profilePath;
  fs.mkdirSync(CONFIG.chromeProfile, { recursive: true });
  log(`Starting native Chrome with persistent profile (no temporary debug port): ${CONFIG.chromeProfile}`);
  const context = await launchPersistentChrome(CONFIG.chromeProfile);
  const browser = context.browser();
  await setupContextDownloads(browser, context);
  context.__downloadGuard = attachDownloadGuard(context);
  const page = await openPage(context);
  return {
    context,
    page,
    close: async () => { try { context.__downloadGuard && await context.__downloadGuard.stop(); } catch (e) {} await (context.__qwOwnerClose ? context.__qwOwnerClose() : context.close()); },
  };
}

async function pageHasAudioReadSurface(page) {
  return withTimeout(page.evaluate(() => {
    const body = document.body?.innerText || '';
    return !!document.querySelector('input[type=file]')
      || body.includes('AudioRead')
      || body.includes('音视频速读')
      || body.includes('最近记录');
  }), 15000, '检查千问转写页是否就绪超时').catch(() => false);
}

async function ensureAudioReadPage(page) {
  const url = page.url();
  const isTargetUrl = url.startsWith(CONFIG.url);
  if (isTargetUrl && await pageHasAudioReadSurface(page)) {
    await page.evaluate(() => { window.__qwDownloadGuardActive = true; }).catch(() => {});
    return;
  }

  log(`QIANWEN_STAGE 打开千问转写页. currentUrl=${url}`);
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(CONFIG.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      lastError = null;
    } catch (err) {
      lastError = err;
      log(`Page navigation warning (attempt ${attempt}/2): ${err.message}`);
      if (attempt === 1) await sleep(2000);
    }
    const ready = await page.waitForFunction(() => {
      const body = document.body?.innerText || '';
      return !!document.querySelector('input[type=file]')
        || body.includes('AudioRead')
        || body.includes('音视频速读')
        || body.includes('最近记录');
    }, { timeout: 30000 }).then(() => true).catch(() => false);
    if (ready) {
      await page.evaluate(() => { window.__qwDownloadGuardActive = true; }).catch(() => {});
      log('QIANWEN_STAGE 千问转写页已就绪');
      return;
    }
  }
  await saveDebugSnapshot(page, 'audioread-open-timeout', { force: true }).catch(() => {});
  throw new Error('打开千问转写页超时或页面未出现上传/记录区域。请检查网络和千问登录后重试。' + (lastError ? ' 原因：' + String(lastError.message).split('\n')[0].slice(0, 200) : ''));
}

async function saveDebugSnapshot(page, label, options = {}) {
  if (CONFIG.lowResourceMode && !options.force) {
    log(`DEBUG_SNAPSHOT_SKIPPED_LOW_RESOURCE ${label}`);
    return;
  }
  try {
    fs.mkdirSync(CONFIG.debugDir, { recursive: true });
    const base = debugName(label);
    const screenshotPath = path.join(CONFIG.debugDir, `${base}.png`);
    const textPath = path.join(CONFIG.debugDir, `${base}.txt`);
    await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
    const summary = await page.evaluate(() => {
      const visible = el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const items = [...document.querySelectorAll('button,[role=button],li,[role=menuitem],.ant-select-item,div,span')]
        .filter(visible)
        .map(el => {
          const rect = el.getBoundingClientRect();
          const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
          const cls = el.className?.toString?.() || '';
          const title = el.getAttribute?.('title') || '';
          const aria = el.getAttribute?.('aria-label') || '';
          return { text, cls, title, aria, rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height } };
        })
        .filter(item => item.text || item.title || item.aria)
        .slice(0, 220);
      return { url: location.href, title: document.title, bodyText: (document.body?.innerText || '').slice(0, 5000), items };
    }).catch(err => ({ error: err.message }));
    fs.writeFileSync(textPath, JSON.stringify(summary, null, 2), 'utf8');
    log(`DEBUG_SNAPSHOT ${label} screenshot=${screenshotPath} dom=${textPath}`);
  } catch (err) {
    log(`DEBUG_SNAPSHOT_FAILED ${label}: ${err.message}`);
  }
}

async function ensurePageReady(page) {
  await ensureAudioReadPage(page);
  const hasInput = await page.locator('input[type=file]').count().catch(() => 0);
  if (hasInput > 0) return;
  await waitForEnter('Upload control was not found. Please log in to Qianwen in the opened Chrome window and open the AudioRead page.');
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const retryInput = await page.locator('input[type=file]').count().catch(() => 0);
  if (retryInput <= 0) {
    await saveDebugSnapshot(page, 'upload-input-missing', { force: true });
    throw new Error('Still cannot find upload input after login/page preparation.');
  }
}

async function clickConfirm(page) {
  const confirm=page.getByRole('button',{name:/^确\s*认$/});
  if(await confirm.count()!==1)throw Error('千问上传确认按钮不唯一或尚未就绪；未提交。');
  await confirm.click({timeout:30000});
}

function isClosedTargetError(error) {
  return /Target page, context or browser has been closed|Target closed|Session closed|Browser has been closed|Execution context was destroyed/i.test(String(error?.message || error || ''));
}

async function findRecord(page, stem, options = {}) {
  const spec = matchSpecForStem(stem);
  const allowFallback = !CONFIG.taskMode && !!options.allowFallback;
  spec.strictIdentity=CONFIG.taskMode;
  const evalKey = `${stem}::${allowFallback ? '1' : '0'}`;
  const inFlight = page && typeof page === 'object' ? page.__qwPendingFindRecord : null;
  let evalPromise;
  if (inFlight && inFlight.key === evalKey && !page.isClosed?.()) {
    evalPromise = inFlight.promise;
  } else {
    evalPromise = page.evaluate(({ spec, allowFallback }) => {
    const normalize = value => String(value || '')
      .toLowerCase()
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/\s+/g, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/[.…·•_\-()[\]（）【】《》,，.。!！?？:：;；'"“”‘’]/g, '');
    const extractRowIds = text => {
      const bvMatch = String(text || '').match(/BV[0-9A-Za-z]{10}/g);
      const avMatch = String(text || '').match(/av\d+/gi);
      const dateMatch = String(text || '').match(/(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})/);
      // V18d: 分P号提取
      let pNum = null;
      const s = String(text || '');
      const pM = s.match(/[_\-\s]p(\d{1,3})(?![a-zA-Z0-9])/i);
      if (pM) pNum = parseInt(pM[1], 10);
      if (pNum == null) {
        const pM2 = s.match(/第\s*(\d{1,3})\s*[pP集话期]/);
        if (pM2) pNum = parseInt(pM2[1], 10);
      }
      return {
        bvIds: bvMatch || [],
        avIds: avMatch ? avMatch.map(a => a.toLowerCase()) : [],
        dateToken: dateMatch ? `${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}` : null,
        pNum,
      };
    };
    const hasAnyBv = (spec.bvIds && spec.bvIds.length > 0) || (spec.avIds && spec.avIds.length > 0);
    const visible = el => {
      const rect = el.getBoundingClientRect();
      return rect.width >= 120 && rect.height >= 18 && rect.top < innerHeight + 200 && rect.bottom > -50;
    };
    const hasActionIcon = el => {
      const rect = el.getBoundingClientRect();
      return [...el.querySelectorAll('svg,button,[role=button],span')]
        .some(node => {
          const r = node.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          return r.x > rect.x + Math.min(rect.width * 0.45, 520);
        });
    };
    const hasRowMenuIcon = el => [...el.querySelectorAll('svg,button,[role=button],span')]
      .some(node => {
        const r = node.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const parts = [];
        let cur = node;
        for (let i = 0; cur && i < 4; i += 1, cur = cur.parentElement) {
          parts.push(cur.className?.toString?.() || '');
          parts.push(cur.getAttribute?.('aria-label') || '');
          parts.push(cur.getAttribute?.('title') || '');
          parts.push(cur.getAttribute?.('data-icon') || '');
        }
        const meta = parts.join(' ').toLowerCase();
        return /dropdown-trigger|optionicon|more|ellipsis|menu|anticon-more|\u66f4\u591a/.test(meta);
      });
    const seedNodes = [...document.querySelectorAll('.rowTitle .titleContent, tr, [class*=record], [class*=Record], [class*=list-item], [class*=listItem], [class*=audio-read], [class*=audioread], li')];
    const seeded = [];
    for (const node of seedNodes) {
      let el = node.classList?.contains('titleContent') ? node.parentElement : node;
      for (let i = 0; el && i < 8; i += 1, el = el.parentElement) {
        const rect = el.getBoundingClientRect();
        if (rect.width >= 120 && rect.height >= 18 && rect.height <= 240) { seeded.push(el); break; }
      }
    }
    const unique = [];
    const seen = new Set();
    for (const el of (seeded.length ? seeded : [...document.querySelectorAll('tr, [class*=row], [class*=record], [class*=item], li')])) {
      if (seen.has(el)) continue; seen.add(el); unique.push(el);
    }
    if (!unique.length) {
      for (const el of document.querySelectorAll('div')) {
        if (unique.length >= 400) break;
        if (visible(el)) unique.push(el);
      }
    }
    const all = unique.filter(visible)
      .map(el => {
        const rect = el.getBoundingClientRect();
        const text = (el.innerText || '').trim();
        const rowTitle=(el.querySelector('.rowTitle .titleContent')?.innerText||text.split('\n')[0]).trim();
        const normalized = normalize(text);
        const rowIds = extractRowIds(text);
        // === BV/av 强制精确匹配 ===
        // 1) 若 stem 含 BV 号但行里有 *不同* 的 BV 号 → 直接排除 (tokenScore=0)
        // 2) 若 stem 含 BV 号且行里有 *相同* 的 BV 号 → 奖励巨分
        let bvMismatch = false;
        let bvMatchScore = 0;
        if (spec.bvIds && spec.bvIds.length > 0) {
          const rowBvSet = new Set(rowIds.bvIds);
          const specBvSet = new Set(spec.bvIds);
          const anyBvInRow = rowBvSet.size > 0;
          const hasExactBv = spec.bvIds.some(bv => rowBvSet.has(bv));
          if (anyBvInRow && !hasExactBv) {
            // 行里有BV号但和目标不同 → 强排除（防止标题前缀相似错配）
            bvMismatch = true;
          }
          if (hasExactBv) {
            bvMatchScore += 100000;
          }
        }
        if (spec.avIds && spec.avIds.length > 0) {
          const rowAvSet = new Set(rowIds.avIds);
          const anyAvInRow = rowAvSet.size > 0;
          const hasExactAv = spec.avIds.some(av => rowAvSet.has(av));
          if (anyAvInRow && !hasExactAv) {
            bvMismatch = true;
          }
          if (hasExactAv) {
            bvMatchScore += 100000;
          }
        }
        // V18d: 同一BV多P区分（_p1/_p2/.../第N集）
        // 规则：如果spec声明了p号，且row也声明了p号，必须相等；否则排除。
        //       只有一方有p号允许通过（fallback）。
        if (bvMatchScore > 0 && typeof spec.pNum === 'number' && typeof rowIds.pNum === 'number') {
          if (spec.pNum !== rowIds.pNum) {
            bvMismatch = true;
          } else {
            bvMatchScore += 10000;   // p号精确命中再加小数量级奖励
          }
        }
        let tokenScore = 0;
        if(spec.strictIdentity && normalize(rowTitle)!==spec.normalized)bvMismatch=true;
        if (!bvMismatch) {
          for (const token of spec.tokens) {
            if (normalized.includes(token)) tokenScore = Math.max(tokenScore, token.length);
          }
          if (text.includes(spec.raw)) tokenScore = Math.max(tokenScore, 1000);
          if (spec.baseNormalized && normalized.includes(spec.baseNormalized) && !normalized.includes(spec.normalized)) {
            tokenScore = 0;
          }
          // 日期匹配加分
          if (spec.dateToken && rowIds.dateToken && spec.dateToken === rowIds.dateToken) {
            tokenScore = Math.max(tokenScore, 500);
          }
          // BV/av 精确匹配巨分奖励叠加到 tokenScore
          if (bvMatchScore > 0) {
            tokenScore = Math.max(tokenScore, bvMatchScore);
          }
        }
        // 若 stem 含 BV/av，但行没有任何 BV 号且也没 token 命中，也允许（fallback 兜底场景）
        // 只有明确存在不同 BV/av 号时才 bvMismatch 强制为 0
        const action = hasActionIcon(el);
        const menuAction = hasRowMenuIcon(el);
        const sizePenalty = Math.min(text.length, 3000) / 1000 + Math.abs(rect.height - 88) / 100;
        return {
          text,
          title:rowTitle,
          rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
          tokenScore,
          action,
          menuAction,
          score: tokenScore * 100 + (menuAction ? 800 : 0) + (action ? 50 : 0) + Math.min(rect.width, 1200) / 20 - sizePenalty,
          debug: { bvMismatch, bvMatchScore, rowBv: rowIds.bvIds, specBv: spec.bvIds }
        };
      })
      .filter(item => item.text && item.text.length < 2200 && item.rect.h <= 240 && item.rect.w <= 1250);

    const matched = all
      .filter(item => item.tokenScore > 0)
      .sort((a, b) => b.score - a.score || a.text.length - b.text.length)[0];
    if (matched) return { ...matched, match: 'token' };

    if (!allowFallback) return null;
    const fallback = all
      .filter(item => (item.menuAction || item.action) && item.text.length < 1200)
      .sort((a, b) => Number(b.menuAction) - Number(a.menuAction) || b.rect.y - a.rect.y || a.text.length - b.text.length)[0];
    return fallback ? { ...fallback, match: 'fallback-latest-action-row' } : null;
    }, { spec, allowFallback });
    evalPromise.catch(() => {});
    if (page && typeof page === 'object') {
      const entry = { key: evalKey, promise: evalPromise };
      page.__qwPendingFindRecord = entry;
      evalPromise.finally(() => {
        if (page.__qwPendingFindRecord === entry) page.__qwPendingFindRecord = null;
      }).catch(() => {});
    }
  }
  const record = await withTimeout(evalPromise, 45000, '查找千问转写记录超时');

  if (record) {
    log(`Record candidate for ${stem}: match=${record.match} score=${record.score?.toFixed?.(1) || record.score} rect=${JSON.stringify(record.rect)} text=${record.text.slice(0, 180).replace(/\s+/g, ' ')}`);
  }
  return record;
}

async function waitForCompletedRecord(page, stem) {
  const deadline = Date.now() + 30 * 60 * 1000;
  while (Date.now() < deadline) {
    const record = await findRecord(page, stem, { allowFallback: true });
    if (record) {
      log(`Record found for ${stem}: ${record.text.slice(0, 160).replace(/\s+/g, ' ')}`);
      const hasMore = await getMoreIconPoint(page, stem);
      if (hasMore) return record;
    } else {
      log(`Waiting for record: ${stem}`);
    }
    await sleep(15000);
  }
  throw new Error(`Timed out waiting for transcription record: ${stem}`);
}

async function findExportableRecord(page, stem, options = {}) {
  await ensureAudioReadPage(page);
  const record = await findRecord(page, stem, { allowFallback: !!options.allowFallback });
  if (!record || ['pending','failed'].includes(recordState(record.text).kind)) return null;
  const point = await getMoreIconPoint(page, stem, record);
  if (!point) return null;
  const hasExport = await probeExportMenu(page, point);
  if (!hasExport) return null;
  return { record, point };
}

async function waitForExportableRecord(page, stem, timeoutMs = CONFIG.transcriptionWaitMs, options = {}) {
  const started=Date.now(),deadline=started+timeoutMs;
  const maxTransientErrors=12,maxSessionRecoveries=3;
  let currentPage=page,snapshots=0,lastState='记录尚未出现',transientErrors=0,lastRefresh=started;
  let sessionRecoveries=options.alreadyRecovered?1:0,sawRecordEver=false;
  let recoveredAt=options.alreadyRecovered?started:null,postRecoveryReloaded=false;
  while(Date.now()<deadline) {
    try {
      const record=await findRecord(currentPage,stem,{allowFallback:false});
      if(record)sawRecordEver=true;
      const state=recordState(record?.text);
      lastState=record?state.label:'记录尚未出现';
      if(CONFIG.headless&&record&&state.kind!=='failed'&&state.kind!=='unknown'&&!state.label.startsWith('上传中')&&!currentPage.__qwQuietMinimized&&!currentPage.__qwExportInteractive){
        currentPage.__qwQuietMinimized=true;
        try{await boundedCall(()=>minimizeGeminiWindow(currentPage.context().browser(),currentPage),{timeoutMs:10000,label:'千问上传后静默'});log('QIANWEN_UPLOAD_HANDOFF 已离开上传阶段，窗口已最小化');}
        catch(error){log('QIANWEN_QUIET_WARNING 无法最小化，保持窗口并继续转写：'+error.message.split('\n')[0]);}
      }
      if(!record&&recoveredAt!==null&&!sawRecordEver&&options.uploadedInThisAttempt){
        const sinceRecover=Date.now()-recoveredAt;
        if(sinceRecover>=15000&&!postRecoveryReloaded&&currentPage?.reload){
          postRecoveryReloaded=true;
          log(`TRANSCRIPTION_RECOVERY_REFRESH ${stem}: refresh Qianwen list after page reconnect`);
          await currentPage.reload({waitUntil:'domcontentloaded',timeout:30000}).catch(()=>{});
          await sleep(Math.min(1500,Math.max(0,deadline-Date.now())));
          continue;
        }
        if(sinceRecover>=45000&&(postRecoveryReloaded||!currentPage?.reload)){
          throw Object.assign(new Error(`千问上传期间页面断开且云端未出现记录：${stem}，自动重试上传。`),{code:'QIANWEN_UPLOAD_FAILED'});
        }
      }
      if(state.kind==='pending'&&!state.label.startsWith('上传中')&&currentPage.reload&&Date.now()-lastRefresh>=120000){
        lastRefresh=Date.now();log(`TRANSCRIPTION_REFRESH ${stem}: refresh pending cloud status`);
        await currentPage.reload({waitUntil:'domcontentloaded',timeout:30000});
        await sleep(1000);continue;
      }
      if(state.kind==='failed')throw Object.assign(new Error(`千问云端转写失败：${stem}，${state.label}。媒体文件保留，请检查千问记录后重试转写。`),{code:state.label.startsWith('上传失败')?'QIANWEN_UPLOAD_FAILED':'TRANSCRIPTION_FAILED'});
      if(state.kind!=='pending') {
        const exportable=await findExportableRecord(currentPage,stem,{allowFallback:false});
        if(!exportable&&record&&state.kind==='ready'){log(`TRANSCRIPTION_READY_DOM ${stem}: completed record; native export unavailable`);return{record,point:null,domOnly:true};}
        if(exportable){log(`Exportable record found for ${stem}: ${exportable.record.text.slice(0,160).replace(/\s+/g,' ')}`);return exportable;}
      }
      transientErrors=0;
    }catch(error) {
      if(['TRANSCRIPTION_FAILED','QIANWEN_UPLOAD_FAILED'].includes(error.code))throw error;
      if((isClosedTargetError(error)||currentPage?.isClosed?.())&&options.session&&sessionRecoveries<maxSessionRecoveries){
        sessionRecoveries+=1;
        log(`TRANSCRIPTION_SESSION_RECOVER ${sessionRecoveries}/${maxSessionRecoveries} ${stem}: ${String(error.message||error).split('\n')[0]}`);
        currentPage=await recoverPage(options.session);
        options.onPageRecovered?.(currentPage);
        transientErrors=0;recoveredAt=Date.now();postRecoveryReloaded=false;
        lastState='页面断开，已自动重连检查';
        log(`TRANSCRIPTION_SESSION_RECOVERED ${sessionRecoveries}/${maxSessionRecoveries} ${stem}: 页面已重新连接，继续检查千问转写状态`);
        await sleep(Math.min(3000,Math.max(0,deadline-Date.now())));
        continue;
      }
      if(currentPage?.isClosed?.())throw error;
      if(!/Timeout|超时|net::|ECONN|navigation/i.test(error.message)||++transientErrors>maxTransientErrors)throw error;
      lastState='页面暂时不可用，重试检查';
      log(`TRANSCRIPTION_POLL_RETRY ${transientErrors}/${maxTransientErrors} ${stem}: ${error.message}`);
    }
    log(`TRANSCRIPTION_WAIT elapsedSeconds=${Math.floor((Date.now()-started)/1000)} budgetMinutes=${Math.ceil(timeoutMs/60000)} state=${lastState} task=${stem}`);
    if(snapshots<2 && Date.now()+60000<deadline){snapshots++;await saveDebugSnapshot(currentPage,`waiting-exportable-${snapshots}-${stem}`).catch(()=>{});}
    await sleep(Math.min(10000,Math.max(0,deadline-Date.now())));
  }
  await saveDebugSnapshot(currentPage,`timeout-exportable-${stem}`,{force:true}).catch(()=>{});
  throw Object.assign(new Error(`千问转写等待超时：${stem}，已等待 ${Math.ceil(timeoutMs/60000)} 分钟，最后状态：${lastState}。未导出未完成内容，媒体文件保留；云端完成后可重试导出。`),{code:'TRANSCRIPTION_TIMEOUT'});
}

async function ensureExportInteraction(page) {
  if(!CONFIG.headless||page.__qwExportInteractive)return;
  await boundedCall(()=>restoreGeminiWindow(page.context().browser(),page,{offscreen:true}),{timeoutMs:10000,label:'千问导出窗口离屏准备'});
  page.__qwQuietMinimized=false;page.__qwExportInteractive=true;
  log('QIANWEN_EXPORT_WINDOW 导出交互在离屏后台窗口完成，不弹窗打扰');
}

async function scrollRecordActionIntoView(page,stem,record) {
  const spec=matchSpecForStem(stem);
  const found=await page.evaluate(({spec,record})=>{
    const normalize=value=>String(value||'').toLowerCase().replace(/\.[a-z0-9]+$/i,'').replace(/\s+/g,'').replace(/[\\/:*?"<>|]/g,'').replace(/[.…·•_\-()[\]（）【】《》,，.。!！?？:：;；'"“”‘’]/g,'');
    const exact=[...document.querySelectorAll('.rowTitle .titleContent')].filter(el=>normalize(el.innerText)===spec.normalized);
    let rows=exact.map(el=>el.closest('.row-box-line,tr,li')||el.parentElement);
    if(!rows.length)rows=[...document.querySelectorAll('.row-box-line,tr,li,[class*=record]')].filter(el=>normalize((el.innerText||'').split('\n')[0])===spec.normalized);
    rows=[...new Set(rows)].filter(el=>el&&el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0);
    if(record?.rect)rows.sort((a,b)=>{const distance=el=>{const r=el.getBoundingClientRect();return Math.abs(r.x-record.rect.x)+Math.abs(r.y-record.rect.y)+Math.abs(r.width-record.rect.w);};return distance(a)-distance(b);});
    const row=rows[0];if(!row)return false;
    const action=row.querySelector('.ant-dropdown-trigger,[class*="optionIcon"],[aria-label="更多"],[aria-label="更多操作"]')||row;
    action.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    return true;
  },{spec,record});
  if(found)await page.waitForTimeout(150);
  return found;
}

async function findMoreIconPointOnce(page, stem, record = null) {
  record=record||await findRecord(page,stem,{allowFallback:false});
  if(!record||!await scrollRecordActionIntoView(page,stem,record))return null;
  record=await findRecord(page,stem,{allowFallback:false});
  if(!record)return null;
  const spec = matchSpecForStem(stem);
  const point = await page.evaluate(({ spec, record }) => {
    const normalize = value => String(value || '')
      .toLowerCase()
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/\s+/g, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/[.…·•_\-()[\]（）【】《》,，.。!！?？:：;；'"“”‘’]/g, '');
    let rowRect = record?.rect || null;
    if (!rowRect) {
      const matched = [...document.querySelectorAll('tr, [class*=row], [class*=record], [class*=item], li, div')]
        .map(el => {
          const rect = el.getBoundingClientRect();
          const text = (el.innerText || '').trim();
          const normalized = normalize(text);
          const score = spec.tokens.reduce((best, token) => normalized.includes(token) ? Math.max(best, token.length) : best, 0);
          return { el, rect, text, score };
        })
        .filter(x => x.score > 0 && x.rect.width >= 120 && x.rect.height >= 18)
        .sort((a, b) => b.score - a.score || a.text.length - b.text.length)[0];
      if (matched) rowRect = { x: matched.rect.x, y: matched.rect.y, w: matched.rect.width, h: matched.rect.height };
    }
    if (!rowRect) return null;

    const cy = rowRect.y + rowRect.h / 2;
    const rowLeft = rowRect.x;
    const rowRight = rowRect.x + rowRect.w;
    const controls = [...document.querySelectorAll('svg,button,[role=button],span')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        const parts = [];
        let cur = el;
        for (let i = 0; cur && i < 5; i += 1, cur = cur.parentElement) {
          parts.push(cur.className?.toString?.() || '');
          parts.push(cur.getAttribute?.('aria-label') || '');
          parts.push(cur.getAttribute?.('title') || '');
          parts.push(cur.getAttribute?.('data-icon') || '');
          parts.push(cur.innerText || '');
        }
        const meta = parts.join(' ').toLowerCase();
        return { el, rect, meta, text: (el.innerText || '').replace(/\s+/g, ' ').trim() };
      })
      .filter(x => {
        const centerY = x.rect.y + x.rect.height / 2;
        const centerX = x.rect.x + x.rect.width / 2;
        return x.rect.width > 0
          && x.rect.height > 0
          && Math.abs(centerY - cy) < Math.max(70, rowRect.h * 0.9)
          && centerX > rowLeft + Math.min(260, rowRect.w * 0.35)
          && centerX < rowRight + 80;
      })
      .sort((a, b) => b.rect.x - a.rect.x);
    const isTrash = item => /delete|trash|remove|anticon-delete|\u5220\u9664|\u5783\u573e/.test(item.meta);
    const isMenu = item => /dropdown-trigger|optionicon|more|ellipsis|menu|anticon-more|\u66f4\u591a/.test(item.meta) || item.meta.includes('...');
    const target = controls.find(item => isMenu(item)&&!isTrash(item)) || controls.find(item => !isTrash(item));
    const candidates = controls.slice(0, 8).map(item => ({
      x: item.rect.x,
      y: item.rect.y,
      w: item.rect.width,
      h: item.rect.height,
      text: item.text,
      meta: item.meta.slice(0, 180),
      isTrash: isTrash(item),
      isMenu: isMenu(item),
    }));
    if (!target || isTrash(target)) return { point: null, rowRect, candidates };
    const x=target.rect.x+target.rect.width/2,y=target.rect.y+target.rect.height/2;
    if(x<0||y<0||x>=innerWidth||y>=innerHeight)return {point:null,rowRect,candidates};
    return {
      point: { x, y },
      rowRect,
      candidates,
    };
  }, { spec, record });

  if (point?.candidates) {
    log(`More candidates for ${stem}: ${JSON.stringify(point.candidates)}`);
  }
  return point?.point || null;
}

async function getMoreIconPoint(page, stem, record = null) {
  const direct = await findMoreIconPointOnce(page, stem, record);
  if (direct) return direct;
  if (CONFIG.headless && !page.__qwExportInteractive) {
    await ensureExportInteraction(page);
    return await findMoreIconPointOnce(page, stem, null);
  }
  return null;
}

// ================ DOM 抓取写.md 兜底（导出 popup 永久关闭无解时的最终保险） ================
async function clickRecordEnterDetail(page, stem) {
  log(`DOM_FALLBACK enter detail for ${stem}`);
  const hit = await page.evaluate(({stemIn,strictIdentity}) => {
    const normalize = value => String(value || '').toLowerCase()
      .replace(/\s+/g, '').replace(/[\\/:*?"<>|]/g, '')
      .replace(/[.…·•_\-()[\]（）【】《》,，.。!！?？:：;；'"“”‘’]/g, '');
    const targetNorm = normalize(stemIn);
    const bvMatch = stemIn.match(/BV[0-9A-Za-z]{10}/);
    // ========= V14 关键：优先定位「最近记录」容器，在容器内找最小行 =========
    let recordScope = document;
    const recentAnchors = [...document.querySelectorAll('div,section,span,h1,h2,h3,h4')]
      .filter(el => (el.innerText || '').trim().replace(/\s+/g,'').includes('最近记录') && (el.getBoundingClientRect?.().width || 0) > 10);
    if (recentAnchors.length) {
      // 从锚点（"最近记录"4个字）向上找最近的父容器（宽>300，高>100，至少有3个直接子元素）
      for (const anchor of recentAnchors) {
        let cur = anchor;
        for (let i = 0; cur && i < 8; i += 1, cur = cur.parentElement) {
          const cr = cur.getBoundingClientRect?.();
          if (!cr || !cr.width || !cr.height) continue;
          const kids = [...(cur.children || [])].filter(c => c.getBoundingClientRect?.()?.height > 10);
          if (cr.width > 400 && cr.height > 120 && kids.length >= 2) { recordScope = cur; break; }
        }
        if (recordScope !== document) break;
      }
    }
    const scopeEl = (recordScope && recordScope !== document && recordScope.querySelectorAll) ? recordScope : document;
    const rows = [...scopeEl.querySelectorAll('tr,li,[class*=row],[class*=record],[class*=item],[class*=card],[class*=ListItem]')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        // V14：只取真正的「行/卡片」(高 20-200, 宽>250, 面积<半屏)——排除body/超大container误选
        const areaOK = rect.width * rect.height < Math.min(1_200_000, (window.innerWidth * window.innerHeight) * 0.5);
        if (rect.width < 250 || rect.height < 20 || rect.height > 220 || !areaOK) return null;
        const text = (el.innerText || '').trim();
        if (text.length < 8) return null;
        const rowTitle=(el.querySelector('.rowTitle .titleContent')?.innerText||text.split('\n')[0]).trim();
        if(strictIdentity&&normalize(rowTitle)!==targetNorm)return null;
        const n = normalize(text);
        let score = 0;
        for (const len of [48, 32, 20, 12]) {
          if (score === 0 && n.includes(targetNorm.slice(0, len))) score = len;
        }
        if (bvMatch && (text.includes(bvMatch[0]) || n.includes(bvMatch[0].toLowerCase()))) score += 100000;
        // Structural hints rank proven candidates; they must never establish identity.
        if(score===0)return null;
        // 加分：在最近记录容器里（scopeEl != document）
        if (scopeEl !== document) score += 50000;
        // 加分：行内可见编辑/详情/导出图标(典型记录行特征)
        const hasIcons = el.querySelector('svg,[class*=icon],button,[role=button]');
        if (hasIcons) score += 20000;
        return score > 0 ? { el, rect, score, text, hasIcons: !!hasIcons, children: (el.children?.length || 0) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || a.rect.height - b.rect.height || a.children - b.children);
    if (!rows.length) return { error: `no-row in ${scopeEl===document?'wholePage':'RECENT_CONTAINER'}` };
    const row = rows[0];
    const verifiedTitle=row.el.querySelector('.rowTitle .titleContent');
    verifiedTitle?.scrollIntoView?.({block:'center',inline:'nearest',behavior:'instant'});
    const titleRect=verifiedTitle?.getBoundingClientRect?.();
    if(titleRect&&titleRect.width>0&&titleRect.height>0)return {
      x:titleRect.x+titleRect.width/2,y:titleRect.y+titleRect.height/2,
      method:'verified-row-title',rowText:row.text.slice(0,150),
      scope:scopeEl===document?'WHOLE_PAGE':'RECENT_CONTAINER',rowH:row.rect.height,rowW:row.rect.width
    };
    // ====== 在选中的行内，找「进入详情的点」(绝不能点 summaryicon/optionicon/edit/pencil 等) ======
    const controls = [...row.el.querySelectorAll('svg,button,[role=button],span,[class*=icon],a,[class*=title]')]
      .map(el => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.width > 300) return null;
        const parts = [];
        let cur = el;
        for (let i = 0; cur && i < 5; i += 1, cur = cur.parentElement) {
          parts.push(cur.className?.toString?.() || '');
          parts.push(cur.getAttribute?.('aria-label') || '');
          parts.push(cur.getAttribute?.('title') || '');
          parts.push((cur.innerText || '').slice(0, 30));
        }
        const meta = parts.join(' ').toLowerCase();
        return { el, r, meta };
      })
      .filter(Boolean);
    const cy = row.rect.y + row.rect.height / 2;
    const inRow = controls.filter(c => {
      const my = c.r.y + c.r.height / 2;
      return my >= (row.rect.y - 4) && my <= (row.rect.y + row.rect.height + 4);
    });
    const blacklistRe = /summaryicon|edits|pencil|edit|optionicon|trash|delete|remove|menu|dropdown|more|export|download|share|copy|check|\u7f16\u8f91|\u5220\u9664|\u5bfc\u51fa|\u4e0b\u8f7d|\u5206\u4eab|\u590d\u5236|\u66f4\u591a|play|player|audio|start|\u64ad\u653e|\u9884\u89c8/;
    const whitelistRe = /detail|view|see|enter|open|arrow-right|arrowright|chevron|rightangle|title|name|link|\u8be6\u60c5|\u67e5\u770b|\u8fdb\u5165|\u6253\u5f00|\u5c55\u5f00|\u8f6c\u5199|\u6807\u9898/;
    let picked = inRow.find(c => whitelistRe.test(c.meta) && !blacklistRe.test(c.meta));
    if (!picked) {
      // 兜底：点击行标题区域中心（避开左右两侧图标: 左60 右140）
      const safeLeft = row.rect.x + Math.min(80, row.rect.width * 0.12);
      const safeRight = row.rect.x + row.rect.width - Math.min(180, row.rect.width * 0.25);
      const cx = (safeLeft + safeRight) / 2;
      return {
        x: cx,
        y: cy,
        method: 'row-title-center-v14',
        rowText: row.text.slice(0, 150),
        scope: scopeEl===document ? 'WHOLE_PAGE' : 'RECENT_CONTAINER',
        rowH: row.rect.height,
        rowW: row.rect.width
      };
    }
    return {
      x: picked.r.x + picked.r.width / 2,
      y: picked.r.y + picked.r.height / 2,
      method: 'detail-icon-v14',
      rowText: row.text.slice(0, 150),
      meta: picked.meta.slice(0, 80),
      scope: scopeEl===document ? 'WHOLE_PAGE' : 'RECENT_CONTAINER',
      rowH: row.rect.height,
      rowW: row.rect.width
    };
  }, {stemIn:stem,strictIdentity:CONFIG.taskMode});
  if (hit?.error) throw new Error(`DOM_FALLBACK cannot find row for ${stem}: ${hit.error}`);
  log(`DOM_FALLBACK click x=${hit.x.toFixed(1)},y=${hit.y.toFixed(1)} method=${hit.method} scope=${hit.scope} row=${typeof hit.rowW==='number' ? hit.rowW.toFixed(0)+'x'+(hit.rowH||0).toFixed(0) : ''} ${hit.rowText?.slice?.(0,90)||''}`);
  await page.mouse.click(hit.x, hit.y);
  await page.waitForTimeout(3500);
  return hit;
}

async function assertRecordDetailIdentity(page,stem){
  const deadline=Date.now()+15000;
  let detail;
  do {
    detail=await page.evaluate(()=>({title:document.querySelector('input.page-header-left-input,input.editing-title-input')?.value||'',url:location.href}));
    if(matchesRecordTitle(detail.title,stem))return detail;
    // A present but wrong title is never a loading state.
    if(detail.title)break;
    await page.waitForTimeout(500);
  }while(Date.now()<deadline);
  throw new Error(`详情记录来源 identity 不匹配：期望 ${stem}，实际 ${detail.title||'未能确认（详情加载等待15秒）'}。停止读取，避免串入上一任务。`);
}

async function extractTranscriptDomToMarkdown(page, fallbackStem, options = {}) {
  if(CONFIG.taskMode)await assertRecordDetailIdentity(page,fallbackStem);
  // ========== V18 ULTIMATE: 千问转写用虚拟列表（wrapper.sc-bEnJPI 绝对定位 + [data-paragraph-id]） ==========
  // 坑：虚拟列表会回收滚出视口的段！所以必须边滚动边用 Map<paragraphId, {top, speaker, timestamp, text}> 累加收集，
  //     绝对不能滚完后再读DOM（只剩视口附近的10-30段）。
  log(`DOM_FALLBACK expand&scan for ${fallbackStem}`);

  // ===== V18f: Step 0 — 强制切换到「原文」Tab =====
  // 千问效率工作台默认进入详情页停在「AI速读 / 摘要 / 导读」视图，没有[data-paragraph-id]虚拟列表，
  // 抓fallback-doc只能得到AI速读的开头几百字。必须手动切到「原文」Tab才是真正逐段转写。
  // 坑：V18e点错了"导出面板"里的"原文"(出现在>y=450的PanelBodyCompo里)，而真正的顶部Tab在y=80~200。
  //     故V18f策略：只在页面顶部 y<380 区域找可见元素，且width/height有合理尺寸。
  try {
    const switched = await page.evaluate(() => {
      const VIEW_TOP_MAX = 380;            // 只找顶部 Tab 栏区域
      const KEYS = ['原文','完整原文','逐字稿','Transcript'];
      const BLACKLIST = ['摘取原文','保留原文','原文的','原文区域','双语显示']; // 中部设置里的短语
      const isect = (a,b) => !(a.right<b.left||a.left>b.right||a.bottom<b.top||a.top>b.bottom);
      const vp = { top: 0, left: 0, width: innerWidth, height: innerHeight, right: innerWidth, bottom: VIEW_TOP_MAX };

      // 第一步：先收集全部可见元素
      const all = document.querySelectorAll('div,span,button,a,li,[role=tab]');
      const hits = [];
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (!(el instanceof HTMLElement)) continue;
        const cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || (+cs.opacity === 0)) continue;
        if (cs.zIndex === 'auto' ? false : +cs.zIndex < -1) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 28 || r.height < 18) continue;
        if (r.bottom < 8 || r.top > VIEW_TOP_MAX) continue;   // 核心：只看顶部栏
        if (!isect(r, vp)) continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g,' ').trim();
        if (!txt || txt.length > 20) continue;
        if (BLACKLIST.some(k => txt.includes(k))) continue;
        const score = KEYS.reduce((acc, k) => txt === k ? acc + 10 : txt.includes(k) ? acc + 5 : acc, 0);
        if (score > 0) {
          hits.push({ el, txt, score, y: r.top, w: r.width, h: r.height });
        }
      }
      if (!hits.length) return 'no-hits';
      hits.sort((a,b) => b.score - a.score || a.y - b.y || b.w - a.w);
      const best = hits[0];
      try { best.el.click(); } catch (e) { return 'click-error:'+e.message; }
      return 'ok:'+best.txt+'@y='+Math.round(best.y);
    });
    log(`V18g switch_original_tab click result: ${switched}`);
    // V18g: 点击「原文」后，千问会重新异步请求原文段落接口（往往5000+段内容分2-3次渲染）
    //      固定等2.8s远远不够 → 必须轮询等待 data-paragraph-id 出现或超时。
    if (switched && switched.startsWith('ok:')) {
      const polled = await page.evaluate(async () => {
        const delay = (ms) => new Promise(r => setTimeout(r, ms));
        const start = Date.now();
        const LIMIT_MS = 18000;
        let lastCount = 0;
        while (Date.now() - start < LIMIT_MS) {
          const n = document.querySelectorAll('[data-paragraph-id]').length;
          if (n >= 3) return 'ready:count='+n+' after='+(Date.now()-start)+'ms';
          lastCount = n;
          // 等的过程中偶尔也可能是 trans_container_div + fixParagraphList 还没实例化好 data-paragraph-id，
          // 实际段落可能在 .fixParagraphList 下。也检查一下绝对定位wrapper数量。
          const absWrappers = document.querySelectorAll('.fixParagraphList > div, [class*="fixParagraph"] > div');
          if (absWrappers.length >= 5) return 'ready-fixParagraph='+absWrappers.length+' after='+(Date.now()-start)+'ms';
          await delay(600);
        }
        return 'timeout lastDataParaCount='+lastCount+' after='+(Date.now()-start)+'ms';
      });
      log(`V18g poll_render_ready: ${polled}`);
    }
  } catch (e) {
    log(`WARN switch_to_original_tab_failed: ${e.message}`);
  }

  // Step 1. 展开全文按钮（任何视图都尝试）
  await page.evaluate(() => {
    const expandTexts = ['展开全文', '展开', '显示更多', '查看全部', 'Expand', '展开全部'];
    const allBtns = [...document.querySelectorAll('button,[role=button],span,div,[class*=expand],[class*=more]')];
    for (const b of allBtns) {
      const t = (b.innerText || b.textContent || '').trim();
      if (!t || t.length > 24) continue;
      if (expandTexts.some(kw => t.includes(kw))) { try { b.click(); } catch (e) {} }
    }
  });
  await page.waitForTimeout(1200);

  // ========== Step 2 + Step 3 合并：单个 evaluate 里完成【边滚边收集 + 生成 md】 ==========
  const result = await page.evaluate(async () => {
    const delay = (ms) => new Promise(r => setTimeout(r, ms));
    const tsRe = /^\s*(\d{1,2}:)?\d{1,2}:\d{2}(\.\d+)?(\s*[apAP]\.?[mM]\.?)?\s*/;

    // 解析某个[data-paragraph-id]段及其父级wrapper（sc-bEnJPI，真正的绝对定位者）
    const extractOnePara = (el) => {
      const wrapper = el.parentElement || el;
      const rawStyle = (wrapper.getAttribute?.('style') || '') + ';' + (el.getAttribute?.('style') || '');
      const m = rawStyle.match(/top\s*:\s*([\d.]+)\s*px/);
      const top = m ? parseFloat(m[1]) : 0;
      const pid = el.getAttribute('data-paragraph-id') || String(top) + ':' + (el.innerText || '').slice(0, 20);
      const speakerEl = el.querySelector('[data-e2e-test-id="trans_paragraphHead_speaker_div"], [class*=Speaker], [class*=speaker]');
      let speaker = speakerEl ? (speakerEl.innerText || '').replace(/\s+/g, ' ').trim() : '';
      if (speaker && speaker.length > 40) speaker = speaker.slice(0, 40);
      let timestamp = '';
      const timeEl = el.querySelector('[class*=Time], [class*=time], [data-e2e-test-id*=time]');
      if (timeEl) timestamp = (timeEl.innerText || '').trim();
      let fullText = (el.innerText || '').replace(/\r/g, '').trim();
      // 手动抽 timestamp（mm:ss/hh:mm:ss 形式）
      if (!timestamp) {
        const t = fullText.match(/^((\d{1,2}:)?\d{1,2}:\d{2}(\.\d+)?)/);
        if (t) timestamp = t[1].trim();
      }
      if (timestamp && fullText.startsWith(timestamp)) {
        fullText = fullText.slice(timestamp.length).trim();
      }
      if (speaker && fullText.startsWith(speaker)) {
        fullText = fullText.slice(speaker.length).trim();
      }
      const sublines = fullText.split('\n').map(s => s.trim()).filter(Boolean);
      // 剔除开头纯图标/控件行（"00:12"后紧跟的操作按钮）
      const text = sublines
        .filter(s => !(s.length < 8 && /^(复制|编辑|删除|分享|\.\.\.|更多|原文·|\.md·|下载)$/.test(s)))
        .join(' ');
      return { top, pid, speaker, timestamp, text, rawLen: text.length };
    };

    const makeMarkdown = (title, paras) => {
      const out = [];
      if (title) out.push(`# ${title}`, '');
      const sorted = [...paras].filter(p => p.text && p.text.length >= 2).sort((a, b) => a.top - b.top);
      let lastSpeaker = '';
      for (const p of sorted) {
        const parts = [];
        if (p.timestamp) parts.push(p.timestamp);
        if (p.speaker && p.speaker !== lastSpeaker) { parts.push(p.speaker); lastSpeaker = p.speaker; }
        const head = parts.length ? parts.join(' ') : '';
        const line = head ? `**${head}**  ${p.text}` : p.text;
        out.push(line);
      }
      const totalChars = sorted.reduce((s, p) => s + p.rawLen, 0);
      out.push('', `<!-- extracted ${sorted.length} paragraphs, ${totalChars} chars via virtual-list rolling harvest -->`);
      return out.join('\n');
    };

    // 定位转写容器和滚动容器
    const contentRoot = document.querySelector('[data-e2e-test-id="trans_container_div"]')
      || document.querySelector('.transcriptionContent')
      || document.querySelector('.fixParagraphList')
      || document.querySelector('[class*="trans_container"]');
    let scrollEl = null;
    if (contentRoot) {
      let cur = contentRoot;
      for (let i = 0; cur && i < 15; i += 1, cur = cur.parentElement) {
        const cs = window.getComputedStyle(cur);
        const oy = cs.overflowY || '';
        if ((oy.includes('auto') || oy.includes('scroll')) && (cur.scrollHeight || 0) > (cur.clientHeight || 0) + 40) { scrollEl = cur; break; }
        if (cur === document.body || cur === document.documentElement) break;
      }
      if (!scrollEl) {
        const cs = window.getComputedStyle(contentRoot);
        if ((contentRoot.scrollHeight || 0) > (contentRoot.clientHeight || 0) + 40) scrollEl = contentRoot;
      }
    }
    const totalH = scrollEl ? (scrollEl.scrollHeight || 0) : (contentRoot && contentRoot.scrollHeight) || 0;
    const listEl = document.querySelector('.fixParagraphList') || contentRoot;
    const listStyleH = listEl ? parseFloat((listEl.getAttribute?.('style') || '').match(/height\s*:\s*([\d.]+)\s*px/)?.[1] || '0') || 0 : 0;
    const listH = listStyleH || totalH;

    let header = '';
    const titleEl = [
      document.querySelector('h1'), document.querySelector('h2'),
      document.querySelector('[class*=Title]'), document.querySelector('[class*=title]'),
      document.querySelector('[data-e2e-test-id*="title"]'),
    ].filter(Boolean).map(el => (el.innerText || '').trim()).filter(t => t && t.length > 2 && t.length < 240)[0];
    if (titleEl) header = titleEl;

    // ============== 虚拟列表扫描主逻辑 ==============
    if (scrollEl && (totalH > 400 || listH > 400)) {
      const collected = new Map();  // key: paragraph-id or stable-top
      const harvest = () => {
        const nodes = document.querySelectorAll('[data-paragraph-id]');
        for (let i = 0; i < nodes.length; i += 1) {
          const el = nodes[i];
          try {
            const p = extractOnePara(el);
            if (!p.pid || p.text.length < 2) continue;
            if (!collected.has(p.pid)) collected.set(p.pid, p);
          } catch (e) {}
        }
      };
      const scrollToTop = (t) => {
        if (scrollEl && scrollEl.scrollTo) scrollEl.scrollTo({ top: t, behavior: 'auto' });
      };
      const viewportH = (scrollEl && scrollEl.clientHeight) || 600;
      const step = Math.max(160, Math.floor(viewportH * 0.35));  // 约视口1/3，保证不丢段
      const effectiveTotal = Math.max(totalH, listH);
      const estCount = Math.max(20, Math.round(effectiveTotal / 150));  // 预估段数（平均150px/段）

      // 正向（从0滚到底）
      let top = 0;
      const maxSteps = Math.ceil(effectiveTotal / step) + 5;
      for (let i = 0; i < maxSteps; i += 1) {
        scrollToTop(top);
        await delay(130);
        harvest();
        top += step;
        if (top > effectiveTotal + 200) break;
        // 每隔4步等待一下
        if (i % 4 === 3) await delay(260);
      }
      scrollToTop(Math.max(0, effectiveTotal - 200));  // 确保到最后一段
      await delay(300);
      harvest();

      // 反向（从底滚回0，补足正向可能漏掉的段——例如刚开始/结束渲染慢）
      top = effectiveTotal;
      const backSteps = Math.ceil(effectiveTotal / (step * 0.8)) + 5;
      for (let i = 0; i < backSteps; i += 1) {
        scrollToTop(top);
        await delay(120);
        harvest();
        top -= Math.floor(step * 0.8);
        if (top < -200) break;
      }
      scrollToTop(0);
      await delay(200);
      harvest();

      // 如果段数明显不够（<50%预估），再正向一次更小步长
      if (collected.size < Math.floor(estCount * 0.5)) {
        const smallStep = Math.floor(step * 0.5);
        top = 0;
        const smallMax = Math.ceil(effectiveTotal / smallStep) + 5;
        for (let i = 0; i < smallMax; i += 1) {
          scrollToTop(top);
          await delay(90);
          harvest();
          top += smallStep;
          if (top > effectiveTotal + 100) break;
        }
      }

      scrollToTop(0);
      return {
        mode: 'virtual-harvest',
        md: makeMarkdown(header, Array.from(collected.values())),
        stats: { totalH, listH, step, estCount, collected: collected.size },
      };
    }

    // ============== 兜底：非虚拟列表（AI速读/摘要），用document级滚动 + 通用提取 ==============
    for (let trial = 0; trial < 2; trial += 1) {
      for (let i = 0; i < 30; i += 1) {
        window.scrollTo({ top: i * 400, behavior: 'auto' });
        await delay(120);
      }
      await delay(800);
    }
    const lines = [];
    if (header) lines.push(`# ${header}`, '');
    const isStatNoise = (s) => /[MK]$/.test(s.trim()) || /\d+\.\d\s*[MK]\s*$/i.test(s);
    const dedupe = new Set();
    const priSel = [
      '[class*=ParagraphWrap] [class*=Paragraph]',
      '[class*=Article__] [class*=Paragraph]',
      '[class*="transcript"] [class*="segment"]',
      '[class*=utterance]',
      '[class*="time-row"]',
      '[class*=AsrText]', '[class*=SpeechText]',
      '[class*=paragraph]',
    ].join(',');
    let blocks = [...document.querySelectorAll(priSel)];
    if (blocks.length < 8) blocks = [...blocks, ...document.querySelectorAll('p, li, [class*=Row], [class*=Segment]')];
    for (const el of blocks) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 10) continue;
      const txt = (el.innerText || '').replace(/\r/g, '').trim();
      if (!txt || txt.length < 3 || dedupe.has(txt)) continue;
      dedupe.add(txt);
      if (txt.length < 14 && /^(导出|上传|更多|下载|分享|编辑|删除|复制|菜单|返回|会员|福袋|登录|搜索|原文|导图|导读|\.md|\.docx)$/.test(txt)) continue;
      if (isStatNoise(txt) && /^\s*(\d{1,2}:)?\d{1,2}:\d{2}/.test(txt)) continue;
      const sublines = txt.split('\n');
      if (sublines.length <= 2) {
        if (tsRe.test(txt) || txt.length > 10) lines.push(txt);
      } else {
        let buf = '';
        for (const raw of sublines) {
          const s = raw.trim();
          if (!s) continue;
          if (s.length < 14 && /^(导出|上传|更多|下载|分享|编辑|删除|复制|菜单|返回)$/.test(s)) continue;
          if (isStatNoise(s) && /^\s*(\d{1,2}:)?\d{1,2}:\d{2}/.test(s)) continue;
          if (tsRe.test(s)) { if (buf) lines.push(buf); buf = s; }
          else buf = buf ? `${buf} ${s}` : s;
        }
        if (buf) lines.push(buf);
      }
    }
    if (lines.filter(l => tsRe.test(l)).length < 3) {
      const allText = (document.body && document.body.innerText || '').split('\n');
      let buf = '';
      for (const raw of allText) {
        const s = raw.trim();
        if (!s) continue;
        if (isStatNoise(s) && /^\s*(\d{1,2}:)?\d{1,2}:\d{2}/.test(s)) continue;
        if (tsRe.test(s)) { if (buf) lines.push(buf); buf = s; }
        else if (buf) {
          if (s.length < 20 && /^(导出|上传|更多|下载|分享|编辑|删除|复制|菜单|记录|会员|福袋|登录|搜索|音视频速读|\.md|\.docx|导图|导读)/.test(s)) continue;
          lines.push(`${buf} ${s}`); buf = '';
        }
      }
      if (buf) lines.push(buf);
    }
    const md = lines.join('\n');
    return { mode: 'fallback-doc', md, stats: { size: md.length } };
  });

  log(`VIRTUAL_HARVEST mode=${result.mode} stats=${JSON.stringify(result.stats)}`);
  const md = result.md || '';

  const outputPath = replacePath(CONFIG.targetDir, primaryExportName(fallbackStem, '.md'));
  const minChars = computeDomMinChars(options?.mediaPath);
  const isTooShort = !md || md.trim().length < minChars;
  if (isTooShort) {
    try {
      const debugDir = path.join(CONFIG.targetDir, 'debug');
      fs.mkdirSync(debugDir, { recursive: true });
      const safeStem = String(fallbackStem || 'unknown').replace(/[\\/:*?"<>|]/g, '_');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const htmlPath = path.join(debugDir, `${stamp}_dom-short-${safeStem.slice(0, 60)}.html`);
      const outer = await page.evaluate(() => document.documentElement?.outerHTML || document.body?.outerHTML || '');
      if (outer && outer.length > 5000) {
        fs.writeFileSync(htmlPath, `<!-- DOM snapshot size=${outer.length} chars for stem=${JSON.stringify(fallbackStem)} extractedLen=${md.length} minChars=${minChars} mode=${JSON.stringify(result.mode)} stats=${JSON.stringify(result.stats)} -->\n` + outer, 'utf8');
        log(`DOM_SNAPSHOT_SHORT_SAVED ${htmlPath} (html=${Math.round(outer.length/1024)}KB, extractedMD=${md.length}B, minChars=${minChars})`);
      }
    } catch (snapErr) { log(`DOM_SNAPSHOT_SAVE_ERR: ${snapErr.message}`); }
    log(`WARN DOM_FALLBACK_TOO_SHORT (${md.length} chars < ${minChars}, mode=${result.mode}) for ${fallbackStem}; still writing .md`);
  }
  fs.writeFileSync(outputPath, `${md}\n`, 'utf8');
  const writtenBytes = fs.statSync(outputPath).size;
  if (options?.deferLog) {
    return { outputPath, isTooShort, writtenBytes };
  }
  log(`DOM_FALLBACK_OK wrote ${outputPath} (${writtenBytes} bytes)${isTooShort ? ' [PARTIAL]' : ''}`);
  return outputPath;
}

function computeDomMinChars(mediaPath) {
  try {
    if (!mediaPath || !fs.existsSync(mediaPath)) return 5000;
    const sizeMB = fs.statSync(mediaPath).size / (1024 * 1024);
    if (sizeMB < 3) return 400;
    if (sizeMB < 8) return 1200;
    if (sizeMB < 18) return 2500;
    return 5000;
  } catch {
    return 5000;
  }
}

async function exportOriginalViaDomFallback(page, context, item) {
  log(`DOM_FALLBACK start for ${item.stem}`);
  await ensureAudioReadPage(page);
  await clickRecordEnterDetail(page, item.stem);
  await page.waitForTimeout(3000);
  if(CONFIG.taskMode)await assertRecordDetailIdentity(page,item.stem);
  const extracted = await extractTranscriptDomToMarkdown(page, item.stem, { mediaPath: item.filePath, deferLog: true });
  let mdPath = typeof extracted === 'string' ? extracted : extracted.outputPath;
  const isTooShort = typeof extracted === 'object' ? Boolean(extracted.isTooShort) : false;
  const writtenBytes = typeof extracted === 'object' ? extracted.writtenBytes : (fs.existsSync(mdPath) ? fs.statSync(mdPath).size : 0);
  if(item.sourceStem&&item.sourceStem!==item.stem)mdPath=moveReplacing(mdPath,path.join(CONFIG.targetDir,primaryExportName(item.sourceStem,'.md')));
  if(CONFIG.taskMode){const detail=await assertRecordDetailIdentity(page,item.stem);writeTranscriptProof(mdPath,{stem:item.sourceStem||item.stem,recordStem:item.stem,mediaPath:item.filePath,recordTitle:detail.title,recordUrl:detail.url,method:'dom-record'});}
  // Emit DOM_FALLBACK_OK / [PARTIAL] only AFTER moveReplacing + writeTranscriptProof complete,
  // preventing parent task-adapters.cjs from renaming the file to .incomplete mid-proof and causing ENOENT.
  log(`DOM_FALLBACK_OK wrote ${mdPath} (${writtenBytes} bytes)${isTooShort ? ' [PARTIAL]' : ''}`);
  if(CONFIG.taskMode && !isTooShort) log(`DOM_SOURCE_VERIFIED ${mdPath}`);
  // 返回列表页：后退+如果没变化则尝试重新navigate
  try { await page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {}); } catch (e) {}
  await page.waitForTimeout(1500);
  await ensureAudioReadPage(page);
  return mdPath;
}

async function waitForExportMenu(page,timeout=5000) {
  return page.waitForFunction(()=>[...document.querySelectorAll('.ant-dropdown,.ant-popover,.ant-menu,[role=menu],.ant-dropdown-menu')].some(root=>{
    const r=root.getBoundingClientRect();
    return r.width>0&&r.height>0&&[...root.querySelectorAll('div,span,button,[role=button],li,[role=menuitem]')].some(el=>{const p=el.getBoundingClientRect();return p.width>0&&p.height>0&&(el.innerText||'').replace(/\s+/g,'')==='导出';});
  }),null,{timeout}).then(()=>true).catch(()=>false);
}

async function probeExportMenu(page, point) {
  await page.keyboard.press('Escape').catch(()=>{});
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.up();
  await waitForExportMenu(page);

  const menuState = await page.evaluate(() => {
    const exportText = '\u5bfc\u51fa';
    const items = [...document.querySelectorAll('div,span,button,[role=button],li,[role=menuitem]')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        const text = (el.innerText || '').replace(/\s+/g, '');
        const cls = el.className?.toString?.() || '';
        return { text, cls, rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height } };
      })
      .filter(item => item.rect.w > 0 && item.rect.h > 0 && item.text && item.text.length <= 20);
    return { hasExport: items.some(item => item.text === exportText), items: items.slice(0, 40) };
  });
  log(`Probe export menu: hasExport=${menuState.hasExport} items=${JSON.stringify(menuState.items.slice(0, 12))}`);

  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(250);
  return menuState.hasExport;
}

async function clickAt(page, point, label) {
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.up();
  log(`Clicked ${label} at ${point.x.toFixed(1)}, ${point.y.toFixed(1)}`);
  await page.waitForTimeout(700);
}

async function clearFloatingUi(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    document.querySelectorAll('.ant-dropdown,.ant-popover').forEach(el => {
      if (el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
    });
  }).catch(() => {});
}

async function openExportDialogOnce(page, stem) {
  await ensureAudioReadPage(page);
  const existing = await page.locator('.downloadModel:visible,.ant-modal:visible').count().catch(() => 0);
  if (existing > 0) return;

  const record = await findRecord(page, stem, { allowFallback: true });
  if(CONFIG.taskMode&&!record)throw new Error(`目标记录来源无法确认：${stem}。拒绝使用最近或上一个记录。`);
  const morePoint = await getMoreIconPoint(page, stem, record);
  if (!morePoint) throw new Error(`Cannot locate more menu for ${stem}`);
  await clickAt(page, morePoint, 'row more menu');
  await waitForExportMenu(page,10000);

  const exportPoint = await page.evaluate(() => {
    const exportText = '\u5bfc\u51fa';
    const menuContainers = [...document.querySelectorAll('.ant-dropdown,.ant-popover,.ant-menu,[role=menu],.ant-dropdown-menu')]
      .filter(el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    const roots = menuContainers.length ? menuContainers : [document.body];
    const nodes = roots.flatMap(root => [...root.querySelectorAll('div,span,button,[role=button],li,[role=menuitem]')])
      .map(el => {
        const rect = el.getBoundingClientRect();
        const text = (el.innerText || '').replace(/\s+/g, '');
        const area = rect.width * rect.height;
        const inMenu = !!el.closest('.ant-dropdown,.ant-popover,.ant-menu,[role=menu],.ant-dropdown-menu');
        return { rect, text, area, inMenu };
      })
      .filter(x => x.rect.width > 0 && x.rect.height > 0 && x.text === exportText)
      .sort((a, b) => Number(b.inMenu) - Number(a.inMenu) || a.area - b.area || a.rect.y - b.rect.y);
    const target = nodes[0];
    return target ? { x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 } : null;
  });
  if (!exportPoint) {
    await saveDebugSnapshot(page, `no-export-menu-${stem}`, { force: true });
    throw new Error('Cannot find export item in more menu.');
  }
  await clickAt(page, exportPoint, 'menu export');

  const opened = await page.waitForFunction(() => [...document.querySelectorAll('.downloadModel,.ant-modal')].some(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0;}), null, { timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  if (!opened) throw new Error('Export dialog did not open.');
}

async function openExportDialog(page, stem) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await clearFloatingUi(page);
      await openExportDialogOnce(page, stem);
      return;
    } catch (err) {
      lastError = err;
      log(`EXPORT_DIALOG_OPEN_RETRY ${attempt}/2 for ${stem}: ${err.message}`);
      await clearFloatingUi(page);
      if (attempt < 2) await page.waitForTimeout(800);
    }
  }
  await saveDebugSnapshot(page, `export-dialog-not-open-${stem}`, { force: true });
  throw lastError || new Error('Export dialog did not open.');
}

async function ensureExportSectionChecked(page, labelText) {
  const state = await page.evaluate(label => {
    const visible = el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const modal = document.querySelector('.downloadModel,.ant-modal');
    const root = modal || document;
    const labelNode = [...root.querySelectorAll('label,div,span')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        return { el, rect, text: (el.innerText || '').replace(/\s+/g, '') };
      })
      .filter(item => visible(item.el) && item.text === label)
      .sort((a, b) => (a.rect.width * a.rect.height) - (b.rect.width * b.rect.height) || a.rect.y - b.rect.y)[0];
    if (!labelNode) return { found: false };

    const labelCy = labelNode.rect.y + labelNode.rect.height / 2;
    let box = null;
    const boxes = [...root.querySelectorAll('input[type=checkbox],.ant-checkbox,[role=checkbox]')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        const cls = el.className?.toString?.() || '';
        const input = el.matches?.('input[type=checkbox]') ? el : el.querySelector?.('input[type=checkbox]');
        return { el, rect, cls, input };
      })
      .filter(item => visible(item.el) && Math.abs((item.rect.y + item.rect.height / 2) - labelCy) < 18 && item.rect.x < labelNode.rect.x);
    box = boxes.sort((a, b) => b.rect.x - a.rect.x)[0];

    if (!box) {
      let row = labelNode.el.parentElement;
      for (let i = 0; row && i < 4; i += 1, row = row.parentElement) {
        const candidate = row.querySelector?.('input[type=checkbox],.ant-checkbox,[role=checkbox]');
        if (candidate) {
          const rect = candidate.getBoundingClientRect();
          const input = candidate.matches?.('input[type=checkbox]') ? candidate : candidate.querySelector?.('input[type=checkbox]');
          box = { el: candidate, rect, cls: candidate.className?.toString?.() || '', input };
          break;
        }
      }
    }

    const target = box?.el || labelNode.el;
    const input = box?.input;
    const cls = box?.cls || target.className?.toString?.() || '';
    const checked = !!input?.checked
      || target.getAttribute?.('aria-checked') === 'true'
      || /(^|\s)ant-checkbox-checked(\s|$)/.test(cls);
    const rect = target.getBoundingClientRect();
    return {
      found: true,
      checked,
      point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    };
  }, labelText);

  if (!state.found) {
    await saveDebugSnapshot(page, `cannot-find-export-section-${labelText}`);
    throw new Error(`Cannot find export section: ${labelText}`);
  }
  if (!state.checked) {
    await clickAt(page, state.point, `export section ${labelText}`);
  } else {
    log(`Export section already checked: ${labelText}`);
  }
}

async function setExportSectionChecked(page, labelText, shouldBeChecked, options = {}) {
  const state = await page.evaluate(label => {
    const visible = el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const modal = document.querySelector('.downloadModel,.ant-modal');
    const root = modal || document;
    const labelNode = [...root.querySelectorAll('label,div,span')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        return { el, rect, text: (el.innerText || '').replace(/\s+/g, '') };
      })
      .filter(item => visible(item.el) && item.text === label)
      .sort((a, b) => (a.rect.width * a.rect.height) - (b.rect.width * b.rect.height) || a.rect.y - b.rect.y)[0];
    if (!labelNode) return { found: false };

    const labelCy = labelNode.rect.y + labelNode.rect.height / 2;
    let box = null;
    const boxes = [...root.querySelectorAll('input[type=checkbox],.ant-checkbox,[role=checkbox]')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        const cls = el.className?.toString?.() || '';
        const input = el.matches?.('input[type=checkbox]') ? el : el.querySelector?.('input[type=checkbox]');
        return { el, rect, cls, input };
      })
      .filter(item => visible(item.el) && Math.abs((item.rect.y + item.rect.height / 2) - labelCy) < 18 && item.rect.x < labelNode.rect.x);
    box = boxes.sort((a, b) => b.rect.x - a.rect.x)[0];

    if (!box) {
      let row = labelNode.el.parentElement;
      for (let i = 0; row && i < 4; i += 1, row = row.parentElement) {
        const candidate = row.querySelector?.('input[type=checkbox],.ant-checkbox,[role=checkbox]');
        if (candidate) {
          const rect = candidate.getBoundingClientRect();
          const input = candidate.matches?.('input[type=checkbox]') ? candidate : candidate.querySelector?.('input[type=checkbox]');
          box = { el: candidate, rect, cls: candidate.className?.toString?.() || '', input };
          break;
        }
      }
    }

    const target = box?.el || labelNode.el;
    const input = box?.input;
    const cls = box?.cls || target.className?.toString?.() || '';
    const checked = !!input?.checked
      || target.getAttribute?.('aria-checked') === 'true'
      || /(^|\s)ant-checkbox-checked(\s|$)/.test(cls);
    const rect = target.getBoundingClientRect();
    return {
      found: true,
      checked,
      point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    };
  }, labelText);

  if (!state.found) {
    if (options.required === false) {
      log(`Export section not present, skipped: ${labelText}`);
      return false;
    }
    await saveDebugSnapshot(page, `cannot-find-export-section-${labelText}`);
    throw new Error(`Cannot find export section: ${labelText}`);
  }
  if (state.checked !== shouldBeChecked) {
    await clickAt(page, state.point, `export section ${labelText} ${shouldBeChecked ? 'on' : 'off'}`);
    await page.waitForTimeout(300);
  } else {
    log(`Export section ${labelText} already ${shouldBeChecked ? 'checked' : 'unchecked'}.`);
  }
  return true;
}

async function chooseOnlyExportSection(page, labelText) {
  const labels = ['\u539f\u6587', '\u5bfc\u8bfb', '\u5bfc\u56fe'];
  for (const label of labels) {
    await setExportSectionChecked(page, label, label === labelText, { required: label === labelText });
  }
}

async function chooseOnlyFirstAvailableExportSection(page, labelTexts) {
  const labels = Array.from(new Set([...labelTexts, '\u539f\u6587', '\u5bfc\u8bfb', '\u5bfc\u56fe']));
  let selected = null;
  for (const label of labels) {
    if (labelTexts.includes(label) && !selected) {
      const found = await setExportSectionChecked(page, label, true, { required: false });
      if (found) selected = label;
    } else {
      await setExportSectionChecked(page, label, false, { required: false });
    }
  }
  if (!selected) {
    await saveDebugSnapshot(page, `cannot-find-export-section-${labelTexts.join('-')}`, { force: true });
    throw new Error(`Cannot find any export section: ${labelTexts.join(', ')}`);
  }
  return selected;
}

async function chooseDocumentFormat(page, format, options = {}) {
  const sectionLabel = options.sectionLabel || null;
  const selectPoint = await page.evaluate(({ targetFormat, sectionLabel }) => {
    const modal = document.querySelector('.downloadModel,.ant-modal');
    const root = modal || document;
    const visible = el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    let sectionRoot = root;
    if (sectionLabel) {
      const labelNode = [...root.querySelectorAll('label,div,span')]
        .map(el => ({ el, rect: el.getBoundingClientRect(), text: (el.innerText || '').replace(/\s+/g, '') }))
        .filter(item => visible(item.el) && item.text === sectionLabel)
        .sort((a, b) => (a.rect.width * a.rect.height) - (b.rect.width * b.rect.height) || a.rect.y - b.rect.y)[0];
      if (labelNode) {
        let row = labelNode.el;
        for (let i = 0; row && i < 5; i += 1, row = row.parentElement) {
          if (row.querySelector?.('.ant-select-selector,[class*=select][class*=selector],[role=combobox]')) {
            sectionRoot = row;
            break;
          }
        }
      }
    }
    const selectors = [...sectionRoot.querySelectorAll('.ant-select-selector,[class*=select][class*=selector],[role=combobox]')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        const text = (el.innerText || '').trim().replace(/\s+/g, '');
        return { rect, text };
      })
      .filter(x => x.rect.width > 0 && x.rect.height > 0)
      .filter(x => ['.docx', 'pdf', 'txt', 'md', targetFormat].includes(x.text))
      .sort((a, b) => a.rect.y - b.rect.y);
    const target = selectors[0];
    return target ? {
      x: target.rect.x + target.rect.width - 20,
      y: target.rect.y + target.rect.height / 2,
      text: target.text,
      total: selectors.length,
    } : null;
  }, { targetFormat: format, sectionLabel });

  if (!selectPoint) {
    await saveDebugSnapshot(page, `cannot-find-document-format-${sectionLabel || 'selected'}`);
    throw new Error(`Cannot find document format selector for ${sectionLabel || 'selected section'}.`);
  }

  if (selectPoint.text === format) {
    log(`Document format for ${sectionLabel || 'selected section'} is already ${format}.`);
    return { format, degraded: false };
  } else {
    let formatSelected = false;
    for (let attempt = 1; attempt <= 3 && !formatSelected; attempt += 1) {
      await clickAt(page, selectPoint, `document format dropdown for ${sectionLabel || 'selected section'}${attempt > 1 ? ` retry ${attempt}` : ''}`);
      await page.waitForTimeout(500);
      if (typeof page.locator === 'function') {
        try {
          const optLoc = page.locator('.ant-select-dropdown:visible .ant-select-item-option, .ant-select-dropdown:visible [role="option"]')
            .filter({ hasText: new RegExp(`^\\s*${format.replace('.', '\\.')}\\s*$`) }).first();
          if (await optLoc.isVisible({ timeout: 800 }).catch(() => false)) {
            await optLoc.click({ timeout: 3000 });
            log(`Clicked ${format} option via visible dropdown locator`);
            await page.waitForTimeout(500);
            formatSelected = true;
            break;
          }
        } catch {}
      }
      const formatPoint = await page.evaluate(targetFormat => {
        const roots = [...document.querySelectorAll('.ant-select-dropdown,.ant-dropdown')]
          .filter(el => {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
          });
        const searchRoots = roots.length ? roots : [document.body];
        const items = searchRoots.flatMap(root => [...root.querySelectorAll('.ant-select-item-option, .ant-select-item,[role=option],div,span')])
          .map(el => {
            const rect = el.getBoundingClientRect();
            const text = (el.innerText || '').trim().replace(/\s+/g, '');
            const inDropdown = !!el.closest('.ant-select-dropdown');
            return { rect, text, inDropdown, area: rect.width * rect.height };
          })
          .filter(x => x.rect.width > 0 && x.rect.height > 0 && x.text === targetFormat)
          .sort((a, b) => Number(b.inDropdown) - Number(a.inDropdown) || a.area - b.area || a.rect.y - b.rect.y);
        const target = items[0];
        return target ? { x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 } : null;
      }, format).catch(() => null);
      if (formatPoint) {
        await clickAt(page, formatPoint, `${format} option`);
        await page.waitForTimeout(500);
        formatSelected = true;
        break;
      }
      if (attempt < 3) {
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(350);
      }
    }
    if (!formatSelected) {
      await saveDebugSnapshot(page, `cannot-find-format-${format}`);
      if (format === '.md') {
        log(`FORMAT_FALLBACK_DOCX cannot locate ${format} option; falling back to native .docx export + local markdown conversion`);
        return { format: '.docx', degraded: true };
      }
      throw new Error(`Cannot find ${format} option.`);
    }
  }

  const remaining = await page.evaluate(({ targetFormat, sectionLabel }) => {
    const modal = document.querySelector('.downloadModel,.ant-modal');
    const root = modal || document;
    const visible = el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    let sectionRoot = root;
    if (sectionLabel) {
      const labelNode = [...root.querySelectorAll('label,div,span')]
        .map(el => ({ el, rect: el.getBoundingClientRect(), text: (el.innerText || '').replace(/\s+/g, '') }))
        .filter(item => visible(item.el) && item.text === sectionLabel)
        .sort((a, b) => (a.rect.width * a.rect.height) - (b.rect.width * b.rect.height) || a.rect.y - b.rect.y)[0];
      if (labelNode) {
        let row = labelNode.el;
        for (let i = 0; row && i < 5; i += 1, row = row.parentElement) {
          if (row.querySelector?.('.ant-select-selector,[class*=select][class*=selector],[role=combobox]')) {
            sectionRoot = row;
            break;
          }
        }
      }
    }
    return [...sectionRoot.querySelectorAll('.ant-select-selector,[class*=select][class*=selector],[role=combobox]')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        const text = (el.innerText || '').trim().replace(/\s+/g, '');
        return { text, y: rect.y, visible: rect.width > 0 && rect.height > 0 };
      })
      .filter(item => item.visible && ['.docx', 'pdf', 'txt', 'md', targetFormat].includes(item.text))
      .sort((a, b) => a.y - b.y)
      .slice(0, 1)
      .filter(item => item.text !== targetFormat);
  }, { targetFormat: format, sectionLabel });
  if (remaining.length) {
    await saveDebugSnapshot(page, `document-format-not-${format.replace('.', '')}`);
    const actualText = String(remaining[0]?.text || '').trim().toLowerCase();
    if (format === '.md') {
      if (actualText === 'md' || actualText === '.md') {
        log(`Verified document format for ${sectionLabel || 'selected section'} is ${format} (label=${actualText}).`);
        return { format: '.md', degraded: false };
      }
      if (/^\.?docx$/i.test(actualText)) {
        log(`FORMAT_FALLBACK_DOCX dropdown stayed ${actualText}; exporting native .docx and converting to .md locally`);
        return { format: '.docx', degraded: true };
      }
      if (/^\.?txt$/i.test(actualText)) {
        log(`FORMAT_FALLBACK_TXT dropdown stayed ${actualText}; exporting native .txt and converting to .md locally`);
        return { format: '.txt', degraded: true };
      }
    }
    throw new Error(`Document format still not ${format}: ${JSON.stringify(remaining)}`);
  }
  log(`Verified document format for ${sectionLabel || 'selected section'} is ${format}.`);
  return { format, degraded: false };
}

async function clickBlueExport(page) {
  const point = await page.evaluate(() => {
    const modal = document.querySelector('.downloadModel,.ant-modal');
    if (!modal) return null;
    const rect = modal.getBoundingClientRect();
    const buttons = [...modal.querySelectorAll('button,[role=button]')]
      .map(el => {
        const r = el.getBoundingClientRect();
        const text = (el.innerText || '').replace(/\s+/g, '');
        return { r, text };
      })
      .filter(x => x.r.width > 0 && x.r.height > 0 && x.text === '\u5bfc\u51fa')
      .sort((a, b) => (b.r.y - a.r.y) || (b.r.x - a.r.x));
    const target = buttons[0];
    if (target) return { x: target.r.x + target.r.width / 2, y: target.r.y + target.r.height / 2 };
    return { x: rect.x + rect.width - 55, y: rect.y + rect.height - 37 };
  });
  if (!point) {
    await saveDebugSnapshot(page, 'cannot-locate-final-export');
    throw new Error('Cannot locate final export button.');
  }
  await clickAt(page, point, 'blue export button');
}

function currentFileMap() {
  return new Map(fs.readdirSync(CONFIG.targetDir).map(name => {
    const fullPath = path.join(CONFIG.targetDir, name);
    return [name, fs.statSync(fullPath).mtimeMs];
  }));
}

async function waitForFileReady(filePath, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      if (stat.isFile() && stat.size > 0) {
        if (stat.size === lastSize) return filePath;
        lastSize = stat.size;
      }
    }
    await sleep(500);
  }
  if (fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    if (stat.isFile() && stat.size > 0) return filePath;
  }
  throw new Error(`File did not become ready: ${filePath}`);
}

function downloadedNameMatches(actual, expected) {
  if (!expected) return true;
  const ext = path.extname(expected);
  const stem = path.basename(expected, ext);
  return actual === expected || (path.extname(actual) === ext &&
    path.basename(actual, ext).replace(/ \(\d+\)$/, '') === stem);
}

function downloadMatchesExport(actual, expected) {
  if (downloadedNameMatches(actual, expected)) return true;
  if (path.extname(actual).toLowerCase() !== path.extname(expected).toLowerCase()) return false;
  const section = value => path.basename(value, path.extname(value)).replace(/ \(\d+\)$/, '').match(/_(原文|导读|导图|导览)$/)?.[1];
  if (!section(actual) || section(actual) !== section(expected)) return false;
  const wanted = extractBvAvIds(expected);
  const received = extractBvAvIds(actual);
  if (wanted.pNum != null && received.pNum != null && wanted.pNum !== received.pNum) return false;
  if (wanted.bvIds.length && received.bvIds.length &&
      !wanted.bvIds.some(id => received.bvIds.includes(id))) return false;
  if (wanted.avIds.length && received.avIds.length &&
      !wanted.avIds.some(id => received.avIds.includes(id))) return false;
  return true;
}

function findRecentDownloadedFile(before, ext, filename) {
  const files = fs.readdirSync(CONFIG.targetDir)
    .filter(name => !name.endsWith('.crdownload') && !name.endsWith('.tmp'))
    .map(name => {
      const fullPath = path.join(CONFIG.targetDir, name);
      const stat = fs.statSync(fullPath);
      return { name, fullPath, stat };
    })
    .filter(item => item.stat.isFile() && item.stat.size > 0 && path.extname(item.name).toLowerCase() === ext)
    .filter(item => !before.has(item.name) || item.stat.mtimeMs > before.get(item.name) + 500)
    .filter(item => downloadedNameMatches(item.name, filename))
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  return files[0]?.fullPath || null;
}

async function adoptRecentDownloadedFile(recentPath, filename) {
  const intendedPath = path.join(CONFIG.targetDir, filename);
  if (path.resolve(recentPath) === path.resolve(intendedPath)) {
    log(`DOWNLOAD_RECOVERED recent=${recentPath} already at target path`);
    removeNumberedSiblings(intendedPath);
    return await waitForFileReady(intendedPath);
  }
  const finalPath = replacePath(CONFIG.targetDir, filename);
  moveReplacing(recentPath, finalPath);
  log(`DOWNLOAD_RECOVERED recent=${recentPath} saved=${finalPath}`);
  return await waitForFileReady(finalPath);
}

function findRecentExportFiles(before, stem) {
  const exts = new Set(['.md', '.docx', '.txt', '.pdf', '.srt']);
  return fs.readdirSync(CONFIG.targetDir)
    .filter(name => !name.endsWith('.crdownload') && !name.endsWith('.tmp'))
    .map(name => {
      const fullPath = path.join(CONFIG.targetDir, name);
      const stat = fs.statSync(fullPath);
      return { name, fullPath, stat, ext: path.extname(name).toLowerCase() };
    })
    .filter(item => item.stat.isFile() && item.stat.size > 0 && exts.has(item.ext))
    .filter(item => item.name.startsWith(stem) || !before.has(item.name) || item.stat.mtimeMs > before.get(item.name) + 500)
    .filter(item => !before.has(item.name) || item.stat.mtimeMs > before.get(item.name) + 500)
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
    .map(item => item.fullPath);
}

function readZipEntry(buffer, entryName) {
  let offset = 0;
  while (offset + 30 < buffer.length) {
    const signature = buffer.readUInt32LE(offset);
    if (signature !== 0x04034b50) break;
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.slice(nameStart, nameStart + fileNameLength).toString('utf8');
    const dataStart = nameStart + fileNameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (name === entryName) {
      const data = buffer.slice(dataStart, dataEnd);
      return method === 8 ? zlib.inflateRawSync(data) : data;
    }
    offset = dataEnd;
  }
  return null;
}

function docxToMarkdown(docxPath) {
  const buffer = fs.readFileSync(docxPath);
  const xmlBuffer = readZipEntry(buffer, 'word/document.xml');
  if (!xmlBuffer) return null;
  let text = xmlBuffer.toString('utf8')
    .replace(/<w:p[^>]*>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text ? `${text}\n` : null;
}

function createMarkdownFromDocx(docxPath) {
  if (path.extname(docxPath).toLowerCase() !== '.docx') return null;
  const existingMdPath = path.join(CONFIG.targetDir, `${path.basename(docxPath, '.docx')}.md`);
  if (fs.existsSync(existingMdPath) && fs.statSync(existingMdPath).size > 0) return existingMdPath;
  const markdown = docxToMarkdown(docxPath);
  if (!markdown) return null;
  const mdPath = replacePath(CONFIG.targetDir, `${path.basename(docxPath, '.docx')}.md`);
  fs.writeFileSync(mdPath, markdown, 'utf8');
  log(`DOCX_CONVERTED_TO_MD source=${docxPath} md=${mdPath}`);
  return mdPath;
}

function addDerivedMarkdownFromDocx(exportPaths) {
  for (const exportPath of Array.isArray(exportPaths) ? exportPaths : [exportPaths]) {
    if (!exportPath || !fs.existsSync(exportPath)) continue;
    if (path.extname(exportPath).toLowerCase() !== '.docx') continue;
    try {
      const mdPath = createMarkdownFromDocx(exportPath);
      if (mdPath && !exportPaths.includes(mdPath)) exportPaths.push(mdPath);
    } catch (err) {
      log(`DOCX_CONVERT_FAILED source=${exportPath} error=${err.message}`);
    }
  }
  return exportPaths;
}

async function waitForDownloadedFile(before, filename, ext = path.extname(filename) || '.md', timeoutMs = 45000) {
  const expected = filename;
  const expectedPath = path.join(CONFIG.targetDir, expected);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await sleep(1000);
    const files = fs.readdirSync(CONFIG.targetDir)
      .filter(name => !name.endsWith('.crdownload') && !name.endsWith('.tmp'))
      .map(name => {
        const fullPath = path.join(CONFIG.targetDir, name);
        const stat = fs.statSync(fullPath);
        return { name, fullPath, stat };
      })
      .filter(item => item.stat.isFile() && item.stat.size > 0);

    const expectedItem = files.find(item => item.name === expected && (!before.has(item.name) || item.stat.mtimeMs > before.get(item.name) + 500));
    if (expectedItem) return expectedItem.fullPath;

    const changed = files
      .filter(item => !before.has(item.name) || item.stat.mtimeMs > before.get(item.name) + 500)
      .filter(item => path.extname(item.name).toLowerCase() === ext)
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0];
    if (changed) {
      if (changed.name === expected) {
        removeNumberedSiblings(changed.fullPath);
        return changed.fullPath;
      }
      const finalPath = replacePath(CONFIG.targetDir, expected);
      moveReplacing(changed.fullPath, finalPath);
      return finalPath;
    }
  }
  throw new Error(`No downloaded ${ext} detected for ${filename}`);
}

function getChromeDefaultDownloadDir(profilePath) {
  try {
    const candidates = [];
    if (profilePath) candidates.push(path.join(profilePath, 'Default', 'Preferences'));
    const systemChromeDefault = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'User Data', 'Default', 'Preferences');
    candidates.push(systemChromeDefault);
    const systemEdgeDefault = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'Edge', 'User Data', 'Default', 'Preferences');
    candidates.push(systemEdgeDefault);
    for (const prefsPath of candidates) {
      if (!fs.existsSync(prefsPath)) continue;
      try {
        const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
        const dir = (prefs && prefs.download && prefs.download.default_directory)
          || (prefs && prefs.savefile && prefs.savefile.default_directory);
        if (dir && fs.existsSync(dir)) {
          log(`CHROME_DEFAULT_DOWNLOAD_DIR detected from ${prefsPath}: ${dir}`);
          return dir;
        }
      } catch (err) {
        log(`CHROME_PREFS_READ_WARNING ${prefsPath}: ${err.message}`);
      }
    }
  } catch (err) {
    log(`CHROME_PREFS_DISCOVER_WARNING ${err.message}`);
  }
  return path.join(os.homedir(), 'Downloads');
}

function scanDefaultDownloadDirs(before, ext, expectedName) {
  // Bound recovery to actual download directories; never recursively scan the
  // user's home or accept a different export section with the same BV number.
  const dirs = new Set([path.join(os.homedir(), 'Downloads'), path.join(os.homedir(), 'Desktop')]);
  for (const profile of [CONFIG.chromeBaseProfile, CONFIG.chromeProfile].filter(Boolean)) {
    dirs.add(getChromeDefaultDownloadDir(profile));
  }
  const found = [];
  for (const dir of dirs) {
    if (!dir || path.resolve(dir) === path.resolve(CONFIG.targetDir)) continue;
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (path.extname(name).toLowerCase() !== ext || !downloadedNameMatches(name, expectedName)) continue;
      const fullPath = path.join(dir, name);
      const stat = safeFileStat(fullPath);
      if (!stat?.isFile() || stat.size <= 0) continue;
      const previous = before.get(fullPath);
      // A pre-existing file outside the output directory is not this export.
      const fresh = before.has(fullPath) ? stat.mtimeMs > previous : stat.mtimeMs >= Date.now() - 30000;
      if (fresh) found.push({ fullPath, mtimeMs: stat.mtimeMs });
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found[0]?.fullPath || null;
}

function attachDownloadGuard(context) {
  // Observe only: the resolver is the sole owner of saving/adopting files.
  // A native CDP download may already be at its final path when the event fires.
  const guard = { downloads: [], stop() {} };
  if (!context || typeof context.on !== 'function') return guard;
  const listeners = new Map();
  const initialPages = new Set(context.pages());
  const popupDownloads = new Map();
  const seen = new WeakSet();
  const handlePage = page => {
    if (listeners.has(page)) return;
    const onDownload = download => {
      if (seen.has(download)) return;
      seen.add(download);
      guard.downloads.push(download);
      if (!initialPages.has(page)) popupDownloads.set(page, download);
      log(`DOWNLOAD_OBSERVED suggested=${download.suggestedFilename()}`);
    };
    listeners.set(page, onDownload);
    page.on('download', onDownload);
    page.evaluate(() => { window.__qwDownloadGuardActive = true; }).catch(() => {});
  };
  context.on('page', handlePage);
  for (const page of context.pages()) handlePage(page);
  guard.finishExport = async filename => {
    for (const [page, download] of popupDownloads) {
      if (filename && !downloadMatchesExport(download.suggestedFilename(), filename)) continue;
      popupDownloads.delete(page);
      if (page.isClosed()) continue;
      await page.evaluate(() => { window.__qwAllowClose = true; }).catch(() => {});
      // Only close transient download popups created by this task, never an
      // existing working tab or a popup navigated to an actual document.
      if (typeof page.opener === 'function' && await page.opener().catch(() => null) &&
          /^(about:blank|blob:)/.test(page.url())) {
        await page.close({ runBeforeUnload: false }).catch(() => {});
      }
    }
  };
  guard.stop = async () => {
    context.off('page', handlePage);
    for (const [page, listener] of listeners) {
      page.off('download', listener);
      if (!page.isClosed()) await page.evaluate(isNewPage => {
        window.__qwDownloadGuardActive = false;
        if (isNewPage) window.__qwAllowClose = true;
      }, !initialPages.has(page)).catch(() => {});
    }
    await guard.finishExport();
    listeners.clear();
    guard.downloads.length = 0;
  };
  return guard;
}

async function consumeGuardDownload(guard, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 5000);
  while (Date.now() < deadline) {
    if (guard && guard.downloads && guard.downloads.length > 0) return guard.downloads.shift();
    await sleep(200);
  }
  return (guard && guard.downloads && guard.downloads.shift()) || null;
}

async function saveDownloadAs(download, filename, before = new Map(), { signal } = {}) {
  if (signal?.aborted) return null;
  const suggested = download.suggestedFilename();
  const ext = path.extname(filename) || '.md';
  const directFile = findRecentDownloadedFile(before, ext, filename);
  if (directFile) return await adoptRecentDownloadedFile(directFile, filename);
  const outputPath = path.join(CONFIG.targetDir, filename);
  const stagingPath = `${outputPath}.${process.pid || 'worker'}-${Date.now()}.tmp`;
  try {
    await download.saveAs(stagingPath);
    if (signal?.aborted) return null;
    await waitForFileReady(stagingPath);
    if (signal?.aborted) return null;
    moveReplacing(stagingPath, outputPath);
    log(`DOWNLOAD_EVENT suggested=${suggested} saved=${outputPath}`);
    return outputPath;
  } catch (err) {
    if (signal?.aborted) return null;
    log(`DOWNLOAD_SAVEAS_WARNING ${err.message}`);
    // Never remove an existing native download while probing for recovery.
    const nativeFile = findRecentDownloadedFile(before, ext, filename)
      || (downloadMatchesExport(suggested, filename) ? findRecentDownloadedFile(before, ext, path.basename(suggested)) : null);
    if (nativeFile) return await adoptRecentDownloadedFile(nativeFile, filename);
    try {
      const tmpPath = await download.path();
      if (signal?.aborted) return null;
      if (tmpPath && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
        fs.copyFileSync(tmpPath, stagingPath);
        moveReplacing(stagingPath, outputPath);
        log(`DOWNLOAD_RECOVERED via temp path=${tmpPath} -> ${outputPath}`);
        return outputPath;
      }
    } catch (err2) {
      log(`DOWNLOAD_PATH_RECOVER_FAILED ${err2.message}`);
    }
    return null;
  } finally {
    if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
  }
}

async function resolveDownloadedPath(downloadOrPromise, before, filename, guard) {
  const ext = path.extname(filename) || '.md';
  const deadline = Date.now() + 30000;
  let pageDownload = null;
  let saveResult = null;
  let saving = false;
  let lastError = null;
  const handled = new Set();
  const controller = new AbortController();
  try {
  Promise.resolve(downloadOrPromise).then(download => { pageDownload = download; }, err => {
    log(`DOWNLOAD_EVENT_WARNING ${err.message}`);
  });
  while (Date.now() < deadline) {
    if (saveResult) return await waitForFileReady(saveResult);
    const recent = findRecentDownloadedFile(before, ext, filename);
    if (recent) return await adoptRecentDownloadedFile(recent, filename);
    const download = pageDownload || (guard && guard.downloads.shift());
    pageDownload = null;
    if (download && !handled.has(download)) {
      handled.add(download);
      if (downloadMatchesExport(download.suggestedFilename(), filename) && !saving) {
        saving = true;
        // Saving and disk detection run concurrently; popup events do not wait
        // for a download event on the main page (which may never arrive).
        saveDownloadAs(download, filename, before, { signal: controller.signal }).then(result => { saveResult = result; }, err => {
          lastError = err;
        }).finally(() => { saving = false; });
      }
    }
    await sleep(100);
  }
  const defaultFile = scanDefaultDownloadDirs(before, ext, filename);
  if (defaultFile) {
    await waitForFileReady(defaultFile);
    const finalPath = path.join(CONFIG.targetDir, filename);
    fs.copyFileSync(defaultFile, finalPath);
    log(`DOWNLOAD_RECOVERED_FROM_DEFAULT_DIR source=${defaultFile} saved=${finalPath}`);
    return finalPath;
  }
  throw lastError || new Error(`No downloaded ${ext} detected for ${filename} within 30 seconds`);
  } finally {
    controller.abort();
    if (guard?.finishExport) await guard.finishExport(filename);
  }
}

function safeFileStat(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat : null;
  } catch (err) {
    log(`FILE_STAT_SKIPPED path=${filePath} error=${err.code || err.message}`);
    return null;
  }
}

function originalMarkdownRank(exportPath, stem = '') {
  if (!exportPath || !fs.existsSync(exportPath)) return 0;
  const stat = safeFileStat(exportPath);
  if (!stat || stat.size <= 0) return 0;
  const name = path.basename(exportPath);
  if (path.extname(name).toLowerCase() !== '.md') return 0;
  const base = path.basename(name, '.md');
  const exportStem = stripExportSuffix(base);
  if (stem && exportStem !== stem) return 0;
  if (/_\u539f\u6587(?:_\d+)?$/u.test(base)) return 4;
  if (/_\u539f\u6587\u5bfc\u8bfb(?:_\d+)?$/u.test(base)) return 2;
  return 0;
}

function findOriginalMarkdownForItem(item, exportPaths) {
  const currentExports = Array.isArray(exportPaths) ? exportPaths : [];
  const targetExports = fs.existsSync(CONFIG.targetDir)
    ? fs.readdirSync(CONFIG.targetDir)
      .map(name => path.join(CONFIG.targetDir, name))
      .filter(exportPath => originalMarkdownRank(exportPath, item.stem) > 0)
    : [];
  const candidates = Array.from(new Set(currentExports.concat(targetExports)))
    .map(exportPath => ({ exportPath, rank: originalMarkdownRank(exportPath, item.stem) }))
    .filter(item => item.rank > 0 && fs.existsSync(item.exportPath))
    .map(item => ({ ...item, stat: safeFileStat(item.exportPath) }))
    .filter(item => item.stat)
    .map(item => ({ ...item, mtimeMs: item.stat.mtimeMs }))
    .sort((a, b) => b.rank - a.rank || b.mtimeMs - a.mtimeMs);
  if (candidates.length) {
    log(`ORIGINAL_MARKDOWN_SELECTED ${candidates[0].exportPath}`);
    return candidates[0].exportPath;
  }
  log(`ORIGINAL_MARKDOWN_CANDIDATES none stem=${item.stem} exports=${currentExports.join(';')}`);
  return null;
}

function buildDeepSeekPrompt(originalText) {
  const customPrompt = CONFIG.aiSummaryPrompt;
  if (customPrompt) {
    return `${originalText.trim()}

////
${customPrompt}`;
  }

  return `${originalText.trim()}

////
\u8f93\u51fa\u8981\u6c42\uff1a
\u53ea\u8f93\u51fa\u4e00\u4efd\u5b8c\u6574 HTML5 \u6587\u6863\uff0c\u4e0d\u8981\u8f93\u51fa\u4efb\u4f55\u89e3\u91ca\u3001\u89c4\u5212\u3001\u5927\u7eb2\u3001Markdown \u4ee3\u7801\u56f4\u680f\u6216\u201c\u4ee3\u7801\u5982\u4e0b\u201d\u7b49\u524d\u540e\u7f00\u3002
\u7b2c\u4e00\u4e2a\u53ef\u89c1\u5b57\u7b26\u5fc5\u987b\u662f <!DOCTYPE html>\uff0c\u6700\u540e\u4e00\u4e2a\u53ef\u89c1\u5185\u5bb9\u5fc5\u987b\u662f </html>\u3002
HTML \u4e2d\u4e0d\u5f97\u4f7f\u7528\u7701\u7565\u53f7\u5360\u4f4d\u3001\u793a\u4f8b\u5360\u4f4d\u3001TODO\u3001...\u3001\u201c\u7565\u201d\u7b49\u672a\u5b8c\u6210\u5185\u5bb9\u3002

\u57fa\u4e8e\u4ee5\u4e0a\u5185\u5bb9\uff0c\u8bf7\u4f60\u4f5c\u4e3a\u4e00\u4e2a\u4e13\u4e1a\u7684\u7f51\u6587\u7f16\u8f91\u5927\u5e08\uff0c\u7ed9\u51fa\u4e00\u7bc7\u903b\u8f91\u5c42\u5c42\u9012\u8fdb\uff0c\u7531\u6d45\u5165\u6df1\uff0c\u89c2\u70b9\u65b0\u9896\uff0c\u7528\u8bcd\u7cbe\u51c6\u6392\u7248\u7cbe\u7f8e\u7684\u4e0d\u5c11\u4e8e1\u4e07\u4e2a\u6c49\u5b57\u6587\u7ae0\uff0c\u4ee5\u4e00\u6bb5\u6838\u9a8c\u8fc7\u7684\u3001\u5b8c\u6574\u7684\u3001\u7b26\u5408W3C\u6807\u51c6\u7684HTML5\u4ee3\u7801\u8f93\u51fa\uff0c\u786e\u4fdd\u4ee3\u7801\u53ef\u76f4\u63a5\u7528\u4f60\u7684\u63a5\u53e3\u4e0b\u8f7d\u8fd0\u884c

\u7981\u8bed\uff1a\u70bc\u91d1\u672f\uff0cG\u70b9

\u540c\u65f6\u9700\u8981\u5305\u542b\u4ee5\u4e0b\u51c6\u5219

1.\u9ec4\u91d1\u6807\u9898\uff1a
     \u5438\u5f15\u773c\u7403\uff1a\u60ac\u5ff5\u3001\u53cd\u5dee\u3001\u6570\u5b57\u3001\u70ed\u8bcd\u3001\u7591\u95ee\u3001\u627f\u8bfa\u5229\u76ca\u7b49\u3002
     \u7cbe\u5f69\u5f00\u5934 (\u9ec4\u91d13\u79d2/\u524d100\u5b57)\uff1a
     \u8fc5\u901f\u6293\u4f4f\u7528\u6237\u6ce8\u610f\u529b\uff0c\u63d0\u51fa\u95ee\u9898\u3001\u5236\u9020\u60ac\u5ff5\u3001\u4eae\u51fa\u89c2\u70b9\u3001\u5f15\u53d1\u5171\u9e23\u3002

2.\u6e05\u6670\u7ed3\u6784\u4e0e\u903b\u8f91\uff1a
   \u5728\u6700\u5f00\u5934\u6807\u6ce8 \u4f5c\u8005 \u4ee5\u53ca \u80cc\u666f
   \u5728\u5f00\u7bc7\u9700\u8981\u5bf9\u6574\u4e2a\u6587\u7ae0\u7ed3\u6784\u8fdb\u884c\u7b80\u5355\u4ecb\u7ecd\uff0c\u6bcf\u4e2a\u6bb5\u843d\u9700\u8981\u5e8f\u53f7\u6807\u6ce8
    \u6bb5\u843d\u6e05\u6670\uff0c\u91cd\u70b9\u7a81\u51fa\uff0c\u903b\u8f91\u8fde\u8d2f\u3002

3.\u751f\u52a8\u6709\u8da3\u7684\u8868\u8fbe\uff1a
     \u63a5\u5730\u6c14\uff1a\u4f7f\u7528\u7f51\u611f\u8bcd\u6c47\u3001\u6d41\u884c\u8bed\u3001\u6897\uff08\u9002\u5ea6\u4e14\u6070\u5f53\uff09\u3002
     \u591a\u611f\u5b98\uff1a\u8c03\u52a8\u89c6\u89c9\u3001\u542c\u89c9\u3001\u55c5\u89c9\u3001\u5473\u89c9\u3001\u89e6\u89c9\u7684\u63cf\u8ff0\u3002
     \u5584\u7528\u4fee\u8f9e\uff1a\u6bd4\u55bb\u3001\u62df\u4eba\u3001\u6392\u6bd4\u3001\u53cd\u95ee\u7b49\u3002
     \u5236\u9020\u53cd\u5dee\uff1a\u6253\u7834\u5e38\u89c4\u8ba4\u77e5\uff0c\u5e26\u6765\u60ca\u559c\u3002

4.\u60c5\u611f\u5171\u9e23\u4e0e\u4ef7\u503c\u8f93\u51fa\uff1a
    \u6233\u75db\u70b9\uff1a\u8bf4\u51fa\u7528\u6237\u60f3\u8bf4\u4f46\u6ca1\u8bf4\u51fa\u6765\u7684\u8bdd\u3002
    \u7ed9\u5e0c\u671b\uff1a\u63d0\u4f9b\u89e3\u51b3\u65b9\u6848\u6216\u79ef\u6781\u7684\u60c5\u7eea\u5f15\u5bfc\u3002
    \u5f15\u53d1\u601d\u8003\uff1a\u63d0\u51fa\u6709\u6df1\u5ea6\u7684\u95ee\u9898\u6216\u89c2\u70b9\u3002`;
}

function isCompleteHtmlDocument(html) {
  return isCompleteHtmlDocumentCore(html);
}

function extractHtmlFromDeepSeekAnswer(text) {
  return extractHtmlFromDeepSeekAnswerCore(text, { log });
}

function saveDeepSeekHtml(originalMdPath, html) {
  const outputDir = process.env.QW_AI_OUTPUT_DIR || path.dirname(originalMdPath);
  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = replacePath(outputDir, deepSeekHtmlNameFromOriginal(originalMdPath));
  fs.writeFileSync(outputPath, html, 'utf8');
  log(`DeepSeek HTML \u5df2\u4fdd\u5b58: ${outputPath}`);
  return outputPath;
}

async function runApiGeneration(originalMdPath, originalText) {
  if (!CONFIG.aiApiModel) throw new Error('AI API model is empty.');
  const prompt = buildDeepSeekPrompt(originalText);
  const url = apiChatCompletionsUrl(CONFIG.aiApiBaseUrl);
  log(`AI API \u6b63\u5728\u751f\u6210 HTML model=${CONFIG.aiApiModel} url=${url.replace(/\/\/[^/@]+@/, '//***@')}`);
  const headers = { 'Content-Type': 'application/json' };
  if (CONFIG.aiApiKey.trim()) headers.Authorization = `Bearer ${CONFIG.aiApiKey.trim()}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.aiApiTimeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: CONFIG.aiApiModel,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.7,
      }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`AI API HTTP ${response.status}: ${text.slice(0, 1000)}`);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { output_text: text };
    }
    const answer = extractApiText(data);
    const html = extractHtmlFromDeepSeekAnswer(answer);
    if (!html) throw new Error('AI API response did not contain a complete HTML5 document.');
    const outputPath = saveDeepSeekHtml(originalMdPath, html);
    log(`AI API HTML \u5df2\u4fdd\u5b58: ${outputPath}`);
    return outputPath;
  } finally {
    clearTimeout(timeout);
  }
}

function cleanupDeepSeekProfileLocks() {
  const lockNames = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];
  for (const lockName of lockNames) {
    const lockPath = path.join(CONFIG.deepSeekProfile, lockName);
    if (!fs.existsSync(lockPath)) continue;
    try {
      fs.rmSync(lockPath, { force: true });
      log(`DEEPSEEK_PROFILE_LOCK_REMOVED ${lockPath}`);
    } catch (err) {
      log(`DEEPSEEK_PROFILE_LOCK_REMOVE_WARNING ${lockPath}: ${err.message}`);
    }
  }
}

async function isDeepSeekCdpReady() {
  try {
    const res = await fetch(`${CONFIG.deepSeekCdpUrl}/json/version`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

function cleanupDeepSeekChromeProcesses() {
  log('DEEPSEEK_PROCESS_CLEANUP disabled: existing browser sessions are preserved.');
}

async function ensureDeepSeekChrome() {
  if (await isDeepSeekCdpReady()) {
    log(`DeepSeek Chrome remote debugging is already available on ${CONFIG.deepSeekDebugPort}.`);
    return;
  }
  if (!fs.existsSync(CONFIG.chromePath)) {
    throw new Error(`Chrome not found: ${CONFIG.chromePath}`);
  }
  copyProfileIfNeeded(CONFIG.deepSeekBaseProfile, CONFIG.deepSeekProfile);
  fs.mkdirSync(CONFIG.deepSeekProfile, { recursive: true });
  cleanupDeepSeekChromeProcesses();
  if (isChromeProfileInUse(CONFIG.deepSeekProfile)) {
    throw new Error(`DeepSeek profile is busy. Close its login window or wait for the current AI task: ${CONFIG.deepSeekProfile}`);
  }
  cleanupDeepSeekProfileLocks();
  log(`Starting DeepSeek Chrome with remote debugging on port ${CONFIG.deepSeekDebugPort}.`);
  const child = spawn(CONFIG.chromePath, [
    `--remote-debugging-port=${CONFIG.deepSeekDebugPort}`,
    `--user-data-dir=${CONFIG.deepSeekProfile}`,
    CONFIG.deepSeekUrl,
  ], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await isDeepSeekCdpReady()) return;
    await sleep(1000);
  }
  throw new Error(`DeepSeek Chrome remote debugging did not start on ${CONFIG.deepSeekDebugPort}.`);
}

async function visibleTextExists(page, text) {
  return await page.getByText(text, { exact: false }).first().isVisible({ timeout: 1500 }).catch(() => false);
}

async function ensureDeepSeekThinkingMode(page) {
  const wantDeep = CONFIG.deepSeekThinkingMode === 'deep';
  const result = await page.evaluate(() => {
    const visible = el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const buttons = [...document.querySelectorAll('button,[role="button"],.ds-toggle-button')]
      .filter(el => visible(el))
      .map(el => {
        const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        const rect = el.getBoundingClientRect();
        const selected = el.getAttribute('aria-pressed') === 'true'
          || el.getAttribute('aria-selected') === 'true'
          || /selected|active|checked/i.test(String(el.className || ''));
        return { el, text, selected, y: rect.top, x: rect.left, rect: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } };
      })
      .filter(item => item.text.includes('\u6df1\u5ea6\u601d\u8003') && !item.text.includes('\u667a\u80fd\u641c\u7d22'))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const target = buttons[0];
    if (!target) return { found: false, clicked: false, selected: false };
    return { found: true, selected: target.selected, x: target.rect.x, y: target.rect.y };
  });
  if (!result.found) {
    log('DeepSeek thinking mode toggle not found; continuing with current mode.');
    return;
  }
  if (result.selected !== wantDeep) {
    await page.mouse.click(result.x, result.y);
    await page.waitForTimeout(800);
    log(wantDeep ? '\u5df2\u6253\u5f00 DeepSeek \u6df1\u5ea6\u601d\u8003\u6a21\u5f0f' : '\u5df2\u5207\u6362 DeepSeek \u5feb\u901f\u6a21\u5f0f');
  } else {
    log(wantDeep ? 'DeepSeek \u6df1\u5ea6\u601d\u8003\u6a21\u5f0f\u5df2\u5904\u4e8e\u6253\u5f00\u72b6\u6001' : 'DeepSeek \u5feb\u901f\u6a21\u5f0f\u5df2\u5904\u4e8e\u6253\u5f00\u72b6\u6001');
  }
}

async function prepareDeepSeekPage(page) {
  if (page.url() !== CONFIG.deepSeekUrl) {
    await page.goto(CONFIG.deepSeekUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});

  const readyDeadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < readyDeadline) {
    if (await visibleTextExists(page, '\u4e13\u5bb6\u6a21\u5f0f')) break;
    if (await page.locator('textarea, [contenteditable="true"], [role="textbox"]').first().isVisible({ timeout: 1500 }).catch(() => false)) break;
    log('DeepSeek \u9875\u9762\u672a\u5c31\u7eea\uff0c\u5982\u9700\u767b\u5f55\u8bf7\u5728\u6253\u5f00\u7684\u6d4f\u89c8\u5668\u4e2d\u5b8c\u6210\u3002');
    await page.waitForTimeout(10000);
  }

  if (await visibleTextExists(page, '\u4e13\u5bb6\u6a21\u5f0f')) {
    const expert = page.getByText('\u4e13\u5bb6\u6a21\u5f0f', { exact: false }).last();
    await expert.scrollIntoViewIfNeeded().catch(() => {});
    await expert.click({ timeout: 10000 }).catch(async () => {
      const point = await page.evaluate(() => {
        const visible = el => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        };
        const nodes = [...document.querySelectorAll('button,div,span')].filter(el => visible(el) && (el.innerText || '').includes('\u4e13\u5bb6\u6a21\u5f0f'));
        const el = nodes[nodes.length - 1];
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      if (!point) throw new Error('DeepSeek expert mode button not found');
      await page.mouse.click(point.x, point.y);
    });
    await page.waitForTimeout(1000);
    log('\u5df2\u9009\u62e9 DeepSeek \u4e13\u5bb6\u6a21\u5f0f');
  } else if (await page.locator('textarea, [contenteditable="true"], [role="textbox"]').first().isVisible().catch(() => false)) {
    log('DeepSeek merged-mode UI detected; using the available chat composer.');
  } else {
    await saveDebugSnapshot(page, 'deepseek-composer-not-found', { force: true });
    throw new Error('DeepSeek input box not visible; login or verification may be required');
  }

  await ensureDeepSeekThinkingMode(page);
  return page;
}

async function openDeepSeekHeadlessSession() {
  if (!fs.existsSync(CONFIG.chromePath)) {
    throw new Error(`Chrome not found: ${CONFIG.chromePath}`);
  }
  copyProfileIfNeeded(CONFIG.deepSeekBaseProfile, CONFIG.deepSeekProfile);
  fs.mkdirSync(CONFIG.deepSeekProfile, { recursive: true });
  cleanupDeepSeekChromeProcesses({ includeDebugPort: true });
  if (isChromeProfileInUse(CONFIG.deepSeekProfile)) {
    throw new Error(`DeepSeek profile is busy. Close its login window or wait for the current AI task: ${CONFIG.deepSeekProfile}`);
  }
  cleanupDeepSeekProfileLocks();
  log('Starting DeepSeek Chrome in headless mode.');
  const context = await chromium.launchPersistentContext(CONFIG.deepSeekProfile, {
    executablePath: CONFIG.chromePath,
    headless: true,
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
    args: [
      '--disable-gpu',
      '--no-sandbox',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--mute-audio',
    ],
  });
  const page = context.pages()[0] || await context.newPage();
  try {
    await prepareDeepSeekPage(page);
    return { context, page };
  } catch (err) {
    await context.close().catch(() => {});
    throw err;
  }
}

async function openDeepSeekExpertMode() {
  log('\u6b63\u5728\u6253\u5f00 DeepSeek \u4e13\u5bb6\u6a21\u5f0f');
  if (process.env.QW_DEEPSEEK_CDP_REUSE === '1') {
    const browser = await chromium.connectOverCDP(CONFIG.deepSeekCdpUrl);
    const context = browser.contexts()[0];
    const page = await context.newPage();
    try {
      await prepareDeepSeekPage(page);
      return { page, context: { close: async () => { await require('./lib/gemini-recovery.cjs').closePageReliably(page, { timeoutMs: 8000, label: 'DeepSeek 对话关闭', log }).catch(() => {}); await browser.close().catch(() => {}); } } };
    } catch (error) { await require('./lib/gemini-recovery.cjs').closePageReliably(page, { timeoutMs: 8000, label: 'DeepSeek 对话关闭', log }).catch(() => {}); await browser.close().catch(() => {}); throw error; }
  }
  if (CONFIG.deepSeekHeadless) {
    log('DeepSeek AI summary is running in headless mode.');
    return await openDeepSeekHeadlessSession();
  }
  await ensureDeepSeekChrome();
  const browser = await chromium.connectOverCDP(CONFIG.deepSeekCdpUrl);
  const context = browser.contexts()[0] || await browser.newContext({ acceptDownloads: true });
  // Each task owns one fresh conversation; never share another task's composer.
  const page = await context.newPage();
  try {
    if (!CONFIG.deepSeekHeadless) await page.bringToFront().catch(() => {});
    await prepareDeepSeekPage(page);
    return { context: { close: async () => { await require('./lib/gemini-recovery.cjs').closePageReliably(page, { timeoutMs: 8000, label: 'DeepSeek 对话关闭', log }).catch(() => {}); } }, page };
  } catch (err) {
    await require('./lib/gemini-recovery.cjs').closePageReliably(page, { timeoutMs: 8000, label: 'DeepSeek 对话关闭', log }).catch(() => {});
    throw err;
  }
}
async function setDeepSeekInput(page, prompt) {
  const locator = page.locator('textarea, [contenteditable="true"], [role="textbox"]').last();
  await locator.waitFor({ state: 'visible', timeout: 60000 });
  await locator.click({ timeout: 10000 });
  try {
    await locator.fill(prompt, { timeout: 60000 });
    return;
  } catch (err) {
    log(`DeepSeek input fill fallback: ${err.message}`);
  }
  const ok = await page.evaluate(value => {
    const visible = el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const candidates = [...document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')].filter(visible);
    const el = candidates[candidates.length - 1];
    if (!el) return false;
    el.focus();
    if ('value' in el) {
      el.value = value;
    } else {
      el.textContent = value;
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, prompt);
  if (!ok) throw new Error('DeepSeek input box not found');
}

async function clickDeepSeekSend(page) {
  const point = await page.evaluate(() => {
    const visible = el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const input = [...document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')]
      .filter(visible)
      .map(el => ({ el, rect: el.getBoundingClientRect() }))
      .sort((a, b) => b.rect.bottom - a.rect.bottom)[0];
    const inputRect = input?.rect || { left: 0, top: window.innerHeight * 0.45, right: window.innerWidth, bottom: window.innerHeight };
    const buttons = [...document.querySelectorAll('button,[role="button"]')]
      .filter(el => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true')
      .map(el => {
        const rect = el.getBoundingClientRect();
        const text = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''} ${el.title || ''}`;
        const hasSvg = !!el.querySelector('svg');
        const style = getComputedStyle(el);
        let score = 0;
        if (/发送|send|submit|upload|arrow|上箭头/i.test(text)) score += 5000;
        if (hasSvg) score += 1200;
        if (rect.left >= inputRect.left - 80 && rect.right <= inputRect.right + 80 && rect.top >= inputRect.top - 80 && rect.bottom <= inputRect.bottom + 80) score += 3000;
        if (rect.right > window.innerWidth * 0.65) score += 1500;
        if (rect.bottom > window.innerHeight * 0.55) score += 1000;
        if (style.backgroundColor && !['rgba(0, 0, 0, 0)', 'transparent', 'rgb(255, 255, 255)'].includes(style.backgroundColor)) score += 300;
        if (/深度思考|智能搜索|识图模式|快速模式|专家模式/.test(text)) score -= 6000;
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, score, text };
      })
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score);
    return buttons[0] || null;
  });

  if (point) {
    await page.mouse.click(point.x, point.y);
    log(`Clicked DeepSeek send button at ${point.x.toFixed(1)}, ${point.y.toFixed(1)}`);
    return;
  }

  log('DeepSeek send button not found, falling back to keyboard submit.');
  await page.keyboard.press('Control+Enter').catch(() => {});
  await page.waitForTimeout(800);
  await page.keyboard.press('Enter').catch(() => {});
}
async function submitDeepSeekPrompt(page, prompt) {
  log('DeepSeek \u6b63\u5728\u8f93\u5165\u539f\u6587\u548c\u63d0\u793a\u8bcd');
  await setDeepSeekInput(page, prompt);
  await page.waitForTimeout(800);
  await clickDeepSeekSend(page);
  log('DeepSeek \u5df2\u53d1\u9001\u751f\u6210\u8bf7\u6c42');
}

async function waitForDeepSeekHtml(page) {
  log('正在等待 DeepSeek 返回完整 HTML');
  const deadline = Date.now() + CONFIG.deepSeekTimeoutMs;
  let lastHtml = null;
  let stableSince = 0;
  let lastText = '';
  let lastProgressAt = Date.now();
  let continuationCount = 0;
  let lastContinuedText = null;
  while (Date.now() < deadline) {
    await page.waitForTimeout(5000);
    const state = await page.evaluate(() => {
      const bodyText = document.body?.innerText || '';
      const stopButton = [...document.querySelectorAll('button,[role="button"],[aria-label],[title]')]
        .some(el => /停止生成|停止回答|Stop generating/i.test(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.innerText || ''}`) &&
          (el.innerText || '').length < 50 && el.getBoundingClientRect().width > 0);
      // Prefer non-nested code blocks so continuation chunks are not duplicated
      // by parent message wrappers or the nested <code> within a <pre>.
      const codeBlocks = [...document.querySelectorAll('pre')];
      const nodes = codeBlocks.length ? codeBlocks : [...document.querySelectorAll('.ds-markdown,.markdown,article,[class*="answer"]')]
        .filter(el => !el.parentElement?.closest('.ds-markdown,.markdown,article,[class*="answer"]'));
      const textBlocks = nodes.map(el => el.innerText || el.textContent || '').filter(Boolean);
      const canContinue = [...document.querySelectorAll('button,[role="button"],div,span')]
        .some(el => (el.innerText || '').trim() === '继续生成' && el.getBoundingClientRect().width > 0);
      return { bodyText, textBlocks, canContinue, generating: stopButton || /停止生成|正在生成|思考中|回答中/.test(bodyText) };
    });
    // The visible body includes answers outside code fences, and is authoritative
    // when it contains a document start. Never prefer an older pre over it.
    const candidates = [/(?:<!DOCTYPE\s+html\b|<html\b)/i.test(state.bodyText || '')
      ? state.bodyText : state.textBlocks.join('\n')].filter(Boolean);
    const progressText = candidates.join('\n');
    if (progressText !== lastText) { lastText = progressText; lastProgressAt = Date.now(); }
    // Extraction normalization may append </body></html> to a fragment. It is
    // valid for recovery of finished responses, NOT proof streaming has ended.
    // A later document start invalidates earlier complete history. Continuation
    // chunks without a new start remain attached to the current document.
    const currentDocuments = candidates.map(text => {
      const starts = [...text.matchAll(/<!DOCTYPE\s+html\b[^>]*>|<html\b[^>]*>/gi)];
      if (starts.length && /^<!DOCTYPE/i.test(starts.at(-1)[0])) return text.slice(starts.at(-1).index);
      // <html> immediately following a doctype belongs to the same document.
      const lastHtml = starts.filter(m => /^<html/i.test(m[0])).at(-1);
      if (!lastHtml) return text;
      const preceding = starts.filter(m => m.index < lastHtml.index).at(-1);
      const start = preceding && /^<!DOCTYPE/i.test(preceding[0]) &&
        !text.slice(preceding.index + preceding[0].length, lastHtml.index).trim() ? preceding.index : lastHtml.index;
      return text.slice(start);
    });
    const html = currentDocuments.filter(text => /<\/html\s*>/i.test(text) && /<\/body\s*>/i.test(text))
      .map(extractHtmlFromDeepSeekAnswer).find(Boolean);
    if (!html) {
      lastHtml = null;
      stableSince = 0;
      if (!state.generating && state.canContinue && progressText !== lastContinuedText) {
        if (continuationCount >= 3) throw new Error('DeepSeek continuation limit reached; incomplete output was not saved.');
        await page.getByText('继续生成', { exact: true }).last().click({ timeout: 10000 });
        continuationCount++;
        lastContinuedText = progressText;
        lastProgressAt = Date.now();
        log(`DeepSeek 达到单次输出上限，继续生成 ${continuationCount}/3。`);
        continue;
      }
      if (!state.generating && Date.now() - lastProgressAt > 180000) {
        await saveDebugSnapshot(page, 'deepseek-incomplete-idle', { force: true });
        throw new Error('DeepSeek output stopped without a complete HTML document; transcript is preserved.');
      }
      log('DeepSeek 正在生成，尚未收到完整 HTML 结束标记。');
      continue;
    }
    if (html !== lastHtml) { lastHtml = html; stableSince = Date.now(); }
    if (!state.generating && Date.now() - stableSince >= 15000) return html;
    log('DeepSeek 完整 HTML 已出现，等待生成结束和内容稳定。');
  }
  await saveDebugSnapshot(page, 'deepseek-html-timeout', { force: true });
  throw new Error('DeepSeek response did not contain a complete, stable HTML document before timeout');
}

async function runDeepSeekGeneration(originalMdPath) {
  if (!CONFIG.deepSeekEnabled) {
    log('AI generation skipped because QW_DEEPSEEK_ENABLED=0.');
    return null;
  }
  if (!originalMdPath || !fs.existsSync(originalMdPath)) {
    log('AI generation skipped: archived original markdown not found.');
    return null;
  }
  const originalText = fs.readFileSync(originalMdPath, 'utf8');
  if (!originalText.trim()) {
    log('AI generation skipped: original markdown is empty.');
    return null;
  }

  if (CONFIG.aiProvider === 'api') {
    try {
      return await runApiGeneration(originalMdPath, originalText);
    } catch (err) {
      log(`AI API \u751f\u6210\u5931\u8d25\uff0c\u4e0d\u5f71\u54cd\u8f6c\u5199\u7ed3\u679c: ${err.stack || err.message}`);
      return null;
    }
  }

  let session = null;
  try {
    session = await openDeepSeekExpertMode();
    const prompt = buildDeepSeekPrompt(originalText);
    await submitDeepSeekPrompt(session.page, prompt);
    const html = await waitForDeepSeekHtml(session.page);
    return saveDeepSeekHtml(originalMdPath, html);
  } catch (err) {
    log(`DeepSeek \u751f\u6210\u5931\u8d25\uff0c\u4e0d\u5f71\u54cd\u8f6c\u5199\u7ed3\u679c: ${err.stack || err.message}`);
    return null;
  } finally {
    if (session) await session.context.close().catch(err => log(`DeepSeek browser close warning: ${err.message}`));
  }
}

async function ensureRecordForFile(page, context, item, session = null) {
  let activePage = page;
  await runUploadWithRecovery(item, {
    dir: CONFIG.targetDir,
    log,
    delay: sleep,
    attempt: async (_, beforeConfirm) => {
      if (session && (!activePage || activePage.isClosed?.())) {
        activePage = await recoverPage(session);
      }
      const activeContext = session?.context || context;
      activePage = await ensureRecordForFileAttempt(activePage, activeContext, item, beforeConfirm, {
        session,
        onPageRecovered: nextPage => {
          if (!nextPage) return;
          activePage = nextPage;
          if (session) session.page = nextPage;
        },
      }) || activePage;
    },
  });
  return activePage;
}

async function ensureRecordForFileAttempt(page, context, item, beforeConfirm=()=>{}, options = {}) {
  let activePage = page;
  const handlePageRecovered = nextPage => {
    if (!nextPage) return;
    activePage = nextPage;
    options.onPageRecovered?.(nextPage);
  };
  log(`ENSURE_RECORD ${item.filePath}`);
  await ensurePageReady(activePage);

  const client = await boundedCall(()=>context.newCDPSession(activePage),{timeoutMs:15000,label:'千问页面 CDP'});
  await client.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: CONFIG.targetDir,
    eventsEnabled: true,
  }).catch(err => log(`Download behavior warning: ${err.message}`));
  await client.send('Page.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: CONFIG.targetDir,
  }).catch(err => log(`Page download behavior warning: ${err.message}`));

  const existing = await findExportableRecord(activePage, item.stem);
  if (existing) {
    log(`Skip upload because target is already exportable: ${item.stem}`);
    log(`Waiting ${CONFIG.exportWaitMs / 1000} seconds after exportable state before export.`);
    await activePage.waitForTimeout(CONFIG.exportWaitMs);
    return activePage;
  }

  const existingRecord = await findRecord(activePage, item.stem, { allowFallback: false });
  if (existingRecord) {
    log(`Skip upload because target record already exists; waiting for exportable state: ${item.stem}`);
    await waitForExportableRecord(activePage, item.stem, CONFIG.transcriptionWaitMs, {
      session: options.session,
      onPageRecovered: handlePageRecovered,
      uploadedInThisAttempt: false,
    });
    log(`Waiting ${CONFIG.exportWaitMs / 1000} seconds after exportable state before export.`);
    await activePage.waitForTimeout(CONFIG.exportWaitMs);
    return activePage;
  }

  if(item.uploadMayHaveSubmitted){
    log(`QIANWEN_UPLOAD_OBSERVE 上次确认结果尚未明确，仅等待原记录，不重复上传：${item.stem}`);
    await waitForExportableRecord(activePage,item.stem,CONFIG.transcriptionWaitMs,{
      session:options.session,
      onPageRecovered:handlePageRecovered,
      uploadedInThisAttempt:false,
    });
    await activePage.waitForTimeout(CONFIG.exportWaitMs);
    return activePage;
  }
  if(CONFIG.headless){
    await boundedCall(()=>restoreGeminiWindow(context.browser(),activePage,{offscreen:true}),{timeoutMs:10000,label:'千问上传窗口离屏准备'});
    activePage.__qwQuietMinimized=false;
  }
  const stopDiagnostics=attachUploadDiagnostics(activePage,log);
  try {
  log(`QIANWEN_UPLOAD_CHOOSER sizeMB=${(fs.statSync(item.filePath).size/1024/1024).toFixed(1)}`);
  await selectUploadFile(activePage,item.filePath);
  log('File selected.');
  await activePage.waitForTimeout(2500);
  beforeConfirm();
  await clickConfirm(activePage);
  log('Upload confirmed.');
  log(`Waiting ${CONFIG.uploadWaitMs / 1000} seconds for upload handoff before checking transcription state.`);
  let handoffRecovered = false;
  try {
    await activePage.waitForTimeout(CONFIG.uploadWaitMs);
  } catch (waitErr) {
    if (!isClosedTargetError(waitErr) || !options.session) throw waitErr;
    log(`QIANWEN_UPLOAD_HANDOFF_RECOVER ${item.stem}: ${String(waitErr.message || waitErr).split('\n')[0]}`);
    const recovered = await recoverPage(options.session);
    handlePageRecovered(recovered);
    handoffRecovered = true;
  }
  // V18b: 上传分支也加超时，避免大文件/慢速转写时等30分钟；超时抛由processFileWithExportRetries捕获→走DOM_PRIMARY
  await waitForExportableRecord(activePage, item.stem, CONFIG.transcriptionWaitMs, {
    session: options.session,
    onPageRecovered: handlePageRecovered,
    uploadedInThisAttempt: true,
    alreadyRecovered: handoffRecovered,
  });
  log(`Waiting ${CONFIG.exportWaitMs / 1000} seconds after exportable state before export.`);
  await activePage.waitForTimeout(CONFIG.exportWaitMs);
  return activePage;
  } finally {try { stopDiagnostics(); } catch {}}
}

async function exportSingleSection(page, context, item, sectionLabel, outputFilename) {
  log(`EXPORT_SECTION ${sectionLabel} ${item.stem}`);
  await ensureAudioReadPage(page);
  const before = currentFileMap();
  const sourceRecord=CONFIG.taskMode?await findRecord(page,item.stem,{allowFallback:false}):null;
  if(CONFIG.taskMode&&(!sourceRecord||!matchesRecordTitle(sourceRecord.title||sourceRecord.text.split('\n')[0],item.stem)))throw new Error(`导出记录来源无法确认：${item.stem}`);
  const client = await boundedCall(()=>context.newCDPSession(page),{timeoutMs:15000,label:'千问页面 CDP'});
  await client.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: CONFIG.targetDir,
    eventsEnabled: true,
  }).catch(err => log(`Download behavior warning: ${err.message}`));
  await client.send('Page.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: CONFIG.targetDir,
  }).catch(err => log(`Page download behavior warning: ${err.message}`));

  await openExportDialog(page, item.stem);
  let selectedLabel = sectionLabel;
  if (Array.isArray(sectionLabel)) {
    selectedLabel = await chooseOnlyFirstAvailableExportSection(page, sectionLabel);
    log(`Selected export section: ${selectedLabel}`);
  } else {
    await chooseOnlyExportSection(page, sectionLabel);
  }
  const formatResult = await chooseDocumentFormat(page, '.md', { sectionLabel: selectedLabel });
  const actualFormat = formatResult?.format || '.md';
  const guard = context.__downloadGuard || attachDownloadGuard(context);
  guard.downloads.length = 0;
  const downloadPromise = page.waitForEvent('download', { timeout: 30000 }).catch(() => null);
  await clickBlueExport(page);

  const rawFilename = typeof outputFilename === 'function' ? outputFilename(selectedLabel) : outputFilename;
  const finalFilename = actualFormat === '.docx'
    ? rawFilename.replace(/\.md$/i, '.docx')
    : actualFormat === '.txt'
      ? rawFilename.replace(/\.md$/i, '.txt')
      : rawFilename;
  let outputPath = await resolveDownloadedPath(downloadPromise, before, finalFilename, guard).catch(async err => {
    await saveDebugSnapshot(page, `download-timeout-${item.stem}`, { force: true });
    throw err;
  });
  if (path.extname(outputPath).toLowerCase() === '.docx') {
    const derivedMd = createMarkdownFromDocx(outputPath);
    if (derivedMd && fs.existsSync(derivedMd)) {
      outputPath = derivedMd;
    }
  } else if (path.extname(outputPath).toLowerCase() === '.txt') {
    const txtContent = fs.readFileSync(outputPath, 'utf8').replace(/^\uFEFF/, '');
    const mdTarget = replacePath(path.dirname(outputPath), path.basename(outputPath).replace(/\.txt$/i, '.md'));
    fs.writeFileSync(mdTarget, txtContent.endsWith('\n') ? txtContent : `${txtContent}\n`, 'utf8');
    outputPath = mdTarget;
    log(`TXT_CONVERTED_TO_MD ${outputPath}`);
  }
  const outputSize = fs.statSync(outputPath).size;
  if(CONFIG.taskMode)writeTranscriptProof(outputPath,{stem:item.sourceStem||item.stem,recordStem:item.stem,mediaPath:item.filePath,recordTitle:sourceRecord.title||sourceRecord.text.split('\n')[0],method:actualFormat==='.docx'?'native-docx-export':'native-export'});
  log(`DONE ${outputPath} (${outputSize} bytes)`);
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(500);
  return outputPath;
}

async function exportRecord(page, context, item) {
  log(`EXPORT_RECORD ${item.stem}`);
  const originalPath = await exportSingleSection(page, context, item, '\u539f\u6587', primaryExportName(item.sourceStem||item.stem, '.md'));
  await sleep(500);
  const relatedExports = [originalPath].filter(Boolean);
  addDerivedMarkdownFromDocx(relatedExports);
  const originalMarkdown = findOriginalMarkdownForItem({...item,stem:item.sourceStem||item.stem}, relatedExports);
  if (!originalMarkdown) throw new Error(`No original markdown export was found for ${item.stem}.`);
  return originalMarkdown;
}

async function recoverPage(session) {
  try {
    const page = await openPage(session.context);
    await ensureAudioReadPage(page);
    session.page = page;
    return page;
  } catch (err) {
    log(`RECOVER_PAGE_FAILED context may be closed: ${err.message}`);
    try {
      const newSession = await openAutomationSession();
      const oldClose = session.close;
      session.context = newSession.context;
      session.page = newSession.page;
      session.close = async () => { await oldClose().catch(() => {}); await newSession.close(); };
      log(`RECOVER_PAGE_REBUILT new browser session established.`);
      return newSession.page;
    } catch (err2) {
      log(`RECOVER_PAGE_REBUILD_FAILED ${err2.message}`);
      throw err2;
    }
  }
}

async function findRowDeleteIconPoint(page, stem, record) {
  if (!record?.rect) return null;
  const spec = matchSpecForStem(stem);
  return await page.evaluate(({ spec, record }) => {
    const rowRect = record?.rect || null;
    if (!rowRect) return null;
    const cy = rowRect.y + rowRect.h / 2;
    const rowLeft = rowRect.x;
    const rowRight = rowRect.x + rowRect.w;
    const controls = [...document.querySelectorAll('svg,button,[role=button],span')]
      .map(el => {
        const rect = el.getBoundingClientRect();
        const parts = [];
        let cur = el;
        for (let i = 0; cur && i < 5; i += 1, cur = cur.parentElement) {
          parts.push(cur.className?.toString?.() || '');
          parts.push(cur.getAttribute?.('aria-label') || '');
          parts.push(cur.getAttribute?.('title') || '');
          parts.push(cur.getAttribute?.('data-icon') || '');
          parts.push(cur.innerText || '');
        }
        return { rect, meta: parts.join(' ').toLowerCase() };
      })
      .filter(x => {
        const centerY = x.rect.y + x.rect.height / 2;
        const centerX = x.rect.x + x.rect.width / 2;
        return x.rect.width > 0
          && x.rect.height > 0
          && Math.abs(centerY - cy) < Math.max(70, rowRect.h * 0.9)
          && centerX > rowLeft + Math.min(220, rowRect.w * 0.3)
          && centerX < rowRight + 80
          && /delete|trash|remove|anticon-delete|\u5220\u9664|\u5783\u573e/.test(x.meta);
      })
      .sort((a, b) => (a.rect.width * a.rect.height) - (b.rect.width * b.rect.height));
    const target = controls[0];
    if (!target) return null;
    const x = target.rect.x + target.rect.width / 2;
    const y = target.rect.y + target.rect.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    return { x, y };
  }, { spec, record }).catch(() => null);
}

async function clickDeleteConfirmDialog(page) {
  const confirmRe = /^(\u786e\u5b9a\u5220\u9664|\u786e\u8ba4\u5220\u9664|\u7acb\u5373\u5220\u9664|\u786e\u5b9a|\u786e\u8ba4|\u5220\u9664|\u597d\u7684|\u662f)$/;
  const explicitDeleteRe = /^(\u786e\u5b9a\u5220\u9664|\u786e\u8ba4\u5220\u9664|\u7acb\u5373\u5220\u9664)$/;
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    const confirmPoint = await page.evaluate(() => {
      const dialogConfirmRe = /^(\u786e\u5b9a\u5220\u9664|\u786e\u8ba4\u5220\u9664|\u7acb\u5373\u5220\u9664|\u786e\u5b9a|\u786e\u8ba4|\u5220\u9664|\u597d\u7684|\u662f)$/;
      const explicitRe = /^(\u786e\u5b9a\u5220\u9664|\u786e\u8ba4\u5220\u9664|\u7acb\u5373\u5220\u9664)$/;
      const dialogSelector = '.ant-modal,.ant-popconfirm,[role=dialog],.ant-modal-confirm,[class*="modal"],[class*="dialog"],[class*="confirm"]';
      const dialogs = [...document.querySelectorAll(dialogSelector)]
        .filter(el => {
          const r = el.getBoundingClientRect();
          if (r.width < 120 || r.height < 60) return false;
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0;
        });
      const roots = dialogs.length ? dialogs : [document.body];
      const matchRe = dialogs.length ? dialogConfirmRe : explicitRe;
      const buttons = roots.flatMap(d => [...d.querySelectorAll('button,[role=button],a,div,span')])
        .map(el => {
          const rect = el.getBoundingClientRect();
          const text = (el.innerText || '').replace(/\s+/g, '');
          const cls = String(el.className || '');
          const isBtn = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || /btn|button/i.test(cls);
          return { rect, text, isBtn, explicit: explicitRe.test(text), primary: /primary|danger|dangerous|confirm|ok|red/i.test(cls), area: rect.width * rect.height };
        })
        .filter(x => x.rect.width > 0 && x.rect.height > 0 && x.rect.width <= 260 && x.rect.height <= 80 && matchRe.test(x.text))
        .sort((a, b) => Number(b.explicit) - Number(a.explicit) || Number(b.isBtn) - Number(a.isBtn) || Number(b.primary) - Number(a.primary) || a.area - b.area || b.rect.x - a.rect.x);
      const target = buttons[0];
      return target ? { x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 } : null;
    }).catch(() => null);
    if (confirmPoint) {
      await clickAt(page, confirmPoint, 'confirm delete dialog');
      return true;
    }
    if (typeof page.getByRole === 'function') {
      try {
        const btn = page.getByRole('button', { name: confirmRe }).last();
        if (await btn.isVisible({ timeout: 200 }).catch(() => false)) {
          await btn.click({ timeout: 3000 });
          log('Clicked confirm delete dialog via role button');
          return true;
        }
      } catch {}
    }
    if (typeof page.getByText === 'function') {
      try {
        const txt = page.getByText(explicitDeleteRe).last();
        if (await txt.isVisible({ timeout: 200 }).catch(() => false)) {
          await txt.click({ timeout: 3000 });
          log('Clicked confirm delete dialog via text locator');
          return true;
        }
      } catch {}
    }
    await sleep(250);
  }
  return false;
}

async function deleteExportedRecord(page, stem) {
  if (!page || page.isClosed?.() || typeof page.evaluate !== 'function') return false;
  let restoredForDelete = false;
  try {
    if (CONFIG.headless && page.__qwQuietMinimized && typeof page.context === 'function') {
      try {
        await boundedCall(() => restoreGeminiWindow(page.context().browser(), page, { offscreen: true }), { timeoutMs: 8000, label: '千问删除记录窗口离屏准备' });
        page.__qwQuietMinimized = false;
        restoredForDelete = true;
      } catch {}
    }
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await ensureAudioReadPage(page);
      await clearFloatingUi(page);
      let record = await findRecord(page, stem, { allowFallback: false });
      if (!record) {
        log(`QIANWEN_RECORD_DELETE_SKIPPED record already absent: ${stem}`);
        return true;
      }
      if (record.rect && typeof scrollRecordActionIntoView === 'function') {
        await scrollRecordActionIntoView(page, stem, record).catch(() => {});
        record = await findRecord(page, stem, { allowFallback: false }) || record;
      }

      // Path A: inline delete/trash icon directly on the row
      const inlineTrash = await findRowDeleteIconPoint(page, stem, record);
      let triggered = false;
      if (inlineTrash) {
        await clickAt(page, inlineTrash, 'row inline delete');
        triggered = true;
      } else {
        // Path B: open row "more" dropdown menu and click delete item
        const morePoint = await getMoreIconPoint(page, stem, record);
        if (!morePoint) {
          log(`QIANWEN_DELETE_RECORD_WARNING attempt ${attempt}/2 cannot locate more menu for ${stem}`);
          if (attempt < 2) { await sleep(600); continue; }
          return false;
        }
        await clickAt(page, morePoint, 'row more menu (delete)');
        await page.waitForFunction(() => [...document.querySelectorAll('.ant-dropdown,.ant-popover,.ant-menu,[role=menu],.ant-dropdown-menu,[class*="dropdown"],[class*="popover"]')].some(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && /(\u5220\u9664|\u79fb\u9664)/.test(el.innerText || '');
        }), null, { timeout: 6000 }).catch(() => {});

        const deletePoint = await page.evaluate(() => {
          const deleteRe = /^(\u5220\u9664|\u5220\u9664\u8bb0\u5f55|\u79fb\u9664)$/;
          const menuContainers = [...document.querySelectorAll('.ant-dropdown,.ant-popover,.ant-menu,[role=menu],.ant-dropdown-menu,[class*="dropdown"],[class*="popover"]')]
            .filter(el => {
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            });
          const roots = menuContainers.length ? menuContainers : [document.body];
          const nodes = roots.flatMap(root => [...root.querySelectorAll('div,span,button,[role=button],li,[role=menuitem]')])
            .map(el => {
              const rect = el.getBoundingClientRect();
              const text = (el.innerText || '').replace(/\s+/g, '');
              const area = rect.width * rect.height;
              const inMenu = !!el.closest('.ant-dropdown,.ant-popover,.ant-menu,[role=menu],.ant-dropdown-menu,[class*="dropdown"],[class*="popover"]');
              return { rect, text, area, inMenu };
            })
            .filter(x => x.rect.width > 0 && x.rect.height > 0 && deleteRe.test(x.text))
            .sort((a, b) => Number(b.inMenu) - Number(a.inMenu) || a.area - b.area || a.rect.y - b.rect.y);
          const target = nodes[0];
          return target ? { x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 } : null;
        });

        if (deletePoint) {
          await clickAt(page, deletePoint, 'menu delete');
          triggered = true;
        } else if (typeof page.locator === 'function') {
          try {
            const loc = page.locator('.ant-dropdown:visible, .ant-popover:visible, [role="menu"]:visible').getByText(/^(\u5220\u9664|\u5220\u9664\u8bb0\u5f55|\u79fb\u9664)$/).first();
            if (await loc.isVisible({ timeout: 1000 }).catch(() => false)) {
              await loc.click({ timeout: 3000 });
              triggered = true;
            }
          } catch {}
        }
        if (!triggered) {
          log(`QIANWEN_DELETE_RECORD_WARNING attempt ${attempt}/2 cannot find delete menu item for ${stem}`);
          await clearFloatingUi(page);
          if (attempt < 2) { await sleep(600); continue; }
          return false;
        }
      }

      await sleep(350);
      await clickDeleteConfirmDialog(page);

      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        await sleep(350);
        const stillThere = await findRecord(page, stem, { allowFallback: false }).catch(() => null);
        if (!stillThere) {
          log(`QIANWEN_RECORD_DELETED ${stem}`);
          return true;
        }
      }
      log(`QIANWEN_DELETE_RECORD_RETRY attempt ${attempt}/2 record still visible after delete: ${stem}`);
    }
    log(`QIANWEN_DELETE_RECORD_WARNING record remained visible after 2 attempts: ${stem}`);
    return false;
  } catch (err) {
    log(`QIANWEN_DELETE_RECORD_WARNING failed to delete ${stem}: ${err?.message || err}`);
    return false;
  } finally {
    if (restoredForDelete && CONFIG.headless && !page.isClosed?.() && typeof page.context === 'function') {
      await boundedCall(() => minimizeGeminiWindow(page.context().browser(), page), { timeoutMs: 8000, label: '千问删除记录后恢复静默' }).catch(() => {});
      page.__qwQuietMinimized = true;
    }
  }
}

async function processFileWithExportRetries(page, session, item) {
  log(`START ${item.filePath}`);
  let originalPath = item.resumeAiOnly ? item.originalPath : null;
  if (originalPath) {
    log(`AI_RESUME_ONLY original=${originalPath}`);
  } else {
    let ensureFailed = false;
    let firstExportErr = null;
    try {
      const ensuredPage = await ensureRecordForFile(page, session.context, item, session);
      if (ensuredPage) page = ensuredPage;
      else if (session?.page) page = session.page;
    } catch (err) {
      log(`ENSURE_OR_EXPORT_FAILED for ${item.stem}: ${err.message}`);
      // Task mode cannot harvest until this task's cloud record is ready.
      if(CONFIG.taskMode)throw err;
      ensureFailed = true;
    }
    if (!ensureFailed) {
      try {
        if (!page || page.isClosed?.()) page = await recoverPage(session);
        log(`Export attempt for ${path.basename(item.filePath)} (download detection budget: 30s)`);
        originalPath = await exportRecord(page, session.context, item);
      } catch (err) {
        if (isClosedTargetError(err) || page?.isClosed?.()) {
          try {
            log(`EXPORT_SESSION_RECOVER for ${item.stem}: ${String(err.message || err).split('\n')[0]}`);
            page = await recoverPage(session);
            originalPath = await exportRecord(page, session.context, item);
          } catch (retryErr) {
            firstExportErr = retryErr;
            log(`EXPORT_QUICK_FAILED for ${item.stem}: ${retryErr.message}`);
          }
        } else {
          firstExportErr = err;
          log(`EXPORT_QUICK_FAILED for ${item.stem}: ${err.message}`);
        }
      }
    }
    if (!originalPath) {
      log(`DOM_PRIMARY go for ${item.stem}`);
      try {
        if (!page || page.isClosed?.()) page = await recoverPage(session);
        // The record is ready. Clear a failed native-export modal before clicking
        // its row; otherwise the overlay intercepts the verified detail fallback.
        if(firstExportErr)await page.goto(CONFIG.url,{waitUntil:'domcontentloaded',timeout:45000});
        await ensureAudioReadPage(page);
        originalPath = await exportOriginalViaDomFallback(page, session.context, item);
        log(`DOM_PRIMARY_OK ${originalPath} for ${item.stem}（原文已保存）`);
      } catch (err) {
        log(`DOM_PRIMARY_FAILED for ${item.stem}: ${err.stack || err.message}`);
        log(`FAILED ${item.filePath}`);
        throw firstExportErr || err;
      }
    }
    if (originalPath && CONFIG.deleteAfterExport) {
      await deleteExportedRecord(page, item.stem);
    }
  }
  // AI is a separate stage. Its failure must not trigger re-upload/re-export,
  // erase a successful transcript, or be silently reported as full success.
  const htmlPath = await runDeepSeekGeneration(originalPath);
  if (CONFIG.deepSeekEnabled && !htmlPath) {
    throw new Error(`AI summary failed; original transcript is preserved: ${originalPath}. Retry the AI stage only.`);
  }
  return page;
}

async function main() {
  await setCurrentProcessBelowNormal();
  fs.mkdirSync(CONFIG.targetDir, { recursive: true });

  const deepSeekMdIndex = process.argv.findIndex(arg => arg === '--deepseek-md');
  if (deepSeekMdIndex >= 0) {
    const mdPath = process.argv[deepSeekMdIndex + 1];
    if (!mdPath) throw new Error('Missing markdown path after --deepseek-md');
    const resolvedMdPath = path.resolve(mdPath);
    log(`AI markdown summary requested: ${resolvedMdPath}`);
    const htmlPath = await runDeepSeekGeneration(resolvedMdPath);
    if (!htmlPath) throw new Error('AI markdown summary failed.');
    log(`AI markdown summary finished: ${htmlPath}`);
    return;
  }

  cleanupLegacyProcesses();
  const { candidates, skipped } = scanAudioFiles();
  cleanupOrphanExportFiles();
  printPlan(candidates, skipped);
  log(`Scan complete. candidates=${candidates.length}, skipped=${skipped.length}`);

  if (!(await confirmRun(candidates))) {
    log('Cancelled or nothing to do.');
    return;
  }

  const session = await openAutomationSession();
  let page = session.page;

  try {
    const failList = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const item = candidates[i];
      try {
        log(`=== [${i + 1}/${candidates.length}] Processing ${path.basename(item.filePath).slice(0, 80)} ===`);
        page = await processFileWithExportRetries(page, session, item);
      } catch (itemErr) {
        const msg = itemErr.stack || itemErr.message;
        log(`ITEM_FAILED [${i + 1}/${candidates.length}] ${item.stem}: ${msg.split('\n')[0]}`);
        failList.push({ stem: item.stem, err: String(msg).slice(0, 500) });
        // 尽力恢复页面，保证下一个文件能启动
        try {
          if (!page || page.isClosed?.()) page = await recoverPage(session);
          await ensureAudioReadPage(page);
        } catch (recoverErr) {
          log(`RECOVER_PAGE_FAILED: ${recoverErr.message}`);
          try { page = await recoverPage(session); } catch (_) {}
        }
      }
    }
    if (failList.length) {
      process.exitCode = 1;
      log(`SUMMARY: ${candidates.length - failList.length}/${candidates.length} OK; ${failList.length} FAILED.`);
      for (const f of failList) log(`  FAIL: ${f.stem}`);
    }
  } finally {
    await session.close().catch(err => log(`Browser close warning: ${err.message}`));
  }

  log('All tasks finished.');
}

main().catch(err => {
  const fatalLine = `FATAL ${safeDiagnostic(err)}`;
  log(fatalLine);
  try {
    fs.mkdirSync(CONFIG.debugDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const errorLogPath = path.join(CONFIG.debugDir, `${ts}_ERROR.log`);
    const snapshots = fs.existsSync(CONFIG.debugDir)
      ? fs.readdirSync(CONFIG.debugDir)
          .filter(name => name.endsWith('.png') || name.endsWith('.txt'))
          .slice(-20)
          .map(name => path.join(CONFIG.debugDir, name))
          .join(os.EOL)
      : '(none)';
    const content = [
      'lumi\u52a9\u624b qianwen-audioread-auto \u9519\u8bef\u62a5\u544a',
      `\u751f\u6210\u65f6\u95f4: ${new Date().toString()}`,
      `targetDir: ${CONFIG.targetDir}`,
      `\u5b8c\u6574\u65e5\u5fd7\u6587\u4ef6: ${CONFIG.logFile}`,
      '',
      '=== \u9519\u8bef\u4fe1\u606f ===',
      fatalLine,
      '',
      `=== \u672c\u6b21\u8fd0\u884c\u65e5\u5fd7 (\u6700\u8fd1 ${runtimeLogBuffer.length} \u884c) ===`,
      runtimeLogBuffer.join(os.EOL),
      '',
      '=== debug \u5feb\u7167\u6587\u4ef6 ===',
      snapshots,
      '',
    ].join(os.EOL);
    fs.writeFileSync(errorLogPath, content, 'utf8');
    console.log(`ERROR_LOG_EXPORTED ${errorLogPath}`);
  } catch (e) {
    console.log(`ERROR_LOG_EXPORT_FAILED ${e.message}`);
  }
  process.exit(1);
});

