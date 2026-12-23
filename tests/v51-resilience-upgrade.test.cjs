'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { classifyError, canAutoRetry } = require('../lib/reliability-policy.cjs');
const { TaskQueue } = require('../lib/task-queue.cjs');
const { chooseQianwenDebugPort, allocateEphemeralPort } = require('../lib/chrome-session-policy.cjs');
const { launchNativeQianwen } = require('../lib/qianwen-native-browser.cjs');
const { extractHtml, generate } = require('../lib/gemini-web.cjs');
const { checkDiskSpace } = require('../lib/task-adapters.cjs');
const { selectUploadFile, runUploadWithRecovery } = require('../lib/qianwen-upload.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v51-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('reliability-policy allows safe transient autoRetry and blocks unsafe or uncertain errors', () => {
  assert.equal(classifyError(Error('ECONNRESET network error'), { stage: 'download' }).autoRetry, true);
  assert.equal(canAutoRetry(Error('ECONNRESET network error'), 'download'), true);
  assert.equal(canAutoRetry(Error('LUMI-BROWSER-RESET 调试端口未就绪'), 'transcribe'), true);
  assert.equal(canAutoRetry(Error('stage timeout'), 'download'), true);
  assert.equal(canAutoRetry(Error('stage timeout'), 'metadata'), true);

  // Strict safety redlines
  assert.equal(canAutoRetry(Error('stage timeout'), 'ai'), false);
  assert.equal(canAutoRetry(Error('ECONNRESET network error'), 'ai'), false);
  assert.equal(canAutoRetry(Error('AI 提交结果未确认 REQUEST-UNCERTAIN'), 'ai'), false);
  assert.equal(canAutoRetry(Error('未登录，请重新登录'), 'transcribe'), false);
  assert.equal(canAutoRetry(Object.assign(Error('disk full'), { code: 'ENOSPC' }), 'download'), false);
  assert.equal(canAutoRetry(Error('unknown arbitrary failure'), 'download'), false);
});

test('TaskQueue auto-retries transient download failure and succeeds without manual intervention', async t => {
  const root = tempDir(t);
  let attempts = 0;
  const adapters = {
    metadata: async task => ({ title: task.input, sourceInfo: { title: task.input } }),
    download: async (task, ctx) => {
      attempts++;
      if (attempts === 1) throw Error('ECONNRESET transient socket failure');
      const file = path.join(task.outputDir, 'audio.mp3');
      fs.writeFileSync(file, 'audio');
      ctx.publishOutput(file);
      return { mediaPath: file };
    },
    close: async () => {}
  };
  const queue = new TaskQueue({
    stateDir: path.join(root, 'state'),
    rootDir: root,
    adapters,
    autoRetryDelaysMs: [15, 30],
    maxAutoRetries: 2
  });
  t.after(() => queue.close());
  queue.enqueue([{ input: 'transient-video', kind: 'url', type: 'download' }], { outputDir: root });
  await queue.whenIdle();
  assert.equal(attempts, 2);
  assert.equal(queue.snapshot().tasks[0].status, 'success');
});

test('TaskQueue stops after maxAutoRetries and cancel interrupts pending auto-retry timer', async t => {
  const root = tempDir(t);
  let attempts = 0;
  const adapters = {
    metadata: async task => ({ title: task.input, sourceInfo: { title: task.input } }),
    download: async () => {
      attempts++;
      throw Error('ECONNRESET persistent outage');
    },
    close: async () => {}
  };
  const queue = new TaskQueue({
    stateDir: path.join(root, 'state'),
    rootDir: root,
    adapters,
    autoRetryDelaysMs: [10, 10],
    maxAutoRetries: 2
  });
  t.after(() => queue.close());
  queue.enqueue([{ input: 'always-down', kind: 'url', type: 'download' }], { outputDir: root });
  await queue.whenIdle();
  assert.equal(attempts, 3);
  assert.equal(queue.snapshot().tasks[0].status, 'failed');

  // Cancel during pending auto-retry delay
  let cancelAttempts = 0;
  const queue2 = new TaskQueue({
    stateDir: path.join(root, 'state2'),
    rootDir: root,
    adapters: {
      metadata: async task => ({ title: task.input, sourceInfo: { title: task.input } }),
      download: async () => {
        cancelAttempts++;
        throw Error('ECONNRESET temporary');
      },
      close: async () => {}
    },
    autoRetryDelaysMs: [5000],
    maxAutoRetries: 2
  });
  t.after(() => queue2.close());
  const id = queue2.enqueue([{ input: 'cancel-retry', kind: 'url', type: 'download' }], { outputDir: root }).taskIds[0];
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(cancelAttempts, 1);
  queue2.cancel(id);
  await queue2.whenIdle();
  assert.equal(queue2.snapshot().tasks[0].status, 'stopped');
  assert.equal(cancelAttempts, 1);
});

