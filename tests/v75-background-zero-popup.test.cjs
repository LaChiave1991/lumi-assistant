'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  launchNativeGemini,
  restoreGeminiWindow,
  OFFSCREEN_WINDOW_BOUNDS,
  QUIET_BROWSER_FLAGS
} = require('../lib/gemini-native-browser.cjs');
const { launchNativeQianwen } = require('../lib/qianwen-native-browser.cjs');

function createBrowserFixture() {
  let args = null;
  const calls = [];
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.pid = 8080;
  let bounds = { left: 100, top: 100, width: 1200, height: 800, windowState: 'normal' };

  const browser = {
    contexts: () => [{ pages: () => [], on() {} }],
    close: async () => { child.exitCode = 0; },
    newBrowserCDPSession: async () => ({
      send: async (name, params) => {
        calls.push([name, params]);
        if (name === 'Target.getTargets') return { targetInfos: [{ type: 'page', targetId: 't-1' }] };
        if (name === 'Browser.getWindowForTarget') return { windowId: 77 };
        if (name === 'Browser.setWindowBounds') {
          bounds = { ...bounds, ...(params?.bounds || {}) };
        }
        if (name === 'Browser.getWindowBounds') return { bounds: { ...bounds } };
        return {};
      },
      detach: async () => {}
    })
  };
  const page = {
    context: () => ({
      newCDPSession: async () => ({
        send: async name => (name === 'Target.getTargetInfo' ? { targetInfo: { targetId: 't-1' } } : {}),
        detach: async () => {}
      })
    })
  };
  return {
    browser,
    page,
    child,
    calls,
    get args() { return args; },
    get bounds() { return bounds; },
    spawn: (_exe, a) => { args = a; return child; }
  };
}

test('quiet Gemini and Qianwen launches inject offscreen position, size, and occlusion-prevention flags', async () => {
  assert.ok(QUIET_BROWSER_FLAGS.includes('--window-position=-32000,-32000'));
  assert.ok(QUIET_BROWSER_FLAGS.includes('--window-size=1366,900'));
  assert.ok(QUIET_BROWSER_FLAGS.includes('--disable-features=CalculateNativeWinOcclusion'));

  const g = createBrowserFixture();
  const gAttached = await launchNativeGemini({
    executablePath: 'chrome.exe',
    profile: 'gemini-prof',
    port: 19444,
    headless: true,
    spawn: g.spawn,
    checkPort: async () => {},
    chromium: { connectOverCDP: async () => g.browser }
  });
  try {
    for (const flag of QUIET_BROWSER_FLAGS) {
      assert.ok(g.args.includes(flag), `missing Gemini quiet flag: ${flag}`);
    }
    assert.equal(g.bounds.windowState, 'minimized');
  } finally {
    await gAttached.close();
  }

  const q = createBrowserFixture();
  const qAttached = await launchNativeQianwen({
    executablePath: 'chrome.exe',
    profile: 'qianwen-prof',
    port: 19442,
    headless: true,
    resetFirst: false,
    choosePort: false,
    listCommandLines: () => [],
    killProcess: async () => {},
    pause: async () => {},
    checkPort: async () => {},
    spawn: q.spawn,
    chromium: { connectOverCDP: async () => q.browser }
  });
  try {
    for (const flag of QUIET_BROWSER_FLAGS) {
      assert.ok(q.args.includes(flag), `missing Qianwen quiet flag: ${flag}`);
    }
    assert.equal(q.bounds.windowState, 'minimized');
  } finally {
    await qAttached.close();
  }
});

