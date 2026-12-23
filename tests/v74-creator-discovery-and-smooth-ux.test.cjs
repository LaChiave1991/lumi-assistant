'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  RECOMMENDATION_CATEGORIES,
  CURATED_CREATORS,
  getRecommendations,
  searchBilibiliCreators,
  discoverCreators,
  resolveCreatorInput
} = require('../lib/creator-discovery.cjs');
const { parseXiaoyuzhouEpisodeHtml } = require('../lib/xiaoyuzhou.cjs');
const { fetchCreatorFeed } = require('../lib/web-monitor.cjs');
const { createService } = require('../queue-service.cjs');

test('curated recommendations cover both Bilibili and Xiaoyuzhou across hot domains with valid canonical URLs', () => {
  assert.ok(RECOMMENDATION_CATEGORIES.length >= 6);
  const biliCount = CURATED_CREATORS.filter(c => c.platform === 'bilibili').length;
  const xyzCount = CURATED_CREATORS.filter(c => c.platform === 'xiaoyuzhou').length;
  assert.ok(biliCount >= 20, `expected >= 20 Bilibili creators, got ${biliCount}`);
  assert.ok(xyzCount >= 20, `expected >= 20 Xiaoyuzhou podcasts, got ${xyzCount}`);

  const seenUrls = new Set();
  for (const item of CURATED_CREATORS) {
    assert.ok(item.id && item.name && item.url && item.tagline, `incomplete item: ${JSON.stringify(item)}`);
    assert.ok(!seenUrls.has(item.url), `duplicate url: ${item.url}`);
    seenUrls.add(item.url);
    if (item.platform === 'bilibili') {
      assert.match(item.url, /^https:\/\/space\.bilibili\.com\/\d+$/);
    } else if (item.platform === 'github') {
      assert.match(item.url, /^https:\/\/github\.com\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)?$/);
    } else if (item.platform === 'x') {
      assert.match(item.url, /^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}$/);
    } else {
      assert.match(item.url, /^https:\/\/www\.xiaoyuzhoufm\.com\/podcast\/[0-9a-f]{24}$/i);
    }
  }

  const tech = getRecommendations({
    platform: 'all',
    category: 'tech-ai',
    watchedUrls: ['25876945', 'https://www.xiaoyuzhoufm.com/podcast/60502e253c92d4f62c2a9577/']
  });
  assert.ok(tech.items.length >= 6);
  assert.ok(tech.items.some(i => i.platform === 'bilibili'));
  assert.ok(tech.items.some(i => i.platform === 'xiaoyuzhou'));
  assert.equal(tech.items.find(i => i.url === 'https://space.bilibili.com/25876945')?.alreadyWatched, true);
  assert.equal(tech.items.find(i => i.url === 'https://www.xiaoyuzhoufm.com/podcast/60502e253c92d4f62c2a9577')?.alreadyWatched, true);
  assert.equal(tech.categories.find(c => c.id === 'tech-ai')?.count, tech.items.length);

  const xyzOnly = getRecommendations({ platform: 'xiaoyuzhou', category: 'business-finance' });
  assert.ok(xyzOnly.items.length >= 5);
  assert.ok(xyzOnly.items.every(i => i.platform === 'xiaoyuzhou'));
});

