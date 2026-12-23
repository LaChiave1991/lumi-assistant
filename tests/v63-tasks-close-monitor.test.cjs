'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { closePageReliably } = require('../lib/gemini-recovery.cjs');

test('closePageReliably closes page with runBeforeUnload and verifies isClosed()', async () => {
  let closed = false;
  let receivedOpts = null;
  const page = {
    isClosed: () => closed,
    close: async opts => {
      receivedOpts = opts;
      closed = true;
    }
  };
  const ok = await closePageReliably(page, { timeoutMs: 2000, label: 'HTML页签' });
  assert.equal(ok, true);
  assert.deepEqual(receivedOpts, { runBeforeUnload: true });
});

test('closePageReliably falls back to CDP Target.closeTarget when page.close fails to close tab', async () => {
  let closed = false;
  const sent = [];
  const pageSession = {
    send: async method => {
      sent.push(method);
      if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'tab-html-99' } };
      return {};
    },
    detach: async () => {}
  };
  const browserSession = {
    send: async (method, params) => {
      sent.push(`${method}:${params.targetId}`);
      if (method === 'Target.closeTarget') closed = true;
      return {};
    },
    detach: async () => {}
  };
  const page = {
    isClosed: () => closed,
    close: async () => { throw new Error('beforeunload blocked'); },
    context: () => ({
      newCDPSession: async () => pageSession,
      browser: () => ({ newBrowserCDPSession: async () => browserSession })
    })
  };
  const logs = [];
  const ok = await closePageReliably(page, { timeoutMs: 2000, label: 'Gemini 对话关闭', log: m => logs.push(m) });
  assert.equal(ok, true);
  assert.ok(sent.includes('Target.getTargetInfo'));
  assert.ok(sent.includes('Target.closeTarget:tab-html-99'));
  assert.ok(logs.some(m => m.includes('CDP 强关')));
});

test('V6.3 host, UI and HTML generators wire direct file open, open folder, export records, reliable tab close, and monitor jump', () => {
  const root = path.resolve(__dirname, '..');
  const host = fs.readFileSync(path.join(root, 'host/Program.cs'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8');
  const gemini = fs.readFileSync(path.join(root, 'gemini-article.cjs'), 'utf8');
  const qianwen = fs.readFileSync(path.join(root, 'qianwen-audioread-auto.js'), 'utf8');
  const pool = fs.readFileSync(path.join(root, 'lib/browser-pool.cjs'), 'utf8');

  // 1. Host direct open, open:folder, files:export
  assert.match(host, /new ProcessStartInfo\(path\) \{ UseShellExecute = true \}/);
  assert.match(host, /case "open:folder":/);
  assert.match(host, /case "files:export":/);
  assert.match(host, /openFolder:\s*path => invoke\('open:folder'/);
  assert.match(host, /exportFiles:\s*payload => invoke\('files:export'/);

  // 2. Task center UI: select all, save records, open folder button
  assert.match(html, /id="selectAllTasks"/);
  assert.match(html, /id="exportSelectedTasks"/);
  assert.match(renderer, /output-open-folder/);
  assert.match(renderer, /task-select-check/);
  assert.match(renderer, /exportSelectedTasks/);

  // 3. HTML close tab reliably
  assert.match(gemini, /closePageReliably/);
  assert.match(qianwen, /closePageReliably/);
  assert.match(pool, /closePageReliably/);

  // 4. Monitor done badge & jump to task
  assert.match(renderer, /monitor-video-done-badge/);
  assert.match(renderer, /monitor-video-jump/);
  assert.match(renderer, /function jumpToTask\(/);
  assert.match(renderer, /task-jump-highlight/);
});
