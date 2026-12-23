'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_WATCH_URLS,
  normalizeWatchUrl,
  parseWatchUrls,
  normalizeMonitorConfig,
  extractLinksFromHtml,
  enrichBilibiliItems,
  fetchCreatorFeed,
  fetchFeedItems,
  selectRecentFreshItems,
  WebMonitor
} = require('../lib/web-monitor.cjs');
const { FeishuBridge } = require('../lib/feishu-bridge.cjs');
const { TaskQueue } = require('../lib/task-queue.cjs');

const SAMPLE_SPACE = 'https://space.bilibili.com/' + '3706954182559948';
const SAMPLE_VIDEO_PREFIX = 'https://www.bilibili.com/video/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v53-monitor-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('web-monitor normalizes space URLs, strips tracking params, and defaults to 20 min', () => {
  const clean = normalizeWatchUrl(SAMPLE_SPACE + '?spm_id_from=333.788.upinfo.detail.click');
  assert.equal(clean, SAMPLE_SPACE);
  const parsed = parseWatchUrls(SAMPLE_SPACE + '?utm_source=test\nhttps://example.test/channel/\n' + SAMPLE_SPACE);
  assert.deepEqual(parsed, [SAMPLE_SPACE, 'https://example.test/channel']);

  const cfg = normalizeMonitorConfig({});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.intervalMinutes, 20);
  assert.equal(cfg.taskType, 'download-transcribe-ai');
  assert.deepEqual(cfg.urls, DEFAULT_WATCH_URLS);
  assert.equal(normalizeMonitorConfig({ webMonitorIntervalMinutes: 1 }).intervalMinutes, 5);
});

test('fetchCreatorFeed resolves creator name, timestamps, and falls back to HTML extraction', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const feed = await fetchCreatorFeed(SAMPLE_SPACE, {
    runYtDlp: async () => ({
      stdout: JSON.stringify({
        uploader: '测试博主A的投稿视频',
        entries: [
          { id: 'BV1xx411c7mD', title: '最新一期视频', duration: 615, timestamp: nowSec - 300 },
          { id: 'BV1yy411c7mE', url: SAMPLE_VIDEO_PREFIX + 'BV1yy411c7mE/', title: '三天前视频', timestamp: nowSec - 3 * 86400 }
        ]
      })
    })
  });
  assert.equal(feed.author, '测试博主A');
  assert.equal(feed.items.length, 2);
  assert.equal(feed.items[0].url, SAMPLE_VIDEO_PREFIX + 'BV1xx411c7mD/');
  assert.equal(feed.items[0].duration, 615);
  assert.ok(Number.isFinite(feed.items[0].publishedAtMs));

  const htmlItems = extractLinksFromHtml('<a href="/video/BV1ab411c7mF">v</a> https://example.test/watch', 'https://example.test');
  assert.equal(htmlItems.length, 1);
  assert.equal(htmlItems[0].id, 'BV1ab411c7mF');
});

test('selectRecentFreshItems blocks initial fetch, missing timestamps, and >3 day old videos; picks unseen <=3 day videos after baseline', () => {
  const now = 1_700_000_000_000;
  const hour = 60 * 60 * 1000;
  const items = [
    { id: 'v_new_1', url: 'u1', publishedAtMs: now - 1 * hour },
    { id: 'v_new_2', url: 'u2', publishedAtMs: now - 20 * hour },
    { id: 'v_old', url: 'u3', publishedAtMs: now - 80 * hour },
    { id: 'v_no_ts', url: 'u4', publishedAtMs: null },
    { id: 'v_seen', url: 'u5', publishedAtMs: now - 2 * hour }
  ];
  // Initial fetch (initializedAt is null) must NEVER auto-download anything
  assert.deepEqual(selectRecentFreshItems(items, { seenIds: [], initializedAt: null, nowMs: now }), []);
  // After baseline: only unseen items with explicit timestamp within 3 days
  const fresh = selectRecentFreshItems(items, { seenIds: ['v_seen'], initializedAt: '2026-12-10T00:00:00.000Z', nowMs: now });
  assert.deepEqual(fresh.map(i => i.id), ['v_new_1', 'v_new_2']);
});

