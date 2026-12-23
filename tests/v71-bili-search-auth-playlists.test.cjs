'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BilibiliAuthSearch, stripHtmlTags, buildNetscapeCookieText } = require('../lib/bilibili-auth-search.cjs');
const { MusicLibrary } = require('../lib/music-library.cjs');
const qrMini = require('../ui/qr-mini.js');

const VIDEO_PREFIX = 'https://www.bilibili' + '.com/video/';
const WBI_IMG_PREFIX = 'https://i0.hdslb' + '.com/bfs/wbi/';
const QR_LOGIN_URL = 'https://passport.bilibili' + '.com/h5-app/passport/login/scan?navhide=1&qrcode_key=abc123xyz';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v71-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('BilibiliAuthSearch supports QR login persistence, Netscape cookies, logout, and WBI song search', async t => {
  const dir = tempDir(t);
  let lastSearchHeaders = null;

  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/qrcode/generate')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: { url: QR_LOGIN_URL, qrcode_key: 'abc123xyz' }
        })
      };
    }
    if (u.includes('/qrcode/poll')) {
      return {
        ok: true,
        headers: {
          getSetCookie: () => [
            'SESSDATA=test_sess_val; Path=/; HttpOnly',
            'bili_jct=test_jct_val; Path=/',
            'DedeUserID=998877; Path=/'
          ]
        },
        json: async () => ({ code: 0, data: { code: 0, message: '' } })
      };
    }
    if (u.includes('/x/frontend/finger/spi')) {
      return { ok: true, json: async () => ({ code: 0, data: { b_3: 'B3GUEST', b_4: 'B4GUEST' } }) };
    }
    if (u.includes('/x/web-interface/nav')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            isLogin: true,
            uname: '测试乐迷',
            mid: 998877,
            vipStatus: 1,
            wbi_img: {
              img_url: `${WBI_IMG_PREFIX}7cd084941338484aae1ad9425b84077c.png`,
              sub_url: `${WBI_IMG_PREFIX}4932caff0ff746eab6f01bf08b70ac45.png`
            }
          }
        })
      };
    }
    if (u.includes('/x/web-interface/wbi/search/type')) {
      lastSearchHeaders = opts.headers;
      assert.match(u, /w_rid=[0-9a-f]{32}/);
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            numPages: 3,
            numResults: 55,
            result: [
              {
                bvid: 'BV1SongTest01',
                title: '<em class="keyword">夜曲</em> 周杰伦 无损现场',
                author: '音乐搬运君',
                pic: '//example.test/yq.jpg',
                duration: '4:12',
                play: 128000,
                pubdate: 1790000000
              }
            ]
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const auth = new BilibiliAuthSearch({ stateDir: dir, fetchImpl: mockFetch });
  assert.equal(auth.status().loggedIn, false);

  const qr = await auth.createLoginQr();
  assert.equal(qr.qrcodeKey, 'abc123xyz');

  // Verify lightweight QR encoder produces a valid square matrix for the Bilibili login URL
  const mat = qrMini.encodeMatrix(qr.url);
  assert.ok(mat.size >= 29 && mat.size <= 57);
  assert.equal(mat.modules.length, mat.size);

  const polled = await auth.pollLoginQr(qr.qrcodeKey);
  assert.equal(polled.status, 'confirmed');
  assert.equal(polled.auth.loggedIn, true);
  assert.equal(polled.auth.uname, '测试乐迷');
  assert.equal(polled.auth.vipLabel, '大会员');

  // Temp Netscape cookie export contains SESSDATA
  const ckFile = auth.writeTempCookieFile();
  t.after(() => { try { fs.unlinkSync(ckFile); } catch {} });
  const ckText = fs.readFileSync(ckFile, 'utf8');
  assert.match(ckText, /\.bilibili\.com\tTRUE\t\/\tFALSE\t\d+\tSESSDATA\ttest_sess_val/);

  // Song search attaches logged-in cookie & strips <em> tags
  const search = await auth.searchVideos('夜曲', { page: 1, order: 'click' });
  assert.match(String(lastSearchHeaders?.Cookie || ''), /SESSDATA=test_sess_val/);
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].title, '夜曲 周杰伦 无损现场');
  assert.equal(search.items[0].duration, 252);
  assert.equal(search.items[0].cover, 'https://example.test/yq.jpg');

  // Logout clears credentials
  const afterLogout = auth.logout();
  assert.equal(afterLogout.loggedIn, false);
  assert.equal(stripHtmlTags('<em>Hi</em> &amp; Bye'), 'Hi & Bye');
  assert.match(buildNetscapeCookieText({ SESSDATA: 'x' }), /SESSDATA\tx/);
});

