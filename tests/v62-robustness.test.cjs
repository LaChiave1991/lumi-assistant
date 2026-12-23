'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const { WebMonitor } = require('../lib/web-monitor.cjs');
const { FeishuBridge } = require('../lib/feishu-bridge.cjs');
const { writeJson, readJson } = require('../lib/json-state-store.cjs');
const { canAutoRetry } = require('../lib/reliability-policy.cjs');
const { generate } = require('../lib/gemini-web.cjs');

const SPACE_PREFIX = 'https://space.bilibili' + '.com/';
const VIDEO_PREFIX = 'https://www.bilibili' + '.com/video/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v62-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('WebMonitor checks creators concurrently with per-creator timeout isolation', async t => {
  const dir = tempDir(t);
  let inFlight = 0;
  let maxInFlight = 0;
  const completed = [];

  const monitor = new WebMonitor({
    queue: { tasks: [], enqueue: () => ({ taskIds: [] }) },
    stateDir: dir,
    checkConcurrency: 3,
    fetchTimeoutMs: 500,
    fetchFeed: async url => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (url.endsWith('/slow')) {
          await new Promise(resolve => setTimeout(resolve, 1200));
          return { author: '慢博主', items: [] };
        }
        await new Promise(resolve => setTimeout(resolve, 40));
        completed.push(url);
        return { author: '正常博主_' + url.slice(-1), items: [] };
      } finally {
        inFlight -= 1;
      }
    },
    getConfig: () => ({
      webMonitorUrls: [
        SPACE_PREFIX + '1',
        SPACE_PREFIX + 'slow',
        SPACE_PREFIX + '2',
        SPACE_PREFIX + '3'
      ]
    })
  });
  t.after(() => monitor.stop());

  const status = await monitor.checkNow({ trigger: 'manual' });
  assert.ok(maxInFlight >= 2, `expected concurrent checks >= 2, got ${maxInFlight}`);
  assert.equal(completed.length, 3);
  assert.match(status.lastError, /单博主抓取超时/);
});

test('computeDomMinChars scales threshold by media file size and defers PARTIAL log until after proof', async t => {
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

  const tinyMp3 = path.join(dir, 'tiny.mp3');
  fs.writeFileSync(tinyMp3, Buffer.alloc(1024 * 500)); // 0.5 MB
  const medMp3 = path.join(dir, 'med.mp3');
  fs.writeFileSync(medMp3, Buffer.alloc(1024 * 1024 * 5)); // 5 MB

  box.tinyMp3 = tinyMp3;
  box.medMp3 = medMp3;
  assert.equal(vm.runInContext('computeDomMinChars(tinyMp3)', box), 400);
  assert.equal(vm.runInContext('computeDomMinChars(medMp3)', box), 1200);
  assert.equal(vm.runInContext('computeDomMinChars("")', box), 5000);

  // Verify exportOriginalViaDomFallback writes transcript proof BEFORE logging DOM_FALLBACK_OK [PARTIAL]
  const { proofPath } = require('../lib/transcript-provenance.cjs');
  const events = [];
  const partialPath = path.join(dir, 'short_task_原文.md');
  fs.writeFileSync(partialPath, '短内容\n', 'utf8');
  box.events = events;
  box.partialPath = partialPath;
  box.expectedProof = proofPath(partialPath);
  box.item = { stem: 'short_task', sourceStem: 'short_task', filePath: tinyMp3 };
  box.page = { waitForTimeout: async () => {}, goBack: async () => {} };
  box.context = {};
  vm.runInContext(`
    ensureAudioReadPage = async () => {};
    clickRecordEnterDetail = async () => {};
    assertRecordDetailIdentity = async () => ({ title: 'short_task', url: 'https://example.test/x' });
    extractTranscriptDomToMarkdown = async (_p, _s, opts) => {
      events.push('extract:' + Boolean(opts && opts.deferLog));
      return { outputPath: partialPath, isTooShort: true, writtenBytes: 10 };
    };
    const origLog = log;
    log = msg => {
      if (String(msg).includes('DOM_FALLBACK_OK')) {
        events.push('proof_exists_before_log:' + fs.existsSync(expectedProof));
        events.push('log_ok:' + String(msg).includes('[PARTIAL]'));
      }
      origLog(msg);
    };
  `, box);
  await vm.runInContext('exportOriginalViaDomFallback(page, context, item)', box);
  assert.deepEqual(events, ['extract:true', 'proof_exists_before_log:true', 'log_ok:true']);
});

