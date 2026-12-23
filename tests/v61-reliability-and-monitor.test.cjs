'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const { WebMonitor, RECENT_AUTO_DOWNLOAD_WINDOW_MS } = require('../lib/web-monitor.cjs');
const { launchNativeQianwen } = require('../lib/qianwen-native-browser.cjs');
const { createBrowserPool } = require('../lib/browser-pool.cjs');
const { classifyError, canAutoRetry } = require('../lib/reliability-policy.cjs');

const BILI_PREFIX = 'https://www.bilibili' + '.com/video/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v61-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('WebMonitor window is 72h, keeps items missing publishedAtMs unseen, and catches them once timestamp heals', async t => {
  assert.equal(RECENT_AUTO_DOWNLOAD_WINDOW_MS, 72 * 60 * 60 * 1000);
  const dir = tempDir(t);
  const now = Date.parse('2026-12-14T02:00:00.000Z');
  const enqueued = [];
  let poll = 0;

  const monitor = new WebMonitor({
    queue: {
      tasks: [],
      enqueue(inputs, config) {
        enqueued.push({ inputs, config });
        return { taskIds: inputs.map((_, i) => `v61_${poll}_${i}`) };
      }
    },
    stateDir: dir,
    clock: () => now,
    fetchFeed: async () => {
      poll += 1;
      if (poll === 1) {
        return {
          author: '测试UP',
          items: [
            { id: 'BV1OldBase00', url: `${BILI_PREFIX}BV1OldBase00/`, title: '老基线视频', duration: 300, publishedAtMs: now - 10 * 24 * 3600 * 1000, publishedAt: '2026-12-04T02:00:00.000Z' }
          ]
        };
      }
      if (poll === 2) {
        // Simulated Bilibili rate-limit: new video arrives WITHOUT publishedAtMs, plus a 48h-old video WITH publishedAtMs
        return {
          author: '测试UP',
          items: [
            { id: 'BV1NoTime111', url: `${BILI_PREFIX}BV1NoTime111/`, title: 'BV1NoTime111', duration: 0, publishedAtMs: null, publishedAt: '' },
            { id: 'BV1TwoDay222', url: `${BILI_PREFIX}BV1TwoDay222/`, title: '两天前发布的视频', duration: 500, publishedAtMs: now - 48 * 3600 * 1000, publishedAt: '2026-12-12T02:00:00.000Z' },
            { id: 'BV1OldBase00', url: `${BILI_PREFIX}BV1OldBase00/`, title: '老基线视频', duration: 300, publishedAtMs: now - 10 * 24 * 3600 * 1000, publishedAt: '2026-12-04T02:00:00.000Z' }
          ]
        };
      }
      // Poll 3: BV1NoTime111 finally gets its publish timestamp -> must be caught, NOT lost!
      return {
        author: '测试UP',
        items: [
          { id: 'BV1NoTime111', url: `${BILI_PREFIX}BV1NoTime111/`, title: '补全时间戳后的新视频', duration: 600, publishedAtMs: now - 2 * 3600 * 1000, publishedAt: '2026-12-14T00:00:00.000Z' },
          { id: 'BV1TwoDay222', url: `${BILI_PREFIX}BV1TwoDay222/`, title: '两天前发布的视频', duration: 500, publishedAtMs: now - 48 * 3600 * 1000, publishedAt: '2026-12-12T02:00:00.000Z' }
        ]
      };
    },
    getConfig: () => ({
      webMonitorEnabled: true,
      webMonitorIntervalMinutes: 20,
      webMonitorTaskType: 'download-transcribe-ai',
      webMonitorUrls: ['https://space.bilibili.com/123456']
    })
  });
  t.after(() => monitor.stop());

  await monitor.checkNow({ trigger: 'startup' });
  assert.equal(enqueued.length, 0);

  await monitor.checkNow({ trigger: 'schedule' });
  assert.equal(enqueued.length, 1);
  assert.deepEqual(enqueued[0].inputs.map(x => x.input), [`${BILI_PREFIX}BV1TwoDay222/`]);

  await monitor.checkNow({ trigger: 'schedule' });
  assert.equal(enqueued.length, 2);
  assert.deepEqual(enqueued[1].inputs.map(x => x.input), [`${BILI_PREFIX}BV1NoTime111/`]);
});

