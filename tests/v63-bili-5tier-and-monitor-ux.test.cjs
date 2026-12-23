'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  normalizeWatchUrl,
  extractBiliMid,
  getWbiMixinKey,
  signWbiParams,
  parseBiliDurationText,
  fetchCreatorFeed
} = require('../lib/web-monitor.cjs');

const SPACE_URL = 'https://space.bilibili' + '.com/25876945';
const VIDEO_PREFIX = 'https://www.bilibili' + '.com/video/';
const WBI_IMG_PREFIX = 'https://i0.hdslb' + '.com/bfs/wbi/';

test('normalizeWatchUrl supports pure numeric Bilibili UID and strips /video and tracking params', () => {
  assert.equal(normalizeWatchUrl('25876945'), SPACE_URL);
  assert.equal(normalizeWatchUrl(`${SPACE_URL}/video?spm_id_from=333.337.0.0&from=search`), SPACE_URL);
  assert.equal(normalizeWatchUrl(`${SPACE_URL}/dynamic?vd_source=abc`), SPACE_URL);
  assert.equal(extractBiliMid(SPACE_URL), '25876945');
});

test('WBI signing and duration parser produce deterministic valid values', () => {
  const mixin = getWbiMixinKey(
    '7cd084941338484aae1ad9425b84077c',
    '4932caff0ff746eab6f01bf08b70ac45'
  );
  assert.equal(mixin.length, 32);
  const signed = signWbiParams({ mid: '25876945', ps: 20, pn: 1 }, mixin, 1700000000);
  assert.match(signed, /mid=25876945/);
  assert.match(signed, /wts=1700000000/);
  assert.match(signed, /&w_rid=[0-9a-f]{32}$/);
  assert.equal(parseBiliDurationText('12:34'), 754);
  assert.equal(parseBiliDurationText('1:02:03'), 3723);
  assert.equal(parseBiliDurationText(420), 420);
});

test('fetchCreatorFeed L1 WBI API succeeds directly without invoking yt-dlp', async () => {
  let ytCalled = false;
  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('/x/frontend/finger/spi')) {
      return { ok: true, json: async () => ({ code: 0, data: { b_3: 'B3TEST', b_4: 'B4TEST' } }) };
    }
    if (u.includes('/x/web-interface/nav')) {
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
      assert.match(u, /w_rid=[0-9a-f]{32}/);
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            list: {
              vlist: [
                {
                  bvid: 'BV1Geeker0001',
                  title: '极客湾最新芯片评测',
                  author: '极客湾Geekerwan',
                  length: '18:20',
                  created: 1797200000,
                  pic: 'http://example.test/c1.jpg'
                }
              ]
            }
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const feed = await fetchCreatorFeed(SPACE_URL, {
    fetchImpl,
    runYtDlp: async () => { ytCalled = true; throw new Error('should not call'); }
  });
  assert.equal(ytCalled, false);
  assert.equal(feed.author, '极客湾Geekerwan');
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0].id, 'BV1Geeker0001');
  assert.equal(feed.items[0].duration, 1100);
  assert.equal(feed.items[0].cover, 'https://example.test/c1.jpg');
});

test('fetchCreatorFeed cascades L1 -> L2 dynamic -> L3 yt-dlp -> L4 fallback -> L5 browser and never fakes empty success', async () => {
  // Case A: L1 blocked (-352), L2 dynamic feed succeeds
  const feedL2 = await fetchCreatorFeed(SPACE_URL, {
    fetchImpl: async url => {
      const u = String(url);
      if (u.includes('/x/web-interface/nav')) {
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
        return { ok: true, json: async () => ({ code: -352, message: '风控校验失败' }) };
      }
      if (u.includes('/x/polymer/web-dynamic/v1/feed/space')) {
        return {
          ok: true,
          json: async () => ({
            code: 0,
            data: {
              items: [{
                modules: {
                  module_author: { name: '极客湾Geekerwan', pub_ts: 1797205000 },
                  module_dynamic: {
                    major: {
                      archive: {
                        bvid: 'BV1Dyn000002',
                        title: '动态流兜底视频',
                        duration_text: '10:05',
                        cover: 'https://example.test/dyn.jpg'
                      }
                    }
                  }
                }
              }]
            }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    runYtDlp: async () => { throw new Error('yt-dlp failed'); }
  });
  assert.equal(feedL2.author, '极客湾Geekerwan');
  assert.equal(feedL2.items[0].id, 'BV1Dyn000002');
  assert.equal(feedL2.items[0].duration, 605);

  // Case B: L1-L4 all fail, L5 browser fallback succeeds
  const feedL5 = await fetchCreatorFeed(SPACE_URL, {
    fetchImpl: async () => ({ ok: false, status: 412, json: async () => ({}) }),
    runYtDlp: async () => { throw new Error('yt-dlp 412'); },
    fetchViaBrowser: async () => ({
      author: '极客湾Geekerwan的个人空间',
      items: [{ id: 'BV1Brw000005', url: `${VIDEO_PREFIX}BV1Brw000005/`, title: '浏览器兜底视频', duration: 300, publishedAtMs: 1797210000000, publishedAt: '2026-12-14T00:00:00.000Z' }]
    })
  });
  assert.equal(feedL5.author, '极客湾Geekerwan');
  assert.equal(feedL5.items[0].id, 'BV1Brw000005');

  // Case C: All 5 tiers return empty -> MUST reject instead of faking empty success
  await assert.rejects(
    () => fetchCreatorFeed(SPACE_URL, {
      fetchImpl: async () => ({ ok: false, status: 412, json: async () => ({}) }),
      runYtDlp: async () => { throw new Error('yt-dlp 412'); },
      fetchViaBrowser: async () => ({ author: '', items: [], error: 'browser-blocked' })
    }),
    /5 级链路均未获取到视频/
  );
});

test('V6.3 Monitor Workbench UI wires split-pane layout, collapsible settings, creator search, status filter, and retry button', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'ui/monitor-v53.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8');

  assert.match(html, /id="toggleMonitorSettings"/);
  assert.match(html, /id="monitorSettingsDrawer"/);
  assert.match(html, /id="monitorCreatorSearch"/);
  assert.match(html, /id="openCreatorHome"/);
  assert.match(html, /class="monitor-workspace"/);
  assert.match(html, /class="monitor-status-tab"/);
  assert.match(css, /\.monitor-workspace/);
  assert.match(js, /normalizeMonitorInputUrl/);
  assert.match(js, /monitor-retry-load/);
  assert.match(js, /monitorVideoStatusFilter/);
});
