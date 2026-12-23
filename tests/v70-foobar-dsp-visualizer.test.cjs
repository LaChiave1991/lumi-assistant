'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dsp = require('../ui/music-dsp.js');

test('music-dsp exposes 10 standard Foobar EQ bands, 7 presets, and accurate dB-to-gain math', () => {
  assert.equal(dsp.EQ_BANDS.length, 10);
  assert.deepEqual(dsp.EQ_BANDS.map(b => b.freq), [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);
  assert.deepEqual(dsp.VIZ_MODES, ['spectrum', 'oscilloscope', 'mirror', 'vu']);
  for (const key of ['flat', 'bass', 'vocal', 'rock', 'electronic', 'classical', 'night']) {
    assert.ok(dsp.DSP_PRESETS[key], `missing preset ${key}`);
    assert.equal(dsp.DSP_PRESETS[key].gains.length, 10);
  }
  assert.ok(Math.abs(dsp.dbToGain(0) - 1) < 1e-9);
  assert.ok(Math.abs(dsp.dbToGain(6) - 1.9952623) < 1e-4);
  assert.ok(Math.abs(dsp.dbToGain(-6) - 0.5011872) < 1e-4);
});

test('normalizeDspState clamps out-of-range values and tracks active effect state cleanly', () => {
  const clean = dsp.normalizeDspState({
    preset: 'unknown',
    preamp: 99,
    reverb: 200,
    balance: -999,
    vizMode: 'invalid',
    gains: [50, -50, 'bad']
  });
  assert.equal(clean.preset, 'flat');
  assert.equal(clean.preamp, 12);
  assert.equal(clean.reverb, 60);
  assert.equal(clean.balance, -100);
  assert.equal(clean.vizMode, 'spectrum');
  assert.equal(clean.gains[0], 12);
  assert.equal(clean.gains[1], -12);
  assert.equal(clean.gains[2], 0);
  assert.equal(dsp.isEffectActive(clean), true);
  assert.equal(dsp.isEffectActive({ ...clean, bypass: true }), false);
  assert.equal(dsp.isEffectActive(dsp.normalizeDspState({ preset: 'flat' })), false);
});

test('V7.0 UI wires Foobar DSP workbench, visualizer canvas, crossorigin audio, and player shortcut', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'ui/music-v60.css'), 'utf8');
  const musicUi = fs.readFileSync(path.join(root, 'ui/music-ui.js'), 'utf8');

  assert.match(html, /id="musicFoobarCard"/);
  assert.match(html, /id="musicVisualizerCanvas"/);
  assert.match(html, /id="musicEqBands"/);
  assert.match(html, /id="musicDspPreset"/);
  assert.match(html, /id="musicDspBypass"/);
  assert.match(html, /id="musicDspLimiter"/);
  assert.match(html, /id="musicDspShortcut"/);
  assert.match(html, /<audio[^>]*crossorigin="anonymous"[^>]*id="musicAudio"/);
  assert.match(html, /<script src="music-dsp\.js"><\/script>/);
  assert.match(css, /\.music-foobar-card/);
  assert.match(css, /\.music-eq-grid/);
  assert.match(musicUi, /LumiMusicDsp/);
});