test('WebMonitor retries transient fetchFeed failure before giving up on a creator', async t => {
  const dir = tempDir(t);
  let attempts = 0;
  const monitor = new WebMonitor({
    queue: { tasks: [], enqueue: () => ({ taskIds: [] }) },
    stateDir: dir,
    fetchFeed: async () => {
      attempts += 1;
      if (attempts < 2) throw new Error('temporary 412 rate limit');
      return { author: '重试成功UP', items: [] };
    },
    getConfig: () => ({ webMonitorUrls: ['https://space.bilibili.com/777'] })
  });
  t.after(() => monitor.stop());

  const status = await monitor.checkNow({ trigger: 'manual' });
  assert.equal(attempts, 2);
  assert.equal(status.lastError, '');
  assert.equal(status.targets[0].author, '重试成功UP');
});

test('chooseDocumentFormat degrades to .docx instead of throwing when dropdown stays .docx, and waitForExportableRecord retries Chinese timeout', async t => {
  const dir = tempDir(t);
  const root = path.resolve(__dirname, '..');
  const file = path.join(root, 'qianwen-audioread-auto.js');
  const box = vm.createContext({
    require: createRequire(file),
    __dirname: root,
    process: { env: { QW_TARGET_DIR: dir, QW_V2_TASK_MODE: '1' }, argv: ['node', file], platform: process.platform },
    console: { log() {} },
    Buffer, URL, AbortController, setTimeout, clearTimeout
  });
  vm.runInContext(fs.readFileSync(file, 'utf8').split('\nmain().catch')[0], box);

  let evalCall = 0;
  box.page = {
    waitForTimeout: async () => {},
    keyboard: { press: async () => {} },
    evaluate: async () => {
      evalCall += 1;
      if (evalCall === 1) return { x: 742, y: 292, text: '.docx', total: 1 };
      if (evalCall === 2) return { x: 624, y: 216 };
      return [{ text: '.docx', y: 374.4, visible: true }];
    }
  };
  vm.runInContext('clickAt=async()=>{};saveDebugSnapshot=async()=>{};', box);
  const fmtRes = await vm.runInContext("chooseDocumentFormat(page, '.md', { sectionLabel: '原文' })", box);
  assert.equal(fmtRes.format, '.docx');
  assert.equal(fmtRes.degraded, true);

  // Verify waitForExportableRecord retries Chinese timeout error instead of immediately failing
  let findCalls = 0;
  box.pollPage = { isClosed: () => false };
  box.onFind = async () => {
    findCalls += 1;
    if (findCalls <= 2) throw new Error('查找千问转写记录超时');
    return { text: 'task_xyz\n00:45:00' };
  };
  vm.runInContext(`
    sleep = async () => {};
    findRecord = onFind;
    findExportableRecord = async () => ({ record: { text: 'task_xyz done' }, point: { x: 10, y: 20 } });
  `, box);
  const found = await vm.runInContext("waitForExportableRecord(pollPage, 'task_xyz', 60000)", box);
  assert.equal(findCalls, 3);
  assert.ok(found.point);
});

test('launchNativeQianwen retries internal AbortError when user signal is not aborted', async () => {
  let launches = 0;
  const result = await launchNativeQianwen({
    profile: 'C:\\fake-profile',
    executablePath: 'chrome.exe',
    resetFirst: false,
    choosePort: false,
    port: 9442,
    pause: async () => {},
    log: () => {},
    chromium: {
      connectOverCDP: async () => {
        launches += 1;
        if (launches === 1) {
          const err = new Error('This operation was aborted');
          err.name = 'AbortError';
          throw err;
        }
        return { contexts: () => [{ pages: () => [], on: () => {} }], close: async () => {} };
      }
    },
    checkPort: async () => {},
    spawn: () => ({ pid: 1234, exitCode: null, signalCode: null, on: () => {} })
  });
  assert.ok(result.context);
  assert.equal(launches, 2);
});

test('browser-pool ignores close timeout on transcribe release and reliability-policy enables autoRetry for transient transcribe errors', async () => {
  const pool = createBrowserPool({
    launchQianwenContext: async () => ({
      pages: () => [],
      on: () => {},
      close: async () => { throw new Error('Timeout: browser-pool close超过 15 秒'); }
    })
  });
  const lease = await pool.acquire('transcribe', { log: () => {} });
  // Must not throw when close times out
  await lease.release();

  assert.equal(classifyError('千问浏览器启动失败。This operation was aborted 登录状态已保留。', { stage: 'transcribe' }).autoRetry, true);
  assert.equal(canAutoRetry(new Error('查找千问转写记录超时'), 'transcribe'), true);
  assert.equal(canAutoRetry(new Error('Timeout: browser-pool close超过 15 秒'), 'transcribe'), true);
});
