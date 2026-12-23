'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const { cleanAuthorName, enrichBilibiliItems, mergeVideoLists, WebMonitor } = require('../lib/web-monitor.cjs');
const { parseBiliHtmlMetadata } = require('../lib/source-metadata.cjs');
const { parseXiaoyuzhouPodcastHtml, parseXiaoyuzhouEpisodeHtml } = require('../lib/xiaoyuzhou.cjs');

const BILI_SPACE_PREFIX = 'https://space.bilibili' + '.com/';
const BILI_VIDEO_PREFIX = 'https://www.bilibili' + '.com/video/';
const XYZ_HOST = 'https://www.xiaoyuzhoufm' + '.com';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v57-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('cleanAuthorName strips Bilibili personal space double suffixes and status() cleans cached names', async t => {
  assert.equal(cleanAuthorName('智能路障的个人空间-智能路障个人主页', BILI_SPACE_PREFIX + '79577853'), '智能路障');
  assert.equal(cleanAuthorName('秋芝2046的个人空间-秋芝2046个人主页', BILI_SPACE_PREFIX + '385670211'), '秋芝2046');
  assert.equal(cleanAuthorName('欧视界的个人空间-欧视界个人主页-哔哩哔哩视频', BILI_SPACE_PREFIX + '3706954182559948'), '欧视界');
  assert.equal(cleanAuthorName('跨国串门儿计划', 'https://example.test/podcast/1'), '跨国串门儿计划');

  const dir = tempDir(t);
  const spaceUrl = BILI_SPACE_PREFIX + '79577853';
  const stateFile = path.join(dir, 'monitor-state.json');
  fs.writeFileSync(stateFile, JSON.stringify({
    targets: {
      [spaceUrl]: {
        author: '智能路障的个人空间-智能路障个人主页',
        seenIds: [],
        initializedAt: '2026-12-11T00:00:00.000Z',
        videos: []
      }
    }
  }), 'utf8');
  const monitor = new WebMonitor({
    queue: { enqueue: () => ({ taskIds: [] }) },
    stateDir: dir,
    getConfig: () => ({ webMonitorUrls: [spaceUrl] })
  });
  t.after(() => monitor.stop());
  assert.equal(monitor.status().targets[0].author, '智能路障');
});

