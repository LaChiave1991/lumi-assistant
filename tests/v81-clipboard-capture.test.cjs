'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const {
  classifyClipboardText,
  createClipboardDedupTracker,
  buildClipboardActionRequest,
} = require('../lib/clipboard-capture-policy.cjs');

test('V8.1 classifyClipboardText recognizes Bilibili, Xiaoyuzhou, YouTube, fs.blog, Netease, and creator homes', () => {
  const biliShare = classifyClipboardText('【深度拆解复利】https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.999&vd_source=abc 复制打开B站');
  assert.equal(biliShare.platform, 'bilibili');
  assert.equal(biliShare.kind, 'media');
  assert.equal(biliShare.titleHint, '深度拆解复利');
  assert.deepEqual(biliShare.actions, ['article', 'learning', 'memo', 'music']);
  assert.ok(!biliShare.dedupKey.includes('spm_id_from'));

  const bareBv = classifyClipboardText('BV1AbCdEf123');
  assert.equal(bareBv.platform, 'bilibili');
  assert.equal(bareBv.url, 'https://www.bilibili.com/video/BV1AbCdEf123');

  const b23 = classifyClipboardText('https://b23.tv/abc1234');
  assert.equal(b23.platform, 'bilibili');
  assert.equal(b23.kind, 'media');

  const biliCreator = classifyClipboardText('https://space.bilibili.com/946974/video');
  assert.equal(biliCreator.kind, 'creator');
  assert.equal(biliCreator.url, 'https://space.bilibili.com/946974');
  assert.deepEqual(biliCreator.actions, ['monitor']);

  const xyzEp = classifyClipboardText('https://www.xiaoyuzhoufm.com/episode/6b0e25198006ecbdc5ffe607?s=share');
  assert.equal(xyzEp.platform, 'xiaoyuzhou');
  assert.equal(xyzEp.kind, 'media');
  assert.equal(xyzEp.url, 'https://www.xiaoyuzhoufm.com/episode/6b0e25198006ecbdc5ffe607');
  assert.deepEqual(xyzEp.actions, ['article', 'learning', 'memo']);

  const xyzPod = classifyClipboardText('https://www.xiaoyuzhoufm.com/podcast/626b46ea9cbbf0451cf5a962');
  assert.equal(xyzPod.kind, 'creator');
  assert.deepEqual(xyzPod.actions, ['monitor']);

  const yt = classifyClipboardText('https://youtu.be/PoDop1H64-s?si=xyz123');
  assert.equal(yt.platform, 'youtube');
  assert.equal(yt.kind, 'media');
  assert.ok(!yt.dedupKey.includes('si='));

  const fsb = classifyClipboardText('https://fs.blog/knowledge-project-podcast/ryan-serhant/');
  assert.equal(fsb.platform, 'fsblog');
  assert.equal(fsb.kind, 'media');

  const netease = classifyClipboardText('https://music.163.com/#/song?id=1901371647');
  assert.equal(netease.platform, 'netease');
  assert.equal(netease.kind, 'music');
  assert.deepEqual(netease.actions, ['music']);

  // Non-supported & oversized clipboard texts are ignored cleanly
  assert.equal(classifyClipboardText('普通聊天文字不含链接'), null);
  assert.equal(classifyClipboardText('https://example.com/random-page'), null);
  assert.equal(classifyClipboardText('https://www.bilibili.com/video/BV1xx411c7mD ' + 'a'.repeat(5000)), null);
});

test('V8.1 dedup tracker prevents repeated toasts within cooldown and expires cleanly', () => {
  let nowMs = 1000;
  const tracker = createClipboardDedupTracker({ cooldownMs: 300000, now: () => nowMs });
  assert.equal(tracker.shouldShow('https://www.xiaoyuzhoufm.com/episode/abc123456789012345'), true);
  assert.equal(tracker.shouldShow('https://www.xiaoyuzhoufm.com/episode/abc123456789012345'), false);
  nowMs += 299999;
  assert.equal(tracker.shouldShow('https://www.xiaoyuzhoufm.com/episode/abc123456789012345'), false);
  nowMs += 2;
  assert.equal(tracker.shouldShow('https://www.xiaoyuzhoufm.com/episode/abc123456789012345'), true);
});

