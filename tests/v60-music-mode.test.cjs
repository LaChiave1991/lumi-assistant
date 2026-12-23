'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  MUSIC_VIRTUAL_HOST,
  normalizeMusicUrl,
  parseMusicLinks,
  canonicalTrackKey,
  extractSmartSongTitle,
  pickSmartTrackTitle,
  buildLosslessYtDlpArgs,
  MusicLibrary
} = require('../lib/music-library.cjs');

const BILI_PREFIX = 'https://www.bilibili' + '.com/video/';
const XYZ_PREFIX = 'https://www.xiaoyuzhoufm' + '.com/episode/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v60-music-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('music URL parser normalizes Bilibili BV/URLs and Xiaoyuzhou episodes, stripping tracking params', () => {
  assert.equal(normalizeMusicUrl('BV16YCEzyEp7'), BILI_PREFIX + 'BV16YCEzyEp7/');
  assert.equal(
    normalizeMusicUrl(BILI_PREFIX + 'BV16YCEzyEp7/?spm_id_from=333.999&p=2&vd_source=abc'),
    BILI_PREFIX + 'BV16YCEzyEp7?p=2'
  );
  assert.equal(
    normalizeMusicUrl(XYZ_PREFIX + '6710aaaa0d2f24f289787001////'),
    XYZ_PREFIX + '6710aaaa0d2f24f289787001'
  );
  const parsed = parseMusicLinks(`${BILI_PREFIX}BV16YCEzyEp7/\n${XYZ_PREFIX}6710aaaa0d2f24f289787001///`);
  assert.equal(parsed.length, 2);
  assert.equal(canonicalTrackKey(BILI_PREFIX + 'BV16YCEzyEp7/?p=2'), 'bili:BV16YCEzyEp7:p2');
  assert.equal(canonicalTrackKey(XYZ_PREFIX + '6710aaaa0d2f24f289787001'), 'xyz:6710aaaa0d2f24f289787001');
});

test('buildLosslessYtDlpArgs requests bestaudio and lossless FLAC output with metadata', () => {
  const biliArgs = buildLosslessYtDlpArgs(BILI_PREFIX + 'BV16YCEzyEp7/', 'C:\\out\\song.%(ext)s', { platform: 'bilibili' });
  assert.ok(biliArgs.includes('-f'));
  assert.ok(biliArgs.includes('bestaudio/best'));
  assert.ok(biliArgs.includes('--audio-format'));
  assert.ok(biliArgs.includes('flac'));
  assert.ok(biliArgs.includes('--audio-quality'));
  assert.ok(biliArgs.includes('0'));
  assert.ok(biliArgs.includes('--embed-metadata'));
  assert.ok(biliArgs.includes('--http-chunk-size'));

  const xyzArgs = buildLosslessYtDlpArgs('https://example.test/audio.m4a', 'C:\\out\\ep.%(ext)s', { platform: 'xiaoyuzhou' });
  assert.ok(xyzArgs.includes('flac'));
  assert.equal(xyzArgs.at(-1), 'https://example.test/audio.m4a');
});

test('MusicLibrary downloads lossless FLAC to outputDir/LumiMusic, deduplicates, reorders, and removes files', async t => {
  const root = tempDir(t);
  const outDir = path.join(root, 'output');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(outDir, { recursive: true });

  const dlCalls = [];
  const lib = new MusicLibrary({
    rootDir: root,
    stateDir,
    getConfig: () => ({ outputDir: outDir }),
    resolveMetadata: async url => {
      if (String(url).includes('BV16YCEzyEp7')) {
        return {
          title: 'B站无损测试曲',
          sourceInfo: { platform: 'bilibili', author: '测试UP', url: BILI_PREFIX + 'BV16YCEzyEp7' }
        };
      }
      return {
        title: '小宇宙播客测试单集',
        sourceInfo: { platform: 'xiaoyuzhou', author: '测试播客', url: XYZ_PREFIX + '6710aaaa0d2f24f289787001', mediaUrl: 'https://example.test/ep.m4a' }
      };
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: 0, data: { pic: 'http://example.test/cover.jpg' } }),
      text: async () => '<html><head><meta property="og:title" content="小宇宙播客测试单集"><meta property="og:image" content="http://example.test/xyz.jpg"></head></html>'
    }),
    runYtDlp: async (cmd, args, { onProgress }) => {
      dlCalls.push({ cmd, args });
      onProgress?.(45);
      const outTpl = args[args.indexOf('-o') + 1];
      const flacPath = outTpl.replace('%(ext)s', 'flac');
      fs.writeFileSync(flacPath, 'fLaC-fake-lossless-bytes');
      onProgress?.(100);
      return { stdout: '', stderr: '' };
    }
  });
  t.after(() => lib.close());

  const res = lib.addLinks(`${BILI_PREFIX}BV16YCEzyEp7/\n${XYZ_PREFIX}6710aaaa0d2f24f289787001`);
  assert.equal(res.addedCount, 2);

  // Wait for both background downloads to finish
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const st = lib.status();
    if (st.counts.ready === 2) break;
    await new Promise(r => setTimeout(r, 30));
  }

  const readyState = lib.status();
  assert.equal(readyState.musicDir, path.join(outDir, 'LumiMusic'));
  assert.equal(readyState.counts.ready, 2);
  assert.equal(dlCalls.length, 2);
  for (const track of readyState.tracks) {
    assert.equal(track.format, 'FLAC');
    assert.ok(track.filePath.startsWith(path.join(outDir, 'LumiMusic')));
    assert.ok(fs.existsSync(track.filePath));
    assert.ok(track.audioUrl.startsWith(MUSIC_VIRTUAL_HOST + '/'));
  }

  // Deduplication: adding the same Bilibili link again should skip it
  const dup = lib.addLinks(BILI_PREFIX + 'BV16YCEzyEp7/?spm_id_from=test');
  assert.equal(dup.addedCount, 0);
  assert.equal(dup.skippedCount, 1);

  // Reorder tracks
  const firstIdBefore = lib.status().tracks[0].id;
  const secondIdBefore = lib.status().tracks[1].id;
  lib.reorder(secondIdBefore, 'up');
  assert.equal(lib.status().tracks[0].id, secondIdBefore);
  assert.equal(lib.status().tracks[1].id, firstIdBefore);

  // Remove with deleteFile: true deletes local FLAC file
  const removedTrack = lib.status().tracks[0];
  lib.remove(removedTrack.id, { deleteFile: true });
  assert.equal(fs.existsSync(removedTrack.filePath), false);
  assert.equal(lib.status().counts.total, 1);
});

