'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_MONITOR_VIDEO_LIMIT,
  sortVideosLatestFirst,
  fetchCreatorFeed,
  WebMonitor
} = require('../lib/web-monitor.cjs');
const { TaskQueue } = require('../lib/task-queue.cjs');
const { filterTasks } = require('../lib/interaction-policy.cjs');

const SPACE_URL = 'https://space.bilibili' + '.com/25876945';
const VIDEO_PREFIX = 'https://www.bilibili' + '.com/video/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v64-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('sortVideosLatestFirst puts newest videos first and places missing timestamps after dated ones', () => {
  const input = [
    { id: 'v_pinned_old', publishedAtMs: 1700000000000 },
    { id: 'v_no_ts_1', publishedAtMs: null },
    { id: 'v_newest', publishedAtMs: 1790000000000 },
    { id: 'v_mid', publishedAtMs: 1750000000000 },
    { id: 'v_no_ts_2', publishedAtMs: null }
  ];
  const sorted = sortVideosLatestFirst(input);
  assert.deepEqual(sorted.map(v => v.id), ['v_newest', 'v_mid', 'v_pinned_old', 'v_no_ts_1', 'v_no_ts_2']);
});

test('WebMonitor defaults to monitoring latest 20 videos, sorts latest first, and expands only on explicit load more', async t => {
  assert.equal(DEFAULT_MONITOR_VIDEO_LIMIT, 20);
  const dir = tempDir(t);
  const now = Date.parse('2026-12-14T10:00:00.000Z');
  const requestedLimits = [];

  const allVideos = Array.from({ length: 45 }, (_, i) => ({
    id: `BV1V64Test${String(i).padStart(2, '0')}`,
    url: `${VIDEO_PREFIX}BV1V64Test${String(i).padStart(2, '0')}/`,
    title: `视频_${i}`,
    duration: 300,
    // Intentionally put an old pinned video at index 0 to verify sorting
    publishedAtMs: i === 0 ? now - 90 * 86400000 : now - i * 3600000,
    publishedAt: new Date(i === 0 ? now - 90 * 86400000 : now - i * 3600000).toISOString()
  }));

  const enqueued = [];
  const monitor = new WebMonitor({
    queue: {
      tasks: [],
      enqueue(inputs, config) {
        enqueued.push({ inputs, config });
        return { taskIds: inputs.map((_, i) => `t_${i}`) };
      }
    },
    stateDir: dir,
    clock: () => now,
    fetchFeed: async (_url, { limit }) => {
      requestedLimits.push(limit);
      const sliced = limit > 0 ? allVideos.slice(0, limit) : allVideos;
      return { author: '极客湾Geekerwan', items: sliced };
    },
    getConfig: () => ({ webMonitorUrls: [SPACE_URL] })
  });
  t.after(() => monitor.stop());

  // Default checkNow only requests and keeps latest 20 videos, sorted newest first
  const st = await monitor.checkNow({ trigger: 'startup' });
  assert.equal(requestedLimits[0], 20);
  assert.equal(st.targets[0].videos.length, 20);
  assert.equal(st.targets[0].videos[0].id, 'BV1V64Test01');
  assert.equal(st.targets[0].videos.at(-1).id, 'BV1V64Test00');

  // Explicit "load more" (limit: 40) expands cache to 40
  const more = await monitor.loadCreatorVideos(SPACE_URL, { limit: 40, enrichMissing: false });
  assert.equal(requestedLimits[1], 40);
  assert.equal(more.videos.length, 40);
  assert.equal(more.videos[0].id, 'BV1V64Test01');
});