test('chooseQianwenDebugPort falls back to an ephemeral port when fixed ports are all occupied', async () => {
  const realEphemeral = await allocateEphemeralPort();
  assert.ok(Number.isInteger(realEphemeral) && realEphemeral > 0);
  const chosen = await chooseQianwenDebugPort({
    preferredPorts: [9222, 9442],
    isPortFree: async () => false,
    allowEphemeral: true,
    ephemeralAllocator: async () => 45123,
    fetchImpl: async () => ({ ok: false, status: 500 })
  });
  assert.equal(chosen, 45123);
});

test('launchNativeQianwen self-heals on second attempt after an initial cold-start failure', async () => {
  let launches = 0;
  const result = await launchNativeQianwen({
    executablePath: 'chrome.exe',
    profile: 'own-profile',
    port: 9442,
    timeoutMs: 300,
    resetFirst: false,
    listCommandLines: () => [],
    killProcess: async () => {},
    pause: async () => {},
    checkPort: async () => {},
    isPortFree: async () => true,
    spawn: () => {
      launches++;
      const child = new EventEmitter();
      child.exitCode = launches === 1 ? 1 : null;
      child.signalCode = null;
      child.pid = 100 + launches;
      child.kill = () => {};
      return child;
    },
    chromium: {
      connectOverCDP: async () => {
        if (launches === 1) throw Error('ECONNREFUSED');
        return { contexts: () => [{ pages: () => [], on() {} }], close: async () => {} };
      }
    }
  });
  assert.equal(launches, 2);
  await result.close();
});

test('extractHtml tolerates trailing text after closing html tag', () => {
  const sample = '好的，以下是完整文章：\n```html\n<!DOCTYPE html><html><head><title>A</title></head><body>正文内容</body></html>\n```\n希望这份报告对你有帮助！';
  assert.equal(extractHtml(sample), '<!DOCTYPE html><html><head><title>A</title></head><body>正文内容</body></html>');
});

test('Gemini generate supports more than 2 continuations and periodic stall wakeups', async () => {
  let clock = 0;
  let wakes = 0;
  const states = [
    { text: '<!DOCTYPE html><html><head></head><body>P1', generating: false, turnCount: 1, limited: true },
    { text: 'P2', generating: false, turnCount: 2, limited: true },
    { text: 'P3', generating: false, turnCount: 3, limited: true },
    { text: 'P4</body></html>', generating: false, turnCount: 4, limited: false }
  ];
  let idx = 0;
  let value = '';
  const input = {
    count: async () => 1,
    nth: () => input,
    isVisible: async () => true,
    isEnabled: async () => true,
    isEditable: async () => true,
    waitFor: async () => {},
    fill: async v => { value = v; },
    inputValue: async () => value
  };
  let submits = 0;
  const page = {
    goto: async () => {},
    waitForTimeout: async () => {},
    locator: s => s === 'ms-chat-turn' ? { count: async () => 0 } : { isVisible: async () => true, innerText: async () => 'gemini-3.8-flash' },
    getByRole: role => role === 'textbox'
      ? input
      : role === 'combobox'
        ? { isVisible: async () => true, innerText: async () => 'High', click: async () => {} }
        : { isVisible: async () => false, waitFor: async () => {}, isEnabled: async () => true, click: async opts => { if (!opts?.trial) submits++; } },
    evaluate: async () => {
      const current = states[Math.min(idx, states.length - 1)];
      if (idx < submits - 1) idx = Math.min(states.length - 1, submits - 1);
      return current;
    }
  };
  const html = await generate(page, 'prompt', {
    clock: () => clock,
    delay: async ms => { clock += ms; },
    onStall: async () => { wakes++; },
    timeoutMs: 600000
  });
  assert.equal(html, '<!DOCTYPE html><html><head></head><body>P1P2P3P4</body></html>');
  assert.equal(submits, 4);

  // Verify periodic stall wakeups (more than once)
  let stallClock = 0;
  let stallWakes = 0;
  const stalledPage = {
    ...page,
    evaluate: async () => ({ text: '', generating: true, turnCount: 0 })
  };
  await assert.rejects(
    generate(stalledPage, 'prompt', {
      clock: () => stallClock,
      delay: async ms => { stallClock += ms; },
      onStall: async () => { stallWakes++; },
      timeoutMs: 370000
    }),
    /超时|不完整/
  );
  assert.ok(stallWakes >= 2, `expected multiple periodic stall wakeups, got ${stallWakes}`);
});