test('extractSmartSongTitle cleans noisy tags and pickSmartTrackTitle prefers multi-part child video title', () => {
  assert.equal(extractSmartSongTitle('【Hi-Res无损】《夜曲》周杰伦 官方MV 4K 60FPS'), '夜曲');
  assert.equal(extractSmartSongTitle('01. 晴天 (Live 纯享版).flac'), '晴天');
  assert.equal(extractSmartSongTitle('[无损音质] 稻香 - 动态歌词 - 建议戴耳机'), '稻香');

  const multiPart = pickSmartTrackTitle({
    title: '【全集】华语经典无损合集 100 首',
    sourceInfo: {
      platform: 'bilibili',
      pageCount: 20,
      part: 3,
      partTitle: '03. 《七里香》 (Hi-Res 无损).mp3',
      url: BILI_PREFIX + 'BV16YCEzyEp7?p=3'
    }
  }, BILI_PREFIX + 'BV16YCEzyEp7?p=3');
  assert.equal(multiPart.title, '七里香');
  assert.equal(multiPart.collectionTitle, '【全集】华语经典无损合集 100 首');

  const singlePart = pickSmartTrackTitle({
    title: '【4K】《花海》完整版',
    sourceInfo: {
      platform: 'bilibili',
      pageCount: 1,
      part: 1,
      partTitle: 'P1',
      url: BILI_PREFIX + 'BV16YCEzyEp7?p=1'
    }
  }, BILI_PREFIX + 'BV16YCEzyEp7');
  assert.equal(singlePart.title, '花海');
  assert.equal(singlePart.collectionTitle, '');
});

test('MusicLibrary.rename persists custom song titles without breaking playback path', async t => {
  const root = tempDir(t);
  const lib = new MusicLibrary({
    rootDir: root,
    stateDir: path.join(root, 'state'),
    getConfig: () => ({ outputDir: path.join(root, 'out') }),
    resolveMetadata: async () => ({
      title: '【合集】经典歌单',
      sourceInfo: { platform: 'bilibili', pageCount: 5, part: 2, partTitle: '02. 枫.flac', author: '音乐UP', url: BILI_PREFIX + 'BV16YCEzyEp7?p=2' }
    }),
    fetchImpl: async () => ({ ok: false, status: 404 }),
    runYtDlp: async (_cmd, args) => {
      const flacPath = args[args.indexOf('-o') + 1].replace('%(ext)s', 'flac');
      fs.writeFileSync(flacPath, 'fLaC');
      return { stdout: '', stderr: '' };
    }
  });
  t.after(() => lib.close());

  lib.addLinks(BILI_PREFIX + 'BV16YCEzyEp7?p=2');
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && lib.status().counts.ready < 1) {
    await new Promise(r => setTimeout(r, 25));
  }
  const track = lib.status().tracks[0];
  assert.equal(track.title, '枫');
  assert.equal(track.collectionTitle, '【合集】经典歌单');

  const oldPath = track.filePath;
  lib.rename(track.id, '枫 - 周杰伦');
  const renamed = lib.status().tracks[0];
  assert.equal(renamed.title, '枫 - 周杰伦');
  assert.equal(renamed.filePath, oldPath);
});

test('V6.0 host, UI and queue-service wire Music Mode tab, virtual host mapping, and audio seek controls', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'ui/music-v60.css'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8');
  const musicUi = fs.readFileSync(path.join(root, 'ui/music-ui.js'), 'utf8');
  const host = fs.readFileSync(path.join(root, 'host/Program.cs'), 'utf8');
  const bridge = fs.readFileSync(path.join(root, 'host/QueueBridge.cs'), 'utf8');
  const svc = fs.readFileSync(path.join(root, 'queue-service.cjs'), 'utf8');

  assert.match(html, /id="navMusic"/);
  assert.match(html, /id="music"/);
  assert.match(html, /id="musicPlayerBar"/);
  assert.match(html, /id="musicSeek"/);
  assert.match(html, /id="musicVolumeText"/);
  assert.match(html, /id="musicAudio"/);
  assert.match(css, /\.music-player-bar input\[type="range"\]/);
  assert.match(renderer, /'music'/);
  assert.match(renderer, /music-add/);
  assert.match(musicUi, /audio\.currentTime\s*=/);
  assert.match(musicUi, /renameMusicTrack/);
  assert.match(host, /SetVirtualHostNameToFolderMapping\("music\.lumi\.local"/);
  assert.match(host, /addMusicTracks/);
  assert.match(host, /renameMusicTrack/);
  assert.match(bridge, /channel\.StartsWith\("music:"/);
  assert.match(svc, /channel==='music:add'/);
  assert.match(svc, /channel==='music:rename'/);
});