test('WebMonitor never auto-downloads on first fetch, only enqueues unseen videos within 1 day later, and loadCreatorVideos never auto-enqueues', async t => {
  const dir = tempDir(t);
  const enqueued = [];
  const notified = [];
  const fakeQueue = {
    enqueue(inputs, config) {
      enqueued.push({ inputs, config });
      return { taskIds: inputs.map((_, i) => `task_${enqueued.length}_${i}`) };
    }
  };

  const now = 1_700_000_000_000;
  const hour = 60 * 60 * 1000;
  let feedItems = [
    { id: 'BV1init000001', url: SAMPLE_VIDEO_PREFIX + 'BV1init000001/', title: '首次拉取时刚发布的视频', publishedAtMs: now - 1 * hour },
    { id: 'BV1old0000002', url: SAMPLE_VIDEO_PREFIX + 'BV1old0000002/', title: '上周视频', publishedAtMs: now - 7 * 24 * hour }
  ];

  const monitor = new WebMonitor({
    queue: fakeQueue,
    stateDir: dir,
    clock: () => now,
    getConfig: () => ({
      webMonitorEnabled: true,
      webMonitorIntervalMinutes: 20,
      webMonitorTaskType: 'download-transcribe',
      webMonitorUrls: [SAMPLE_SPACE]
    }),
    fetchFeed: async () => ({ author: '精选知识博主', items: feedItems }),
    onNewTasks: async payload => notified.push(payload)
  });
  t.after(() => monitor.stop());

  // First fetch: even with a 1-hour-old video, MUST NOT auto-download
  await monitor.checkNow({ trigger: 'startup' });
  assert.equal(enqueued.length, 0);
  assert.equal(monitor.status().targets[0].author, '精选知识博主');

  // Manual browse of all creator videos: returns all videos, NEVER auto-enqueues
  const loaded = await monitor.loadCreatorVideos(SAMPLE_SPACE, { limit: 0 });
  assert.equal(loaded.author, '精选知识博主');
  assert.equal(loaded.videos.length, 2);
  assert.equal(enqueued.length, 0);

  // Subsequent check: 2 recent (<1 day) videos + 1 old (>1 day) + 1 missing timestamp
  feedItems = [
    { id: 'BV1new0000003', url: SAMPLE_VIDEO_PREFIX + 'BV1new0000003/', title: '2小时前新视频', publishedAtMs: now - 2 * hour },
    { id: 'BV1new0000004', url: SAMPLE_VIDEO_PREFIX + 'BV1new0000004/', title: '18小时前新视频', publishedAtMs: now - 18 * hour },
    { id: 'BV1tooold0005', url: SAMPLE_VIDEO_PREFIX + 'BV1tooold0005/', title: '4天前旧视频', publishedAtMs: now - 96 * hour },
    { id: 'BV1nots000006', url: SAMPLE_VIDEO_PREFIX + 'BV1nots000006/', title: '缺时间戳视频', publishedAtMs: null },
    ...feedItems
  ];
  await monitor.checkNow({ trigger: 'schedule' });
  assert.equal(enqueued.length, 1);
  assert.deepEqual(enqueued[0].inputs.map(i => i.input), [
    SAMPLE_VIDEO_PREFIX + 'BV1new0000003/',
    SAMPLE_VIDEO_PREFIX + 'BV1new0000004/'
  ]);
  assert.equal(notified[0].author, '精选知识博主');

  // Re-check immediately: already seen, must not duplicate
  await monitor.checkNow({ trigger: 'manual' });
  assert.equal(enqueued.length, 1);
});