test('MusicLibrary manages multiple custom playlists without duplicating files and cleans up on track delete', async t => {
  const dir = tempDir(t);
  let capturedCookieArg = '';
  const fakeAuth = {
    writeTempCookieFile: () => {
      const f = path.join(dir, 'temp-ck.txt');
      fs.writeFileSync(f, '# Netscape\n');
      return f;
    }
  };
  const lib = new MusicLibrary({
    rootDir: dir,
    stateDir: path.join(dir, 'state'),
    getConfig: () => ({ outputDir: path.join(dir, 'out') }),
    biliAuth: fakeAuth,
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    resolveMetadata: async url => ({ title: '测试歌曲', sourceInfo: { platform: 'bilibili', url, author: 'UP' } }),
    runYtDlp: async (_cmd, args) => {
      const ckIdx = args.indexOf('--cookies');
      if (ckIdx >= 0) capturedCookieArg = args[ckIdx + 1];
      const flacPath = args[args.indexOf('-o') + 1].replace('%(ext)s', 'flac');
      fs.writeFileSync(flacPath, 'fLaC');
      return { stdout: '', stderr: '' };
    }
  });
  t.after(() => lib.close());

  const { playlist: pl1 } = lib.createPlaylist('游戏原声');
  const { playlist: pl2 } = lib.createPlaylist('深夜轻听');
  assert.equal(lib.status().playlists.length, 2);

  // Adding track with playlistId puts it in both total library and target playlist
  const added = await lib.addLinksAsync(`${VIDEO_PREFIX}BV1PlTest0001/`, { playlistId: pl1.id });
  const trackId = added.state.tracks[0].id;
  assert.deepEqual(added.state.playlists.find(p => p.id === pl1.id).trackIds, [trackId]);

  // Wait briefly for download to pass --cookies and clean up temp file
  await new Promise(r => setTimeout(r, 80));
  assert.ok(capturedCookieArg.endsWith('temp-ck.txt'));
  assert.equal(fs.existsSync(capturedCookieArg), false);

  // Assign same track into second playlist, rename playlist, remove from pl1 only
  lib.addTrackToPlaylist(pl2.id, trackId);
  lib.renamePlaylist(pl2.id, '睡前精选');
  assert.equal(lib.status().playlists.find(p => p.id === pl2.id).name, '睡前精选');
  assert.deepEqual(lib.status().playlists.find(p => p.id === pl2.id).trackIds, [trackId]);

  lib.removeTrackFromPlaylist(pl1.id, trackId);
  assert.deepEqual(lib.status().playlists.find(p => p.id === pl1.id).trackIds, []);
  assert.equal(lib.status().tracks.length, 1);

  // Deleting playlist keeps track in total library
  lib.deletePlaylist(pl2.id);
  assert.equal(lib.status().playlists.length, 1);
  assert.equal(lib.status().tracks.length, 1);

  // Removing track from library cleans up any remaining playlist references
  lib.addTrackToPlaylist(pl1.id, trackId);
  lib.remove(trackId);
  assert.equal(lib.status().tracks.length, 0);
  assert.deepEqual(lib.status().playlists.find(p => p.id === pl1.id).trackIds, []);
});

test('V7.1 host, queue-service and UI wire Bilibili search, QR login dialog, and multi-playlist controls', () => {
  const root = path.resolve(__dirname, '..');
  const host = fs.readFileSync(path.join(root, 'host/Program.cs'), 'utf8');
  const svc = fs.readFileSync(path.join(root, 'queue-service.cjs'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'ui/music-ui.js'), 'utf8');

  assert.match(host, /searchBiliMusic:/);
  assert.match(host, /createBiliQr:/);
  assert.match(host, /createMusicPlaylist:/);
  assert.match(svc, /music:search/);
  assert.match(svc, /music:bili-qr-create/);
  assert.match(svc, /music:playlist-create/);
  assert.match(html, /id="musicBiliSearchInput"/);
  assert.match(html, /id="biliLoginDialog"/);
  assert.match(html, /id="musicPlaylistBar"/);
  assert.match(html, /id="musicPlaylistDialog"/);
  assert.match(html, /<script src="qr-mini\.js"><\/script>/);
  assert.match(js, /startBiliQrFlow/);
  assert.match(js, /runBiliSearch/);
  assert.match(js, /music-action-playlists/);
});