test('selectUploadFile waits for delayed upload button and pre-submit UI retry keeps alias unchanged', async t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'task_ui.mp3');
  fs.writeFileSync(file, 'small audio bytes');
  let countChecks = 0;
  const page = {
    waitForTimeout: async () => {},
    getByRole: () => ({
      count: async () => (++countChecks < 3 ? 0 : 1),
      click: async () => {}
    }),
    waitForEvent: async () => ({
      setFiles: async () => {},
      element: () => ({ evaluate: async () => [{ name: 'task_ui.mp3', size: 17 }] })
    })
  };
  const selected = await selectUploadFile(page, file, { readyTimeoutMs: 2000, pollMs: 50 });
  assert.equal(selected.name, 'task_ui.mp3');
  assert.equal(countChecks, 3);

  let uiAttempts = 0;
  const stems = [];
  await runUploadWithRecovery({ stem: 'task_ui', filePath: file }, {
    dir,
    delay: async () => {},
    attempt: async item => {
      stems.push(item.stem);
      if (++uiAttempts === 1) throw Object.assign(Error('未就绪'), { code: 'QIANWEN_UI_NOT_READY' });
    }
  });
  assert.equal(uiAttempts, 2);
  assert.deepEqual(stems, ['task_ui', 'task_ui']);
});

test('checkDiskSpace throws ENOSPC when free bytes are below threshold', () => {
  assert.throws(
    () => checkDiskSpace('C:\\', 200 * 1024 * 1024, () => ({ bsize: 4096, bavail: 1000 })),
    error => error.code === 'ENOSPC' && /磁盘剩余空间不足/.test(error.message)
  );
  assert.ok(checkDiskSpace('C:\\', 200 * 1024 * 1024, () => ({ bsize: 4096, bavail: 100000 })) > 200 * 1024 * 1024);
});

test('quiet Qianwen starts minimized with windowsHide:false and confirms CDP minimization', async () => {
  let spawnArgs = null;
  let spawnOpts = null;
  let minimized = 0;
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.pid = 777;
  child.kill = () => {};
  const browser = {
    contexts: () => [{ pages: () => [], on() {} }],
    close: async () => { child.exitCode = 0; },
    newBrowserCDPSession: async () => ({
      send: async (name, params) => {
        if (name === 'Target.getTargets') return { targetInfos: [{ type: 'page', targetId: 'qw1' }] };
        if (name === 'Browser.getWindowForTarget') return { windowId: 11 };
        if (name === 'Browser.setWindowBounds' && params.bounds.windowState === 'minimized') minimized++;
        if (name === 'Browser.getWindowBounds') return { bounds: { windowState: 'minimized' } };
        return {};
      },
      detach: async () => {}
    })
  };
  const attached = await launchNativeQianwen({
    executablePath: 'chrome.exe',
    profile: 'own-profile',
    port: 19510,
    headless: true,
    resetFirst: false,
    choosePort: false,
    checkPort: async () => {},
    spawn: (_, args, opts) => { spawnArgs = args; spawnOpts = opts; return child; },
    chromium: { connectOverCDP: async () => browser }
  });
  try {
    assert.equal(spawnOpts.windowsHide, false);
    assert.ok(spawnArgs.includes('--start-minimized'));
    assert.ok(spawnArgs.includes('--disable-background-timer-throttling'));
    assert.equal(minimized, 1);
  } finally {
    await attached.close();
  }
});

test('Gemini quiet mode triggers onWakeRecover after stall wakeup resumes output', async () => {
  let clock = 0;
  let wakes = 0;
  let recovered = 0;
  let value = '';
  const input = {
    count: async () => 1,
    nth: () => input,
    isVisible: async () => true,
    isEnabled: async () => true,
    isEditable: async () => true,
    waitFor: async () => {},
    fill: async v => { value = v; },
    inputValue: async () => value
  };
  const page = {
    goto: async () => {},
    waitForTimeout: async () => {},
    locator: s => s === 'ms-chat-turn' ? { count: async () => 0 } : { isVisible: async () => true, innerText: async () => 'gemini-3.8-flash' },
    getByRole: role => role === 'textbox'
      ? input
      : role === 'combobox'
        ? { isVisible: async () => true, innerText: async () => 'High', click: async () => {} }
        : { isVisible: async () => false, waitFor: async () => {}, isEnabled: async () => true, click: async () => {} },
    evaluate: async () => clock < 130000
      ? { text: '', generating: true, turnCount: 0 }
      : { text: '<!DOCTYPE html><html><head></head><body>OK</body></html>', generating: false, turnCount: 1 }
  };
  const html = await generate(page, 'prompt', {
    clock: () => clock,
    delay: async ms => { clock += ms; },
    onStall: async () => { wakes++; },
    onWakeRecover: async () => { recovered++; },
    timeoutMs: 200000
  });
  assert.match(html, /<body>OK<\/body>/);
  assert.equal(wakes, 1);
  assert.equal(recovered, 1);
});
