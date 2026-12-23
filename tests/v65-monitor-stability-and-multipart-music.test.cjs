'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WebMonitor, fetchCreatorFeed } = require('../lib/web-monitor.cjs');
const { expandBilibiliMultiPart, MusicLibrary } = require('../lib/music-library.cjs');

const SPACE_URL = 'https://space.bilibili' + '.com/25876945';
const VIDEO_PREFIX = 'https://www.bilibili' + '.com/video/';
const WBI_IMG_PREFIX = 'https://i0.hdslb' + '.com/bfs/wbi/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v65-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('WBI space feed auto-refreshes context on -352 rate limit and succeeds on retry', async () => {
  let wbiCalls = 0;
  let navCalls = 0;
  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('/x/frontend/finger/spi')) {
      return { ok: true, json: async () => ({ code: 0, data: { b_3: 'B3_' + navCalls, b_4: 'B4_' + navCalls } }) };
    }
    if (u.includes('/x/web-interface/nav')) {
      navCalls += 1;
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            wbi_img: {
              img_url: `${WBI_IMG_PREFIX}7cd084941338484aae1ad9425b84077c.png`,
              sub_url: `${WBI_IMG_PREFIX}4932caff0ff746eab6f01bf08b70ac45.png`
            }
          }
        })
      };
    }
    if (u.includes('/x/space/wbi/arc/search')) {
      wbiCalls += 1;
      if (wbiCalls === 1) {
        return { ok: true, json: async () => ({ code: -352, message: '风控校验失败' }) };
      }
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            list: {
              vlist: [
                { bvid: 'BV1RetryOk001', title: '风控刷新后成功视频', author: '测试UP', length: '08:15', created: 1797200000, pic: '' }
              ]
            }
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const feed = await fetchCreatorFeed(SPACE_URL, {
    limit: 20,
    fetchImpl,
    runYtDlp: async () => { throw new Error('should not fall back to yt-dlp'); }
  });
  assert.equal(wbiCalls, 2);
  assert.equal(navCalls, 2);
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0].id, 'BV1RetryOk001');
});

test('WebMonitor.loadCreatorVideos retries transient errors, deduplicates concurrent calls, and preserves cache with warning on outage', async t => {
  const dir = tempDir(t);
  let calls = 0;
  let shouldFailAlways = false;

  const monitor = new WebMonitor({
    queue: { tasks: [], enqueue: () => ({ taskIds: [] }) },
    stateDir: dir,
    fetchFeed: async () => {
      calls += 1;
      await new Promise(r => setTimeout(r, 20));
      if (shouldFailAlways) throw new Error('network down');
      if (calls === 1) throw new Error('temporary 412');
      return {
        author: '稳定博主',
        items: [{ id: 'BV1Stable0001', url: `${VIDEO_PREFIX}BV1Stable0001/`, title: '稳定视频', duration: 200, publishedAtMs: 1797200000000, publishedAt: '2026-12-14T00:00:00.000Z' }]
      };
    },
    getConfig: () => ({ webMonitorUrls: [SPACE_URL] })
  });
  t.after(() => monitor.stop());

  // Two concurrent loadCreatorVideos calls deduplicate into one flight, and auto-retry once
  const [r1, r2] = await Promise.all([
    monitor.loadCreatorVideos(SPACE_URL, { limit: 20, enrichMissing: false }),
    monitor.loadCreatorVideos(SPACE_URL, { limit: 20, enrichMissing: false })
  ]);
  assert.equal(calls, 2);
  assert.equal(r1.videos.length, 1);
  assert.equal(r2.videos.length, 1);

  // When subsequent refresh fails completely, cached videos are preserved with a warning instead of crashing
  shouldFailAlways = true;
  const degraded = await monitor.loadCreatorVideos(SPACE_URL, { limit: 20, enrichMissing: false });
  assert.equal(degraded.videos.length, 1);
  assert.equal(degraded.videos[0].id, 'BV1Stable0001');
  assert.match(degraded.warning, /已保留本地缓存列表/);
});

