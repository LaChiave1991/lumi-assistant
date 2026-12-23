'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const enginePath = path.join(root, 'qianwen-audioread-auto.js');
const { classifyError, canAutoRetry } = require('../lib/reliability-policy.cjs');

function loadEngine(t, { clockStart = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v75-qwrec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = clockStart;
  class FakeDate extends Date {
    static now() { return clock; }
  }
  const box = vm.createContext({
    require: createRequire(enginePath),
    __dirname: root,
    process: {
      env: { QW_TARGET_DIR: dir, QW_V2_TASK_MODE: '1', QW_DEEPSEEK_ENABLED: '0', QW_HEADLESS: '1' },
      argv: ['node', enginePath, '--yes'],
      platform: process.platform,
    },
    console: { log() {} },
    Buffer,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    Date: FakeDate,
  });
  vm.runInContext(fs.readFileSync(enginePath, 'utf8').split('\nmain().catch')[0], box);
  box.__tick = ms => { clock += ms; };
  return { dir, box, tick: ms => { clock += ms; } };
}

test('V7.5 findRecord deduplicates in-flight page.evaluate during large-file upload stalls', async t => {
  const { box } = loadEngine(t);
  let evalCount = 0;
  let resolveEval;
  const page = {
    isClosed: () => false,
    evaluate: () => {
      evalCount += 1;
      return new Promise(resolve => { resolveEval = resolve; });
    },
  };
  box.page = page;
  // Shorten timeout only in test helper so test runs instantly
  vm.runInContext('withTimeout = (p, _ms, msg) => new Promise((res, rej) => { const timer = setTimeout(() => rej(new Error(msg)), 20); p.then(v => { clearTimeout(timer); res(v); }, e => { clearTimeout(timer); rej(e); }); });', box);

  await assert.rejects(vm.runInContext("findRecord(page, 'xyz_large_001', { allowFallback: false })", box), /查找千问转写记录超时/);
  assert.equal(evalCount, 1);

  // Second call while first evaluate is still hung must reuse in-flight promise (no pileup!)
  const second = vm.runInContext("findRecord(page, 'xyz_large_001', { allowFallback: false })", box);
  assert.equal(evalCount, 1, 'must not pile a second page.evaluate onto a stalled renderer');
  resolveEval({ text: 'xyz_large_001\n解析中', title: 'xyz_large_001', match: 'token', score: 100, rect: { x: 0, y: 0, w: 500, h: 80 } });
  const rec = await second;
  assert.equal(rec.title, 'xyz_large_001');

  // After settling, a fresh call invokes page.evaluate again
  const next = vm.runInContext("findRecord(page, 'xyz_large_001', { allowFallback: false })", box);
  assert.equal(evalCount, 2);
  resolveEval(null);
  assert.equal(await next, null);
});

test('V7.5 waitForExportableRecord recovers in-loop from Target page, context or browser has been closed and resumes cloud record', async t => {
  const { box, tick } = loadEngine(t);
  let closedPagePolls = 0;
  let recoveredPagePolls = 0;
  let recoverCalls = 0;
  let notifiedPage = null;

  const deadPage = { id: 'dead', isClosed: () => closedPagePolls >= 1 };
  const freshPage = { id: 'fresh', isClosed: () => false, reload: async () => {} };
  const session = { page: deadPage, context: {} };

  box.deadPage = deadPage;
  box.session = session;
  box.onRecovered = p => { notifiedPage = p; };
  box.mockRecover = async s => {
    recoverCalls += 1;
    s.page = freshPage;
    return freshPage;
  };
  box.mockFind = async (p) => {
    if (p === deadPage) {
      closedPagePolls += 1;
      throw new Error('page.evaluate: Target page, context or browser has been closed');
    }
    recoveredPagePolls += 1;
    if (recoveredPagePolls === 1) return { text: 'xyz_6b0e\n解析中' };
    return { text: 'xyz_6b0e\n关键词\n02:15:00' };
  };
  box.mockExportable = async (p) => (p === freshPage && recoveredPagePolls >= 2 ? { record: { text: 'xyz_6b0e done' }, point: { x: 900, y: 400 } } : null);
  box.mockSleep = async ms => { tick(ms); };

  vm.runInContext(`
    CONFIG.headless = false;
    sleep = mockSleep;
    saveDebugSnapshot = async () => {};
    recoverPage = mockRecover;
    findRecord = mockFind;
    findExportableRecord = mockExportable;
  `, box);

  const result = await vm.runInContext("waitForExportableRecord(deadPage, 'xyz_6b0e', 600000, { session, onPageRecovered: onRecovered, uploadedInThisAttempt: true })", box);
  assert.equal(recoverCalls, 1);
  assert.equal(notifiedPage, freshPage);
  assert.equal(session.page, freshPage);
  assert.ok(result && result.point);
});

test('V7.5 waitForExportableRecord converts post-crash missing record into QIANWEN_UPLOAD_FAILED only for current-attempt uploads', async t => {
  const { box, tick } = loadEngine(t);
  let reloaded = 0;
  const deadPage = { id: 'dead', isClosed: () => true };
  const freshPage = { id: 'fresh', isClosed: () => false, reload: async () => { reloaded += 1; } };
  const session = { page: deadPage, context: {} };

  box.deadPage = deadPage;
  box.freshPage = freshPage;
  box.session = session;
  box.mockRecover = async s => { s.page = freshPage; return freshPage; };
  box.mockFind = async p => {
    if (p === deadPage) throw new Error('page.evaluate: Target page, context or browser has been closed');
    return null;
  };
  box.mockSleep = async ms => { tick(ms); };

  vm.runInContext(`
    sleep = mockSleep;
    saveDebugSnapshot = async () => {};
    recoverPage = mockRecover;
    findRecord = mockFind;
    findExportableRecord = async () => null;
  `, box);

  await assert.rejects(
    vm.runInContext("waitForExportableRecord(deadPage, 'xyz_lost', 600000, { session, uploadedInThisAttempt: true })", box),
    err => err.code === 'QIANWEN_UPLOAD_FAILED'
  );
  assert.equal(reloaded, 1);

  // When uploadedInThisAttempt is false (observing an ambiguous prior run), must NOT throw QIANWEN_UPLOAD_FAILED
  reloaded = 0;
  await assert.rejects(
    vm.runInContext("waitForExportableRecord(deadPage, 'xyz_prior', 80000, { session, uploadedInThisAttempt: false })", box),
    err => err.code === 'TRANSCRIPTION_TIMEOUT'
  );
});

test('V7.5 waitForExportableRecord tolerates >4 transient poll timeouts during large uploads', async t => {
  const { box, tick } = loadEngine(t);
  let calls = 0;
  box.pollPage = { isClosed: () => false };
  box.mockFind = async () => {
    calls += 1;
    if (calls <= 6) throw new Error('查找千问转写记录超时');
    return { text: 'xyz_big\n02:30:00' };
  };
  box.mockSleep = async ms => { tick(ms); };
  vm.runInContext(`
    sleep = mockSleep;
    saveDebugSnapshot = async () => {};
    findRecord = mockFind;
    findExportableRecord = async () => ({ record: { text: 'xyz_big ready' }, point: { x: 10, y: 20 } });
  `, box);
  const res = await vm.runInContext("waitForExportableRecord(pollPage, 'xyz_big', 600000)", box);
  assert.equal(calls, 7);
  assert.ok(res.point);
});

test('V7.5 reliability-policy enables autoRetry for closed browser page on transcribe only (never on ai)', () => {
  const closedErr = new Error('进程退出 1: [2026-12-14T11:42:25.992Z] ITEM_FAILED [1/1] xyz_6b0e: page.evaluate: Target page, context or browser has been closed');
  const transcribeInfo = classifyError(closedErr, { stage: 'transcribe' });
  assert.equal(transcribeInfo.code, 'LUMI-BROWSER-RESET');
  assert.equal(transcribeInfo.autoRetry, true);
  assert.equal(canAutoRetry(closedErr, 'transcribe'), true);
  assert.equal(canAutoRetry(closedErr, 'ai'), false);
});