test('TaskQueue records author at creation from hints/metadata and filterTasks supports searching by author', async t => {
  const dir = tempDir(t);
  const q = new TaskQueue({
    rootDir: dir,
    stateDir: path.join(dir, 'state'),
    adapters: {
      metadata: async task => ({
        title: task.input.includes('BV1Manual0001') ? '手动视频标题' : '监控视频标题',
        sourceInfo: {
          platform: 'bilibili',
          author: task.input.includes('BV1Manual0001') ? '手动解析UP' : ''
        }
      }),
      download: async () => ({})
    }
  });
  t.after(() => q.close());

  // 1) Task created from monitor with monitorAuthorHints has author IMMEDIATELY at enqueue time
  const url1 = `${VIDEO_PREFIX}BV1MonAuth001/`;
  q.enqueue([{ input: url1, kind: 'url', type: 'download', mode: 'audio' }], {
    outputDir: dir,
    monitorAuthorHints: { [url1]: '极客湾Geekerwan' }
  });
  assert.equal(q.snapshot().tasks[0].author, '极客湾Geekerwan');

  // 2) Manual task gets author backfilled after metadata stage
  const url2 = `${VIDEO_PREFIX}BV1Manual0001/`;
  q.enqueue([{ input: url2, kind: 'url', type: 'download', mode: 'audio' }], { outputDir: dir });
  await q.whenIdle();
  const snap = q.snapshot();
  const manualTask = snap.tasks.find(x => x.source === url2);
  assert.equal(manualTask.author, '手动解析UP');

  // 3) filterTasks matches by author name
  const hits = filterTasks(snap.tasks, 'all', '极客湾');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, url1);
});

test('V6.4 UI wires remove confirmation dialog, load more button, latest-first sort, author badge, and smooth loading motion', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'ui/task-actions.css'), 'utf8');
  const monCss = fs.readFileSync(path.join(root, 'ui/monitor-v53.css'), 'utf8');

  assert.match(html, /id="monitorRemoveDialog"/);
  assert.match(html, /id="monitorRemoveConfirm"/);
  assert.match(html, /id="loadMoreCreatorVideos"/);
  assert.match(js, /openRemoveMonitorConfirm/);
  assert.match(js, /sortCreatorVideosLatestFirst/);
  assert.match(js, /monitorAuthorHints/);
  assert.match(js, /task-author-tag/);
  assert.match(js, /createSkeletonRows/);
  assert.match(js, /syncMonitorLoadingChrome/);
  assert.match(js, /is-newly-added/);
  assert.match(css, /\.task-author-tag/);
  assert.match(monCss, /@keyframes monitorShimmer/);
  assert.match(monCss, /@keyframes monitorRowEnter/);
  assert.match(monCss, /@keyframes monitorRowNewGlow/);
  assert.match(monCss, /prefers-reduced-motion/);
});

test('fetchCreatorFeed auto-resolves Bilibili single-video URL to creator space and paginates L2 dynamic feed', async () => {
  const singleVideoUrl = `${VIDEO_PREFIX}BV1APC7z2EzQ?trackid=web_pegasus_0`;
  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('/x/web-interface/view?bvid=BV1APC7z2EzQ')) {
      return { ok: true, json: async () => ({ code: 0, data: { owner: { mid: 12345678, name: '我在北京开电玩' } } }) };
    }
    if (u.includes('/x/polymer/web-dynamic/v1/feed/space')) {
      if (!u.includes('offset=')) {
        return {
          ok: true,
          json: async () => ({
            code: 0,
            data: {
              has_more: true,
              offset: 'page2_token',
              items: [
                { modules: { module_author: { name: '我在北京开电玩', pub_ts: 1797200000 }, module_dynamic: { major: { archive: { bvid: 'BV1APC7z2EzQ', title: '视频1', duration_text: '05:20', cover: '' } } } } },
                { modules: { module_author: { name: '我在北京开电玩', pub_ts: 1797100000 }, module_dynamic: { major: { archive: { bvid: 'BV1Page100002', title: '视频2', duration_text: '06:10', cover: '' } } } } }
              ]
            }
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            has_more: false,
            offset: '',
            items: [
              { modules: { module_author: { name: '我在北京开电玩', pub_ts: 1797000000 }, module_dynamic: { major: { archive: { bvid: 'BV1Page200003', title: '视频3', duration_text: '08:00', cover: '' } } } } }
            ]
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const feed = await fetchCreatorFeed(singleVideoUrl, {
    limit: 20,
    fetchImpl,
    runYtDlp: async () => { throw new Error('skip yt-dlp'); }
  });
  assert.equal(feed.author, '我在北京开电玩');
  assert.equal(feed.resolvedUrl, 'https://space.bilibili' + '.com/12345678');
  assert.deepEqual(feed.items.map(v => v.id), ['BV1APC7z2EzQ', 'BV1Page100002', 'BV1Page200003']);
});