test('expandBilibiliMultiPart and MusicLibrary.addLinksAsync load all child videos for multi-part Bilibili URLs, while respecting explicit ?p=N', async t => {
  const dir = tempDir(t);
  const bvid = 'BV1a54y1D77g';
  const mockFetch = async url => {
    const u = String(url);
    if (u.includes(`/x/web-interface/view?bvid=${bvid}`)) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            title: '【Dota2】雷神之管原声合集',
            owner: { name: '阿列克斯22' },
            pic: 'http://example.test/cover.jpg',
            pages: [
              { page: 1, part: '01. 主菜单1-My Molasses', duration: 214 },
              { page: 2, part: '02. 主菜单2-Seven Sticks of Dynamite', duration: 260 },
              { page: 3, part: '03. 开局-Run', duration: 260 }
            ]
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  // Explicit ?p=2 must NOT expand
  const single = await expandBilibiliMultiPart(`${VIDEO_PREFIX}${bvid}?p=2`, { fetchImpl: mockFetch });
  assert.equal(single, null);

  // Bare collection URL MUST expand into all 3 child parts
  const expanded = await expandBilibiliMultiPart(`${VIDEO_PREFIX}${bvid}/?spm_id_from=333&vd_source=abc`, { fetchImpl: mockFetch });
  assert.ok(expanded);
  assert.equal(expanded.urls.length, 3);
  assert.deepEqual(expanded.urls, [
    `${VIDEO_PREFIX}${bvid}?p=1`,
    `${VIDEO_PREFIX}${bvid}?p=2`,
    `${VIDEO_PREFIX}${bvid}?p=3`
  ]);
  assert.equal(expanded.hints[`${VIDEO_PREFIX}${bvid}?p=1`].title, '主菜单1-My Molasses');
  assert.equal(expanded.hints[`${VIDEO_PREFIX}${bvid}?p=2`].collectionTitle, '【Dota2】雷神之管原声合集');

  // MusicLibrary.addLinksAsync enqueues all 3 tracks with child titles
  const lib = new MusicLibrary({
    rootDir: dir,
    stateDir: path.join(dir, 'state'),
    getConfig: () => ({ outputDir: path.join(dir, 'out') }),
    fetchImpl: mockFetch,
    resolveMetadata: async url => ({ title: '合集', sourceInfo: { platform: 'bilibili', url } }),
    runYtDlp: async (_cmd, args) => {
      const flacPath = args[args.indexOf('-o') + 1].replace('%(ext)s', 'flac');
      fs.writeFileSync(flacPath, 'fLaC');
      return { stdout: '', stderr: '' };
    }
  });
  t.after(() => lib.close());

  const res = await lib.addLinksAsync(`${VIDEO_PREFIX}${bvid}/?spm_id_from=333&vd_source=abc`);
  assert.equal(res.addedCount, 3);
  assert.equal(res.state.tracks.length, 3);
  const titles = res.state.tracks.map(x => x.title);
  assert.ok(titles.includes('主菜单1-My Molasses'));
  assert.ok(titles.includes('主菜单2-Seven Sticks of Dynamite'));
  assert.ok(titles.includes('开局-Run'));
});

test('V6.5 QueueBridge widens timeout for monitor and music:add channels and queue-service calls addLinksAsync', () => {
  const root = path.resolve(__dirname, '..');
  const bridge = fs.readFileSync(path.join(root, 'host/QueueBridge.cs'), 'utf8');
  const svc = fs.readFileSync(path.join(root, 'queue-service.cjs'), 'utf8');
  assert.match(bridge, /"task:monitor-videos" or "task:monitor-check" or "music:add"/);
  assert.match(bridge, /TimeSpan\.FromSeconds\(120\)/);
  assert.match(svc, /music\.addLinksAsync/);
});

test('WebMonitor.checkNow emits incremental checkProgress and UI wires check progress bar + non-muted music init', async t => {
  const dir = tempDir(t);
  const progressSteps = [];
  const monitor = new WebMonitor({
    queue: { tasks: [], enqueue: () => ({ taskIds: [] }) },
    stateDir: dir,
    checkConcurrency: 1,
    fetchFeed: async url => ({ author: 'UP_' + url.slice(-1), items: [] }),
    getConfig: () => ({
      webMonitorUrls: [
        'https://space.bilibili' + '.com/101',
        'https://space.bilibili' + '.com/102'
      ]
    })
  });
  t.after(() => monitor.stop());

  monitor.on('state', st => {
    if (st.checking) progressSteps.push(`${st.checkProgress.completed}/${st.checkProgress.total}`);
  });
  const finalState = await monitor.checkNow({ trigger: 'manual' });
  assert.deepEqual(progressSteps, ['0/2', '1/2', '2/2']);
  assert.equal(finalState.checking, false);
  assert.deepEqual(finalState.checkProgress, { completed: 2, total: 2 });

  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'ui/monitor-v53.css'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8');
  const musicUi = fs.readFileSync(path.join(root, 'ui/music-ui.js'), 'utf8');

  assert.match(html, /id="monitorCheckProgress"/);
  assert.match(html, /id="monitorCheckProgressFill"/);
  assert.match(css, /\.monitor-check-progress-fill/);
  assert.match(renderer, /function syncMonitorCheckProgress\(/);
  assert.match(musicUi, /rawStored !== null && rawStored !== ''/);
  assert.match(musicUi, /stored > 0 && stored <= 1/);
});
