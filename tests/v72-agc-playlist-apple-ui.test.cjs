'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dsp = require('../ui/music-dsp.js');
const { MusicLibrary } = require('../lib/music-library.cjs');

const VIDEO_PREFIX = 'https://www.bilibili' + '.com/video/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v72-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('computeCalibrationGain and setTrackLoudness lock constant gain cleanly while ignoring silence', () => {
  // Default state has autoLevel enabled and workbench collapsed for clean first impression
  const defaults = dsp.normalizeDspState();
  assert.equal(defaults.autoLevel, true);
  assert.equal(defaults.collapsed, true);

  // Silent / near-silent frames (< -48 dBFS) are ignored
  const silentRms = Math.pow(10, -58 / 20);
  assert.equal(dsp.computeCalibrationGain([silentRms, silentRms]), 0);

  // Quiet track (-20 dBFS RMS -> desired +4 dB) computes a single locked offset
  const quietRms = Math.pow(10, -20 / 20);
  const gainDb = dsp.computeCalibrationGain([silentRms, quietRms, quietRms, quietRms]);
  assert.ok(Math.abs(gainDb - 4) < 0.1, `expected ~+4dB lock, got ${gainDb}`);

  // Known full-track LUFS replayGainDb locks immediately and stays constant
  dsp.setTrackLoudness(-3.5);
  assert.equal(dsp.getState().currentAgcDb, -3.5);
  assert.equal(dsp.getState().agcLocked, true);
  assert.equal(dsp.getState().agcLockMode, 'lufs');
});

test('MusicLibrary supports setTrackPlaylists, batch playlist operations, playlist-scoped reorder, and batch delete', async t => {
  const dir = tempDir(t);
  const lib = new MusicLibrary({
    rootDir: dir,
    stateDir: path.join(dir, 'state'),
    getConfig: () => ({ outputDir: path.join(dir, 'out') }),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    resolveMetadata: async url => ({ title: '曲目_' + url.slice(-5), sourceInfo: { platform: 'bilibili', url, author: 'UP' } }),
    runYtDlp: async (_cmd, args) => {
      const flacPath = args[args.indexOf('-o') + 1].replace('%(ext)s', 'flac');
      fs.writeFileSync(flacPath, 'fLaC');
      return { stdout: '', stderr: '' };
    }
  });
  t.after(() => lib.close());

  const { playlist: plA } = lib.createPlaylist('工作专注');
  const { playlist: plB } = lib.createPlaylist('运动燃脂');
  const { playlist: plC } = lib.createPlaylist('深夜轻听');

  await lib.addLinksAsync(`${VIDEO_PREFIX}BV1Track00001/\n${VIDEO_PREFIX}BV1Track00002/\n${VIDEO_PREFIX}BV1Track00003/`);
  const tracks = lib.status().tracks;
  assert.equal(tracks.length, 3);
  const [t1, t2, t3] = tracks.map(x => x.id);

  // Batch add t1, t2 into plA and plB
  lib.batchAddTracksToPlaylist(plA.id, [t1, t2]);
  lib.batchAddTracksToPlaylist(plB.id, [t1, t2, t3]);
  assert.deepEqual(lib.status().playlists.find(p => p.id === plA.id).trackIds, [t1, t2]);
  assert.deepEqual(lib.status().playlists.find(p => p.id === plB.id).trackIds, [t1, t2, t3]);

  // Reorder inside plB without changing global library order
  lib.reorder(t3, 'up', { playlistId: plB.id });
  assert.deepEqual(lib.status().playlists.find(p => p.id === plB.id).trackIds, [t1, t3, t2]);
  assert.deepEqual(lib.status().tracks.map(x => x.id), [t1, t2, t3]);

  // setTrackPlaylists atomically assigns t1 to [plA, plC] and removes from plB
  lib.setTrackPlaylists(t1, [plA.id, plC.id]);
  assert.equal(lib.status().playlists.find(p => p.id === plB.id).trackIds.includes(t1), false);
  assert.equal(lib.status().playlists.find(p => p.id === plC.id).trackIds.includes(t1), true);

  // Batch remove from plB keeps tracks in global library
  lib.batchRemoveTracksFromPlaylist(plB.id, [t2, t3]);
  assert.deepEqual(lib.status().playlists.find(p => p.id === plB.id).trackIds, []);
  assert.equal(lib.status().tracks.length, 3);

  // Batch delete t3 from global library cleans up all playlists
  lib.batchRemoveTracks([t3]);
  assert.equal(lib.status().tracks.length, 2);
});

test('V7.2 Apple-minimalist music UI wires two-column shell, collapsible drawers, AGC toggle, and playlist popover', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'ui/music-v60.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'ui/music-ui.js'), 'utf8');

  assert.match(html, /class="music-apple-shell"/);
  assert.match(html, /class="music-sidebar"/);
  assert.match(html, /class="music-stage"/);
  assert.match(html, /id="toggleMusicAddDrawer"/);
  assert.match(html, /id="musicDspAutoLevel"/);
  assert.match(html, /id="musicBatchBar"/);
  assert.match(html, /id="musicPlaylistPopover"/);
  assert.match(html, /id="musicPlaylistDeleteDialog"/);
  assert.match(css, /\.music-apple-shell/);
  assert.match(css, /\.music-playlist-popover/);
  assert.match(js, /openPlaylistPopover/);
  assert.match(js, /syncMusicBatchBar/);
  assert.match(js, /resetAutoLevel/);
});