test('V8.1 buildClipboardActionRequest maps actions to quiet background RPC payloads with prompt templates', () => {
  const cap = classifyClipboardText('https://www.xiaoyuzhoufm.com/episode/6b0e25198006ecbdc5ffe607');
  const learnReq = buildClipboardActionRequest(cap, 'learning', { aiProvider: 'gemini' });
  assert.equal(learnReq.channel, 'task:download-transcribe-ai');
  assert.equal(learnReq.payload.promptTemplateId, 'vibe-learning');
  assert.equal(learnReq.payload.config.headless, true);
  assert.equal(learnReq.payload.config.deepSeekHeadless, true);

  const musicReq = buildClipboardActionRequest(classifyClipboardText('https://music.163.com/#/song?id=1901371647'), 'music');
  assert.equal(musicReq.channel, 'music:add');

  const monitorReq = buildClipboardActionRequest(classifyClipboardText('https://space.bilibili.com/946974'), 'monitor');
  assert.equal(monitorReq.channel, 'clipboard:add-monitor');
});

test('V8.1 host and UI wire native WM_CLIPBOARDUPDATE listener, zero-focus toast, tray toggle, and settings preview', () => {
  const toastCs = fs.readFileSync(path.join(root, 'host', 'ClipboardToastForm.cs'), 'utf8');
  const programCs = fs.readFileSync(path.join(root, 'host', 'Program.cs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(root, 'ui', 'index.html'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(root, 'ui', 'renderer.js'), 'utf8');
  const v80Js = fs.readFileSync(path.join(root, 'ui', 'v80-features.js'), 'utf8');

  assert.match(toastCs, /ShowWithoutActivation\s*=>\s*true/);
  assert.match(toastCs, /WS_EX_NOACTIVATE/);
  assert.match(toastCs, /WS_EX_TOOLWINDOW/);
  assert.match(toastCs, /SW_SHOWNOACTIVATE/);
  assert.match(toastCs, /RegisterHotKey/);
  assert.match(toastCs, /UnregisterHotKey/);

  assert.match(programCs, /AddClipboardFormatListener/);
  assert.match(programCs, /RemoveClipboardFormatListener/);
  assert.match(programCs, /WM_CLIPBOARDUPDATE/);
  assert.match(programCs, /GetForegroundWindow/);
  assert.match(programCs, /clipboard:test-toast/);
  assert.match(programCs, /clipboardCaptureEnabled/);
  assert.match(programCs, /全局剪贴板智能捕获/);

  assert.match(indexHtml, /id="clipboardCaptureEnabled"/);
  assert.match(indexHtml, /id="clipboardToastSeconds"/);
  assert.match(indexHtml, /id="testClipboardToastBtn"/);
  assert.match(rendererJs, /clipboardCaptureEnabled/);
  assert.match(v80Js, /testClipboardToastBtn/);
});

test('V8.1 fixes archive checkbox layout CSS and hides quiet background browsers from Windows taskbar', async () => {
  const css = fs.readFileSync(path.join(root, 'ui', 'v80.css'), 'utf8');
  assert.match(css, /#archive input\[type="checkbox"\][\s\S]*width:\s*16px/);
  assert.match(css, /\.archive-toolbar \.check[\s\S]*display:\s*inline-flex/);
  assert.match(css, /\.archive-card-title[\s\S]*flex:\s*1/);

  const { buildHideTaskbarScript, hideBrowserWindowFromTaskbar } = require('../lib/gemini-native-browser.cjs');
  const script = buildHideTaskbarScript({ pid: 4321, port: 9442, keepHidden: true });
  assert.match(script, /WS_EX_TOOLWINDOW\s*=\s*0x00000080L/);
  assert.match(script, /~WS_EX_APPWINDOW/);
  assert.match(script, /WS_EX_NOACTIVATE/);
  assert.match(script, /IsWindowVisible/);
  assert.match(script, /!vis/);
  assert.match(script, /--remote-debugging-port=9442/);
  assert.match(script, /\$true/);

  const spawned = [];
  const ok = await hideBrowserWindowFromTaskbar({
    pid: 4321,
    port: 9442,
    keepHidden: false,
    spawn: (cmd, args) => {
      spawned.push({ cmd, args });
      return {
        once: (ev, cb) => { if (ev === 'exit') setImmediate(() => cb(0)); },
      };
    },
  });
  if (process.platform === 'win32') {
    assert.equal(ok, true);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].cmd, 'powershell.exe');
  }

  const geminiArticle = fs.readFileSync(path.join(root, 'gemini-article.cjs'), 'utf8');
  const qianwenAuto = fs.readFileSync(path.join(root, 'qianwen-audioread-auto.js'), 'utf8');
  assert.match(geminiArticle, /__lumiQuietPort/);
  assert.match(qianwenAuto, /__lumiQuietPort/);
});