test('searchBilibiliCreators and discoverCreators merge curated and live WBI search results with dedup and fallback', async () => {
  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('/x/frontend/finger/spi')) {
      return { ok: true, json: async () => ({ code: 0, data: { b_3: 'B3', b_4: 'B4' } }) };
    }
    if (u.includes('/x/web-interface/nav')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
            }
          }
        })
      };
    }
    if (u.includes('search_type=bili_user')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            result: [
              { mid: 25876945, uname: '<em class="keyword">极客</em>湾Geekerwan', usign: '硬核数码', fans: 5710000, videos: 310, upic: '//i0.hdslb.com/a.jpg' },
              { mid: 99887766, uname: 'AI <em class="keyword">极客</em>实验室', usign: '大模型与工程实践', fans: 128000, videos: 45, upic: 'http://i0.hdslb.com/b.jpg' }
            ]
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const live = await searchBilibiliCreators('极客', {
    fetchImpl,
    watchedUrls: ['https://space.bilibili.com/25876945']
  });
  assert.equal(live.items.length, 2);
  assert.equal(live.items[0].name, '极客湾Geekerwan');
  assert.equal(live.items[0].alreadyWatched, true);
  assert.equal(live.items[1].url, 'https://space.bilibili.com/99887766');
  assert.equal(live.items[1].avatar, 'https://i0.hdslb.com/b.jpg');

  const discovered = await discoverCreators('极客', {
    platform: 'all',
    fetchImpl,
    watchedUrls: ['https://space.bilibili.com/25876945']
  });
  assert.equal(discovered.liveCount, 2);
  // Curated + live deduplicated on space.bilibili.com/25876945
  const geekerMatches = discovered.items.filter(i => i.url === 'https://space.bilibili.com/25876945');
  assert.equal(geekerMatches.length, 1);
  assert.ok(discovered.items.some(i => i.url === 'https://space.bilibili.com/99887766'));

  // Graceful fallback when live search is blocked
  const degraded = await discoverCreators('AI', {
    platform: 'all',
    fetchImpl: async () => ({ ok: false, status: 412, json: async () => ({}) })
  });
  assert.ok(degraded.items.length >= 2);
});

test('resolveCreatorInput and fetchCreatorFeed auto-resolve Bilibili single-video and Xiaoyuzhou episode URLs to creator homes', async () => {
  const sampleEpisodeHtml = `
    <html><head><title>单集测试 - 小宇宙</title></head><body>
    <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          episode: {
            eid: '671234567890abcdef123456',
            title: 'AI 时代深度对谈',
            duration: 3600,
            pubDate: '2026-12-12T08:00:00.000Z',
            podcast: { pid: '626b46ea9cbbf0451cf5a962', title: '张小珺Jùn｜商业访谈录' }
          }
        }
      }
    })}</script></body></html>`;

  const parsedEp = parseXiaoyuzhouEpisodeHtml(sampleEpisodeHtml, 'https://www.xiaoyuzhoufm.com/episode/671234567890abcdef123456');
  assert.equal(parsedEp.podcastId, '626b46ea9cbbf0451cf5a962');
  assert.equal(parsedEp.podcastUrl, 'https://www.xiaoyuzhoufm.com/podcast/626b46ea9cbbf0451cf5a962');

  const samplePodcastHtml = `
    <html><head><title>张小珺Jùn｜商业访谈录 - 小宇宙</title></head><body>
    <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          podcast: {
            pid: '626b46ea9cbbf0451cf5a962',
            title: '张小珺Jùn｜商业访谈录',
            episodes: [
              { eid: '671234567890abcdef123456', title: 'AI 时代深度对谈', duration: 3600, pubDate: '2026-12-12T08:00:00.000Z' }
            ]
          }
        }
      }
    })}</script></body></html>`;

  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('/x/web-interface/view?bvid=BV1Resolv001')) {
      return { ok: true, json: async () => ({ code: 0, data: { owner: { mid: 1567748478, name: '跟李沐学AI' } } }) };
    }
    if (u.includes('/episode/671234567890abcdef123456')) {
      return { ok: true, text: async () => sampleEpisodeHtml };
    }
    if (u.includes('/podcast/626b46ea9cbbf0451cf5a962')) {
      return { ok: true, text: async () => samplePodcastHtml };
    }
    return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  };

  const resolved = await resolveCreatorInput(
    '25876945\nhttps://www.bilibili.com/video/BV1Resolv001/\nhttps://www.xiaoyuzhoufm.com/episode/671234567890abcdef123456',
    { fetchImpl }
  );
  assert.equal(resolved.items.length, 3);
  assert.equal(resolved.items[0].url, 'https://space.bilibili.com/25876945');
  assert.equal(resolved.items[1].url, 'https://space.bilibili.com/1567748478');
  assert.equal(resolved.items[1].author, '跟李沐学AI');
  assert.equal(resolved.items[2].url, 'https://www.xiaoyuzhoufm.com/podcast/626b46ea9cbbf0451cf5a962');
  assert.equal(resolved.items[2].author, '张小珺Jùn｜商业访谈录');

  // fetchCreatorFeed also upgrades Xiaoyuzhou episode URL to podcast feed transparently
  const feed = await fetchCreatorFeed('https://www.xiaoyuzhoufm.com/episode/671234567890abcdef123456', { fetchImpl });
  assert.equal(feed.resolvedUrl, 'https://www.xiaoyuzhoufm.com/podcast/626b46ea9cbbf0451cf5a962');
  assert.equal(feed.author, '张小珺Jùn｜商业访谈录');
  assert.equal(feed.items.length, 1);
});