test('restoreGeminiWindow with offscreen:true keeps windowState normal while pinning bounds offscreen', async () => {
  const f = createBrowserFixture();
  await restoreGeminiWindow(f.browser, f.page, { offscreen: true });
  assert.equal(f.bounds.windowState, 'normal');
  assert.equal(f.bounds.left, OFFSCREEN_WINDOW_BOUNDS.left);
  assert.equal(f.bounds.top, OFFSCREEN_WINDOW_BOUNDS.top);
  assert.equal(f.bounds.width, OFFSCREEN_WINDOW_BOUNDS.width);
  assert.equal(f.bounds.height, OFFSCREEN_WINDOW_BOUNDS.height);

  // Default restore without offscreen does not move window offscreen
  const f2 = createBrowserFixture();
  await restoreGeminiWindow(f2.browser, f2.page);
  assert.equal(f2.bounds.windowState, 'normal');
  assert.equal(f2.bounds.left, 100);
});

test('Qianwen, Gemini, Host tray, and UI wire zero-popup offscreen execution and system tray background mode', () => {
  const root = path.resolve(__dirname, '..');
  const qw = fs.readFileSync(path.join(root, 'qianwen-audioread-auto.js'), 'utf8');
  const gem = fs.readFileSync(path.join(root, 'gemini-article.cjs'), 'utf8');
  const prog = fs.readFileSync(path.join(root, 'host/Program.cs'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8');

  // No unconditional foreground stealing during quiet Qianwen/DeepSeek runs
  assert.match(qw, /if\s*\(!CONFIG\.headless\)\s*await page\.bringToFront\(\)/);
  assert.match(qw, /if\s*\(!CONFIG\.deepSeekHeadless\)\s*await page\.bringToFront\(\)/);
  assert.match(qw, /restoreGeminiWindow\([^\n]*\{\s*offscreen:\s*true\s*\}/);

  // Gemini quiet mode uses offscreen headed window for preparation and stall recovery
  assert.match(gem, /restoreGeminiWindow\(browser,page,\{offscreen:quiet\}\)/);

  // Host wires NotifyIcon tray, close-to-tray, non-blocking completion tip, quiet defaults, and on-screen login windows
  assert.match(prog, /NotifyIcon/);
  assert.match(prog, /InitializeTrayIcon/);
  assert.match(prog, /HideToTray/);
  assert.match(prog, /window:hide-to-tray/);
  assert.match(prog, /\["deepSeekHeadless"\]\s*=\s*true/);
  assert.match(prog, /\["minimizeToTrayOnClose"\]\s*=\s*true/);
  assert.match(prog, /--window-position=96,64 --window-size=1280,860/);
  const notifyStart = prog.indexOf('private void NotifyIfNeeded(');
  const notifyEnd = prog.indexOf('private object StopActiveTask(', notifyStart);
  assert.doesNotMatch(prog.slice(notifyStart, notifyEnd), /MessageBox\.Show/);

  // UI wires tray hide shortcut, close-to-tray setting, and one-click quiet mode
  assert.match(html, /id="hideToTrayBtn"/);
  assert.match(html, /id="minimizeToTrayOnClose"/);
  assert.match(html, /id="enableFullQuietMode"/);
  assert.match(js, /minimizeToTrayOnClose/);
  assert.match(js, /hideToTray/);
  assert.match(js, /enableFullQuietMode/);

  // Portable cross-machine share hygiene & 4-step beginner onboarding wizard
  const policySrc = fs.readFileSync(path.join(root, 'lib/chrome-session-policy.cjs'), 'utf8');
  assert.doesNotMatch(qw, /[A-Za-z]:[\\\/]Users[\\\/][^'"\s]+[\\\/]\.openclaw/i);
  assert.doesNotMatch(policySrc, /[A-Za-z]:[\\\/]Users[\\\/][^'"\s]+[\\\/]\.openclaw/i);
  assert.match(prog, /AugmentProcessPath/);
  assert.match(prog, /FindChromeExecutable/);
  assert.match(prog, /HasPlaywrightDependency/);
  assert.match(html, /id="onboardingDialog"/);
  assert.match(html, /id="openOnboardingWizard"/);
  assert.match(js, /openOnboardingWizardDialog/);
  assert.match(js, /finishOnboardingWizard/);
});