test('FeishuBridge.trackAutoTasks proactively pushes notification with author name and finished documents', async t => {
  const dir = tempDir(t);
  const sentTexts = [];
  const sentFiles = [];
  const fakeCli = {
    async check() {
      return { ready: true, botOpenId: 'ou_bot', ownerOpenId: 'ou_owner_123', appName: 'LumiBot', appId: 'cli_app_1' };
    },
    listen() {
      return { ready: Promise.resolve(), close: async () => {} };
    },
    async sendText(payload) {
      sentTexts.push(payload);
      return { ok: true };
    },
    async sendFile(payload) {
      sentFiles.push(payload);
      return { ok: true };
    }
  };

  const adapters = {
    metadata: async () => ({ title: '博主最新视频', sourceInfo: { title: '博主最新视频' } }),
    download: async (task, ctx) => {
      const mp3 = path.join(task.outputDir, '博主最新视频.mp3');
      fs.writeFileSync(mp3, 'audio');
      ctx.publishOutput(mp3);
      return { mediaPath: mp3 };
    },
    transcribe: async (task, ctx) => {
      const md = path.join(task.outputDir, '博主最新视频_原文.md');
      fs.writeFileSync(md, '# 博主最新视频\n转写正文内容');
      ctx.publishOutput(md);
      return { originalPath: md };
    },
    close: async () => {}
  };

  const queue = new TaskQueue({ stateDir: path.join(dir, 'queue'), rootDir: dir, adapters });
  const bridge = new FeishuBridge({
    queue,
    cli: fakeCli,
    stateDir: path.join(dir, 'feishu'),
    getConfig: () => ({ feishuProgressIntervalSeconds: 60 })
  });
  t.after(async () => {
    await bridge.stop();
    await queue.close();
  });

  await bridge.start();
  const accepted = queue.enqueue([{ input: SAMPLE_VIDEO_PREFIX + 'BV1new0000003/', kind: 'url', type: 'download-transcribe', mode: 'audio' }], { outputDir: dir });
  await bridge.trackAutoTasks({
    targetUrl: SAMPLE_SPACE,
    author: '精选知识博主',
    items: [{ id: 'BV1new0000003', url: SAMPLE_VIDEO_PREFIX + 'BV1new0000003/', title: '博主最新视频' }],
    taskIds: accepted.taskIds,
    taskType: 'download-transcribe'
  });

  await queue.whenIdle();
  await bridge._refresh();

  assert.ok(sentTexts.some(m => m.userId === 'ou_owner_123' && !m.messageId && /精选知识博主/.test(m.text)));
  assert.ok(sentFiles.some(f => f.userId === 'ou_owner_123' && !f.messageId && f.filePath.endsWith('博主最新视频_原文.md')));
});

test('enrichBilibiliItems fills real video titles, duration, pubdate and author from Bilibili view API with cache reuse', async () => {
  let apiCalls = 0;
  const items = [
    { id: 'BV1WCyZzNEZP', url: SAMPLE_VIDEO_PREFIX + 'BV1WCyZzNEZP/', title: 'BV1WCyZzNEZP', duration: 0, publishedAtMs: null, publishedAt: '' },
    { id: 'BV1PcJd6UE81', url: SAMPLE_VIDEO_PREFIX + 'BV1PcJd6UE81/', title: 'BV1PcJd6UE81', duration: 0, publishedAtMs: null, publishedAt: '' }
  ];
  const cachedMap = new Map([
    ['BV1PcJd6UE81', { id: 'BV1PcJd6UE81', title: '已缓存的真实视频标题', duration: 420, publishedAtMs: 1700000000000, publishedAt: '2023-11-14T22:13:20.000Z' }]
  ]);
  const result = await enrichBilibiliItems(items, {
    cachedMap,
    fetchImpl: async url => {
      apiCalls++;
      assert.match(String(url), /BV1WCyZzNEZP/);
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            title: '从零拆解商业底层逻辑',
            duration: 985,
            pubdate: 1765000000,
            owner: { name: '商业观察室' }
          }
        })
      };
    }
  });
  assert.equal(apiCalls, 1);
  assert.equal(result.author, '商业观察室');
  assert.equal(result.items[0].title, '从零拆解商业底层逻辑');
  assert.equal(result.items[0].duration, 985);
  assert.equal(result.items[0].publishedAtMs, 1765000000000);
  assert.equal(result.items[1].title, '已缓存的真实视频标题');
});