test('queue-service exposes V7.4 monitor recommendation, discover search, and resolver RPC channels', async () => {
  const mockMonitor = { status: () => ({ urls: ['https://space.bilibili.com/25876945'] }) };
  const mockQueue = { snapshot: () => ({ tasks: [], active: [], history: [] }) };
  const service = createService(mockQueue, __dirname, null, mockMonitor, null, null, null);

  const rec = await service('task:monitor-recommendations', { platform: 'all', category: 'tech-ai' });
  assert.ok(Array.isArray(rec.categories) && rec.categories.length >= 6);
  assert.equal(rec.items.find(i => i.url === 'https://space.bilibili.com/25876945')?.alreadyWatched, true);

  const resolved = await service('task:monitor-resolve-creator', { input: '946974' });
  assert.equal(resolved.items[0].url, 'https://space.bilibili.com/946974');

  const diag = await service('task:diagnostics', {});
  assert.equal(diag.version, '2.2');
});

test('V7.4 UI, smooth motion CSS, host bridge, and monitor workbench enhancements are wired cleanly', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const smoothCss = fs.readFileSync(path.join(root, 'ui/smooth-v74.css'), 'utf8');
  const monitorCss = fs.readFileSync(path.join(root, 'ui/monitor-v53.css'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8');
  const interactionJs = fs.readFileSync(path.join(root, 'ui/interaction-ui.js'), 'utf8');
  const programCs = fs.readFileSync(path.join(root, 'host/Program.cs'), 'utf8');

  assert.match(html, /smooth-v74\.css/);
  assert.match(html, /id="toggleMonitorDiscover"/);
  assert.match(html, /id="monitorDiscoverDrawer"/);
  assert.match(html, /id="discoverCategoryBar"/);
  assert.match(html, /id="discoverCreatorGrid"/);
  assert.match(html, /id="monitorPlatformFilter"/);
  assert.match(html, /data-filter="recent"/);
  assert.match(html, /id="clearSelectedCreatorVideos"/);

  assert.match(smoothCss, /@keyframes lumiPanelEnter/);
  assert.match(smoothCss, /@keyframes lumiDialogIn/);
  assert.match(smoothCss, /::-webkit-scrollbar-thumb/);
  assert.match(smoothCss, /prefers-reduced-motion/);

  assert.match(monitorCss, /\.discover-grid/);
  assert.match(monitorCss, /\.creator-card\.is-all-feed/);
  assert.match(monitorCss, /\.monitor-video-new-badge/);
  assert.match(monitorCss, /\.monitor-video-active-badge/);

  assert.match(rendererJs, /MONITOR_ALL_FEED_KEY/);
  assert.match(rendererJs, /getAggregatedAllMonitorVideos/);
  assert.match(rendererJs, /computeMonitorTaskSignature/);
  assert.match(rendererJs, /loadDiscoverRecommendations/);
  assert.match(rendererJs, /runDiscoverSearch/);
  assert.match(rendererJs, /resolveMonitorCreator/);
  assert.match(interactionJs, /taskSearchTimer/);

  assert.match(programCs, /getMonitorRecommendations/);
  assert.match(programCs, /searchDiscoverCreators/);
  assert.match(programCs, /resolveMonitorCreator/);
});