test('Bilibili and Xiaoyuzhou parsers and enricher extract and preserve https cover URLs', async () => {
  const biliHtml = `<script>window.__INITIAL_STATE__=${JSON.stringify({
    videoData: { title: '封面测试视频', pic: 'http://example.test/bili-cover.jpg', duration: 120, pubdate: 1765400000, owner: { name: 'UP主' }, pages: [{ page: 1, cid: 1 }] }
  })};(function(){})();</script>`;
  const parsedBili = parseBiliHtmlMetadata(biliHtml, 'BV16YCEzyEp7');
  assert.equal(parsedBili.cover, 'https://example.test/bili-cover.jpg');

  const enriched = await enrichBilibiliItems(
    [{ id: 'BV16YCEzyEp7', url: BILI_VIDEO_PREFIX + 'BV16YCEzyEp7/', title: '封面测试视频', duration: 120, publishedAtMs: 1765400000000, publishedAt: '2025-12-10T00:00:00.000Z' }],
    {
      enrichCover: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ code: 0, data: { title: '封面测试视频', duration: 120, pubdate: 1765400000, pic: '//example.test/api-pic.jpg' } })
      })
    }
  );
  assert.equal(enriched.items[0].cover, 'https://example.test/api-pic.jpg');

  const merged = mergeVideoLists(
    [{ id: 'BV16YCEzyEp7', url: BILI_VIDEO_PREFIX + 'BV16YCEzyEp7/', title: '封面测试视频', duration: 120, publishedAtMs: 1765400000000 }],
    enriched.items
  );
  assert.equal(merged[0].cover, 'https://example.test/api-pic.jpg');

  const xyzHtml = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        podcast: {
          title: '播客封面测试',
          image: { smallPicUrl: 'http://example.test/pod-cover.jpg' },
          episodes: [
            { eid: '6710aaaa0d2f24f289787001', title: '单集1', duration: 600, pubDate: '2026-12-11T00:00:00.000Z', image: { picUrl: 'https://example.test/ep1-cover.jpg' } },
            { eid: '6710bbbb0d2f24f289787002', title: '单集2', duration: 500, pubDate: '2026-12-10T00:00:00.000Z' }
          ]
        }
      }
    }
  })}</script>`;
  const parsedXyz = parseXiaoyuzhouPodcastHtml(xyzHtml, `${XYZ_HOST}/podcast/670f3da40d2f24f28978736f`);
  assert.equal(parsedXyz.items[0].cover, 'https://example.test/ep1-cover.jpg');
  assert.equal(parsedXyz.items[1].cover, 'https://example.test/pod-cover.jpg');

  const epHtml = '<html><head><meta property="og:title" content="单集标题 - 小宇宙"><meta property="og:image" content="http://example.test/og-ep.jpg"></head></html>';
  const parsedEp = parseXiaoyuzhouEpisodeHtml(epHtml, `${XYZ_HOST}/episode/6710aaaa0d2f24f289787001`);
  assert.equal(parsedEp.cover, 'https://example.test/og-ep.jpg');
});

test('deleteExportedRecord supports inline trash icon, quiet restore/re-minimize, and retries if still present', async t => {
  const dir = tempDir(t);
  const root = path.resolve(__dirname, '..');
  const file = path.join(root, 'qianwen-audioread-auto.js');
  const logs = [];
  const box = vm.createContext({
    require: createRequire(file),
    __dirname: root,
    process: { env: { QW_TARGET_DIR: dir, QW_V2_TASK_MODE: '1', QW_HEADLESS: '1' }, argv: ['node', file], platform: process.platform },
    console: { log(msg) { logs.push(String(msg)); } },
    Buffer, URL, AbortController, setTimeout, clearTimeout
  });
  vm.runInContext(fs.readFileSync(file, 'utf8').split('\nmain().catch')[0], box);

  const clicks = [];
  let restores = 0;
  let minimizes = 0;
  let winState = 'minimized';
  let exists = true;

  const browserSession = {
    send: async (name, params) => {
      if (name === 'Browser.getWindowForTarget') return { windowId: 9 };
      if (name === 'Browser.setWindowBounds') {
        winState = params.bounds.windowState;
        if (winState === 'normal') restores++;
        if (winState === 'minimized') minimizes++;
      }
      if (name === 'Browser.getWindowBounds') return { bounds: { windowState: winState } };
      return {};
    },
    detach: async () => {}
  };
  const targetSession = { send: async () => ({ targetInfo: { targetId: 't1' } }), detach: async () => {} };

  box.page = {
    __qwQuietMinimized: true,
    isClosed: () => false,
    context: () => ({
      browser: () => ({ newBrowserCDPSession: async () => browserSession }),
      newCDPSession: async () => targetSession
    }),
    waitForFunction: async () => true,
    evaluate: async () => ({ x: 300, y: 400 })
  };
  box.clicks = clicks;
  box.removeRec = () => { exists = false; };
  box.hasRec = () => exists;

  vm.runInContext(`
    sleep = async () => {};
    ensureAudioReadPage = async () => {};
    clearFloatingUi = async () => {};
    scrollRecordActionIntoView = async () => true;
    findRecord = async (p, stem, opts) => {
      if (opts && opts.allowFallback) throw new Error('fallback forbidden');
      return hasRec() && stem === 'task_inline' ? { text: 'task_inline', rect: { x: 10, y: 10, w: 600, h: 60 } } : null;
    };
    findRowDeleteIconPoint = async () => ({ x: 550, y: 40 });
    clickAt = async (p, pt, label) => {
      clicks.push(label);
      if (label === 'confirm delete dialog') removeRec();
    };
  `, box);

  const ok = await vm.runInContext("deleteExportedRecord(page, 'task_inline')", box);
  assert.equal(ok, true);
  assert.equal(restores, 1);
  assert.equal(minimizes, 1);
  assert.deepEqual(clicks, ['row inline delete', 'confirm delete dialog']);
  assert.ok(logs.some(l => l.includes('QIANWEN_RECORD_DELETED task_inline')));
});

test('UI renders lazy no-referrer cover thumbnail when cover URL is present', () => {
  const js = fs.readFileSync(path.join(__dirname, '../ui/renderer.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../ui/monitor-v53.css'), 'utf8');
  assert.match(js, /monitor-video-cover/);
  assert.match(js, /referrerPolicy\s*=\s*'no-referrer'/);
  assert.match(css, /\.monitor-video-cover/);
});

test('clickDeleteConfirmDialog matches 确定删除 button text', () => {
  const src = fs.readFileSync(path.join(__dirname, '../qianwen-audioread-auto.js'), 'utf8');
  assert.match(src, /\\u786e\\u5b9a\\u5220\\u9664/);
  assert.match(src, /getByText\(explicitDeleteRe\)/);
});