test('Gemini pre-submit page closure is auto-retryable while post-submit closure never auto-retries', async () => {
  let errBefore = null;
  try {
    await generate(
      {
        goto: async () => { throw new Error('page.goto: Target page, context or browser has been closed'); },
        waitForTimeout: async () => {},
        isClosed: () => true
      },
      'test prompt',
      { log: () => {}, delay: async () => {} }
    );
  } catch (err) {
    errBefore = err;
  }
  assert.ok(errBefore, 'expected pre-submit error');
  assert.match(errBefore.message, /LUMI-GEMINI-BEFORE-SUBMIT/);
  assert.equal(canAutoRetry(errBefore, 'ai'), true);

  // Post-submit closure must NOT auto-retry
  const postSubmitErr = new Error('Gemini 当前对话已关闭，提交状态无法确认；未自动重复生成。');
  assert.equal(canAutoRetry(postSubmitErr, 'ai'), false);
});

test('FeishuBridge queues monitor trackAutoTasks before startup and flushes once connected', async t => {
  const dir = tempDir(t);
  const sentTexts = [];
  const fakeQueue = {
    on() {},
    off() {},
    snapshot: () => ({ tasks: [{ id: 'task_early_1', title: '早到的新视频', status: 'queued', outputs: [] }] })
  };
  const fakeCli = {
    async check() {
      return { ready: true, botOpenId: 'ou_bot', ownerOpenId: 'ou_owner', appName: 'LumiBot', appId: 'cli_app_1' };
    },
    listen() {
      return { ready: Promise.resolve(), close: async () => {} };
    },
    async sendText(payload) {
      sentTexts.push(payload);
      return { ok: true };
    },
    async sendFile() {
      return { ok: true };
    }
  };

  const bridge = new FeishuBridge({ queue: fakeQueue, cli: fakeCli, stateDir: dir });
  t.after(() => bridge.stop());

  // Monitor discovers a new video BEFORE bridge.start() finishes
  const queued = await bridge.trackAutoTasks({
    targetUrl: SPACE_PREFIX + '123',
    author: '早鸟博主',
    items: [{ title: '早到的新视频', url: VIDEO_PREFIX + 'BV1Early11111/' }],
    taskIds: ['task_early_1']
  });
  assert.equal(queued.queued, true);
  assert.equal(sentTexts.length, 0);

  // Once Feishu starts, pending monitor notifications are flushed automatically
  await bridge.start();
  assert.ok(sentTexts.some(m => m.text.includes('早鸟博主') && m.text.includes('早到的新视频')));
});

test('json-state-store atomic write recovers cleanly from transient EBUSY rename locks', t => {
  const dir = tempDir(t);
  const target = path.join(dir, 'state.json');
  const origRename = fs.renameSync;
  let ebusyCount = 0;
  fs.renameSync = (from, to) => {
    if (to === target && ebusyCount < 2) {
      ebusyCount += 1;
      const err = new Error('EBUSY: resource busy or locked');
      err.code = 'EBUSY';
      throw err;
    }
    return origRename.call(fs, from, to);
  };
  t.after(() => { fs.renameSync = origRename; });

  const res = writeJson(target, { ok: true, count: 42 });
  assert.equal(res.notice, '');
  assert.equal(ebusyCount, 2);
  assert.deepEqual(readJson(target).state, { ok: true, count: 42 });
});