test('enrichBilibiliItems retries on rate-limit 412/-799 and handles more than 40 items without truncation', async () => {
  const attempts = new Map();
  const items = Array.from({ length: 45 }, (_, i) => {
    const id = 'BV1test' + String(i).padStart(5, '0');
    return { id, url: SAMPLE_VIDEO_PREFIX + id + '/', title: id, duration: 0, publishedAtMs: null, publishedAt: '' };
  });
  const result = await enrichBilibiliItems(items, {
    concurrency: 3,
    delayMs: 0,
    sleep: async () => {},
    fetchImpl: async url => {
      const bvid = String(url).match(/bvid=([^&]+)/)?.[1];
      const count = (attempts.get(bvid) || 0) + 1;
      attempts.set(bvid, count);
      if (bvid === 'BV1test00000' && count === 1) return { ok: false, status: 412, json: async () => ({}) };
      if (bvid === 'BV1test00044' && count === 1) return { ok: true, status: 200, json: async () => ({ code: -799, message: '请求过于频繁' }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 0, data: { title: '真实标题_' + bvid, duration: 120, pubdate: 1765000000 } })
      };
    }
  });
  assert.equal(result.items.length, 45);
  assert.equal(result.items[0].title, '真实标题_BV1test00000');
  assert.equal(result.items[44].title, '真实标题_BV1test00044');
  assert.equal(attempts.get('BV1test00000'), 2);
  assert.equal(attempts.get('BV1test00044'), 2);
});

test('loadCreatorVideos incremental refresh preserves older cached history and enriches leftover bare-BV items', async t => {
  const dir = tempDir(t);
  let callIndex = 0;
  const monitor = new WebMonitor({
    queue: { enqueue: () => ({ taskIds: [] }) },
    stateDir: dir,
    getConfig: () => ({ webMonitorUrls: [SAMPLE_SPACE] }),
    fetchFeed: async () => {
      callIndex++;
      if (callIndex === 1) {
        return {
          author: '知识博主',
          items: [
            { id: 'BV1gvuEzyEHB', url: SAMPLE_VIDEO_PREFIX + 'BV1gvuEzyEHB/', title: '老视频A', duration: 600, publishedAtMs: 1764000000000, publishedAt: '2025-11-24T00:00:00.000Z' },
            { id: 'BV1c1GHzLE7x', url: SAMPLE_VIDEO_PREFIX + 'BV1c1GHzLE7x/', title: 'BV1c1GHzLE7x', duration: 0, publishedAtMs: null, publishedAt: '' }
          ]
        };
      }
      return {
        author: '知识博主',
        items: [
          { id: 'BV1newest0001', url: SAMPLE_VIDEO_PREFIX + 'BV1newest0001/', title: '最新视频B', duration: 300, publishedAtMs: 1765000000000, publishedAt: '2025-12-06T00:00:00.000Z' }
        ]
      };
    },
    fetchImpl: async url => {
      const bvid = String(url).match(/bvid=([^&]+)/)?.[1];
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 0, data: { title: '补全后的标题_' + bvid, duration: 480, pubdate: 1763500000 } })
      };
    }
  });
  t.after(() => monitor.stop());

  await monitor.loadCreatorVideos(SAMPLE_SPACE, { limit: 0, enrichMissing: false });
  const refreshed = await monitor.loadCreatorVideos(SAMPLE_SPACE, { limit: 15, enrichMissing: true });
  assert.deepEqual(refreshed.videos.map(v => v.id), ['BV1newest0001', 'BV1gvuEzyEHB', 'BV1c1GHzLE7x']);
  assert.equal(refreshed.videos[2].title, '补全后的标题_BV1c1GHzLE7x');
  assert.equal(refreshed.videos[2].duration, 480);
});

test('V5.3 UI and host provide standalone monitor nav tab, creator list, and video list download controls', () => {
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../ui/renderer.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../ui/monitor-v53.css'), 'utf8');
  const host = fs.readFileSync(path.join(__dirname, '../host/Program.cs'), 'utf8');
  for (const id of [
    'navMonitor', 'monitor', 'monitorControlCard', 'webMonitorEnabled',
    'webMonitorIntervalMinutes', 'webMonitorTaskType', 'newMonitorUrl',
    'addMonitorCreator', 'monitorCreatorList', 'monitorVideoPanel',
    'monitorSelectedAuthor', 'monitorVideoList', 'monitorVideoSearch', 'loadAllCreatorVideos',
    'batchDownloadOnly', 'batchDownloadTranscribe', 'batchDownloadTranscribeAi'
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(css, /#monitor input\[type="checkbox"\]/);
  assert.match(css, /content-visibility:\s*auto/);
  assert.match(js, /getMonitorVideos/);
  assert.match(js, /openCreatorVideos/);
  assert.match(host, /task:monitor-videos/);
});
