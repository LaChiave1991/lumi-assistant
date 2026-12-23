'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { NeteaseMusicClient, parseNeteaseUrl, extractNeteaseSongId } = require('../lib/netease-music.cjs');
const { MusicLibrary, measureIntegratedLufs } = require('../lib/music-library.cjs');

const NE_BASE = 'https://music.163' + '.com';
const NE_IMG_HOST = 'p1.music.126' + '.net';
const NE_STREAM_HOST = 'm8.music.126' + '.net';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v73-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('measureIntegratedLufs parses ffmpeg ebur128 output and computes clamped replayGainDb', async t => {
  const dir = tempDir(t);
  const dummyFlac = path.join(dir, 'sample.flac');
  fs.writeFileSync(dummyFlac, 'fLaC');

  const res = await measureIntegratedLufs(dummyFlac, {
    runProcess: async () => ({
      stdout: '',
      stderr: '[Parsed_ebur128_0 @ 0000] Summary:\n  Integrated loudness:\n    I:         -21.4 LUFS\n    Threshold: -31.8 LUFS\n'
    })
  });
  assert.ok(res);
  assert.equal(res.integratedLufs, -21.4);
  assert.equal(res.replayGainDb, 5.4);

  // Extreme loud track clamps at -10 dB
  const loud = await measureIntegratedLufs(dummyFlac, {
    runProcess: async () => ({
      stdout: '',
      stderr: 'Integrated loudness:\n    I:         -3.2 LUFS\n'
    })
  });
  assert.equal(loud.replayGainDb, -10);
});

test('NeteaseMusicClient parses URLs, searches songs, persists cookie, and resolves direct FLAC/MP3 streams', async t => {
  const dir = tempDir(t);
  let lastCookieHeader = '';

  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    lastCookieHeader = String(opts?.headers?.Cookie || '');
    if (u.includes('/api/cloudsearch/pc')) {
      return {
        ok: true,
        json: async () => ({
          code: 200,
          result: {
            songCount: 42,
            songs: [
              {
                id: 186016,
                name: '晴天',
                ar: [{ name: '周杰伦' }],
                al: { name: '叶惠美', picUrl: `http://${NE_IMG_HOST}/cover.jpg` },
                dt: 269000,
                fee: 8,
                sq: { br: 999000 }
              }
            ]
          }
        })
      };
    }
    if (u.includes('/api/song/enhance/player/url/v1')) {
      return {
        ok: true,
        json: async () => ({
          code: 200,
          data: [
            { id: 186016, url: `http://${NE_STREAM_HOST}/stream.flac`, br: 999000, type: 'flac', size: 28000000, freeTrialInfo: null }
          ]
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  assert.equal(extractNeteaseSongId(`${NE_BASE}/#/song?id=186016`), '186016');
  assert.deepEqual(parseNeteaseUrl(`${NE_BASE}/playlist?id=987654`), {
    kind: 'playlist',
    id: '987654',
    canonicalUrl: `${NE_BASE}/playlist?id=987654`
  });

  const client = new NeteaseMusicClient({ stateDir: dir, fetchImpl: mockFetch });
  assert.equal(client.status().configured, false);

  client.setCookie('tok_12345678901234567890');
  assert.equal(client.status().configured, true);
  assert.equal(client.status().hasMusicU, true);

  const search = await client.searchSongs('晴天', { page: 1, pageSize: 20 });
  assert.match(lastCookieHeader, /MUSIC_U=tok_12345678901234567890/);
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].title, '晴天');
  assert.equal(search.items[0].author, '周杰伦');
  assert.equal(search.items[0].qualityLabel, '无损 FLAC');
  assert.equal(search.items[0].cover, `https://${NE_IMG_HOST}/cover.jpg`);

  const stream = await client.resolveAudioStream('186016');
  assert.ok(stream);
  assert.equal(stream.url, `https://${NE_STREAM_HOST}/stream.flac`);
  assert.equal(stream.type, 'flac');

  client.logout();
  assert.equal(client.status().configured, false);
});

test('MusicLibrary downloads Netease song, converts to local FLAC via ffmpeg, and records replayGainDb', async t => {
  const dir = tempDir(t);
  const neteaseClient = {
    getSongDetail: async id => ({
      id,
      songId: id,
      platform: 'netease',
      url: `${NE_BASE}/song?id=${id}`,
      title: '稻香',
      author: '周杰伦',
      cover: 'https://example.test/dx.jpg',
      duration: 223
    }),
    resolveAudioStream: async () => ({
      url: 'https://cdn.example.test/daoxiang.mp3',
      br: 320000,
      type: 'mp3',
      size: 1024
    })
  };

  const mockFetch = async url => {
    if (String(url).includes('cdn.example.test/daoxiang.mp3')) {
      return {
        ok: true,
        arrayBuffer: async () => Uint8Array.from([0x49, 0x44, 0x33, 0x03]).buffer
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const lib = new MusicLibrary({
    rootDir: dir,
    stateDir: path.join(dir, 'state'),
    getConfig: () => ({ outputDir: path.join(dir, 'out') }),
    fetchImpl: mockFetch,
    neteaseClient,
    runProcess: async (_cmd, args) => {
      if (args.includes('ebur128=peak=true')) {
        return { stdout: '', stderr: 'Integrated loudness:\n    I:         -18.5 LUFS\n' };
      }
      const outFlac = args[args.length - 1];
      fs.writeFileSync(outFlac, 'fLaC_CONVERTED');
      return { stdout: '', stderr: '' };
    }
  });
  t.after(() => lib.close());

  await lib.addLinksAsync(`${NE_BASE}/#/song?id=185811`);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && lib.status().counts.ready < 1) {
    await new Promise(r => setTimeout(r, 25));
  }
  const track = lib.status().tracks[0];
  assert.equal(track.status, 'ready');
  assert.equal(track.platform, 'netease');
  assert.equal(track.title, '稻香');
  assert.equal(track.author, '周杰伦');
  assert.equal(track.format, 'FLAC');
  assert.equal(track.integratedLufs, -18.5);
  assert.equal(track.replayGainDb, 2.5);
  assert.equal(fs.readFileSync(track.filePath, 'utf8'), 'fLaC_CONVERTED');
});

test('V7.3 host, queue-service and UI wire Netease search, cookie dialog, and static loudness lock', () => {
  const root = path.resolve(__dirname, '..');
  const host = fs.readFileSync(path.join(root, 'host/Program.cs'), 'utf8');
  const svc = fs.readFileSync(path.join(root, 'queue-service.cjs'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const musicUi = fs.readFileSync(path.join(root, 'ui/music-ui.js'), 'utf8');

  assert.match(host, /searchNeteaseMusic:/);
  assert.match(host, /setNeteaseCookie:/);
  assert.match(svc, /music:netease-search/);
  assert.match(svc, /music:netease-set-cookie/);
  assert.match(html, /id="musicSearchSource"/);
  assert.match(html, /value="netease"/);
  assert.match(html, /id="neteaseCookieDialog"/);
  assert.match(musicUi, /setTrackLoudness/);
});
