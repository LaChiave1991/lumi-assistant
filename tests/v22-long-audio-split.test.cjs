'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  computeAudioSegmentPlan,
  isLongAudioTimeoutError,
  mergeSegmentTranscripts,
  formatHms
} = require('../lib/audio-segment-splitter.cjs');
const { writeTranscriptProof, verifyTranscriptProof } = require('../lib/transcript-provenance.cjs');
const { createAdapters } = require('../lib/task-adapters.cjs');

test('computeAudioSegmentPlan skips short audio, splits 6h07m into 4 balanced chunks, and supports forceSplit', () => {
  assert.equal(computeAudioSegmentPlan(3600), null); // 60 min <= 120 min
  assert.equal(computeAudioSegmentPlan(7200), null); // exact 120 min

  // 22056.64s = 6h 7m 37s -> 4 chunks (90m, 90m, 90m, 97.6m) since 7.6m tail < 15m is absorbed
  const plan6h = computeAudioSegmentPlan(22056.64);
  assert.equal(plan6h.length, 4);
  assert.equal(plan6h[0].startSec, 0);
  assert.equal(plan6h[0].endSec, 5400);
  assert.equal(plan6h[3].startSec, 16200);
  assert.ok(Math.abs(plan6h[3].endSec - 22056.64) < 0.01);

  // forceSplit on 90-min audio splits into 2 halves
  const forced = computeAudioSegmentPlan(5400, { forceSplit: true });
  assert.equal(forced.length, 2);
  assert.equal(formatHms(forced[1].startSec), '00:45:00');
});

test('mergeSegmentTranscripts merges ordered parts and binds segmented-merge proof to full media', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v22-merge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fullMedia = path.join(dir, 'full.mp3');
  fs.writeFileSync(fullMedia, 'FAKE-FULL-6H-MP3-BYTES');

  const p1 = path.join(dir, 'seg01.md');
  const p2 = path.join(dir, 'seg02.md');
  fs.writeFileSync(p1, '# task_abc_seg01\n\n第一段逐字稿正文。', 'utf8');
  fs.writeFileSync(p2, '# task_abc_seg02\n\n第二段逐字稿正文。', 'utf8');

  const outMd = path.join(dir, 'task_abc_原文.md');
  mergeSegmentTranscripts({
    segments: [
      { index: 1, segStem: 'task_abc_seg01', startSec: 0, endSec: 5400, transcriptPath: p1 },
      { index: 2, segStem: 'task_abc_seg02', startSec: 5400, endSec: 10800, transcriptPath: p2 }
    ],
    outputMdPath: outMd,
    title: '6小时访谈测试',
    stem: 'task_abc',
    mediaPath: fullMedia,
    totalDurationSeconds: 10800
  });

  const text = fs.readFileSync(outMd, 'utf8');
  assert.match(text, /# 6小时访谈测试/);
  assert.match(text, /第 1 \/ 2 段（00:00:00 – 01:30:00）/);
  assert.match(text, /第 2 \/ 2 段（01:30:00 – 03:00:00）/);
  assert.match(text, /第一段逐字稿正文/);
  assert.match(text, /第二段逐字稿正文/);
  assert.equal(verifyTranscriptProof(outMd, { stem: 'task_abc', mediaPath: fullMedia }), true);
});

test('transcribe auto-splits >2h audio, resumes already-completed segments, and cleans up segment mp3s', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v22-adapter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const outDir = path.join(dir, 'task-out');
  const workDir = path.join(outDir, '.work');
  fs.mkdirSync(workDir, { recursive: true });
  const media = path.join(outDir, '长访谈.mp3');
  fs.writeFileSync(media, 'FULL-LONG-AUDIO-CONTENT');

  const ranStems = [];
  const published = [];

  // Pre-seed segment 1 as already transcribed & verified to test checkpoint resume
  const segRoot = path.join(workDir, 'segments');
  fs.mkdirSync(path.join(segRoot, 'seg01'), { recursive: true });
  const seg1Mp3 = path.join(segRoot, 'task_long1_seg01.mp3');
  fs.writeFileSync(seg1Mp3, 'SEG1-BYTES-'.repeat(200));
  const seg1Md = path.join(segRoot, 'seg01', 'task_long1_seg01_原文.md');
  fs.writeFileSync(seg1Md, '第一段已缓存内容。', 'utf8');
  writeTranscriptProof(seg1Md, { stem: 'task_long1_seg01', mediaPath: seg1Mp3, recordTitle: 'task_long1_seg01', method: 'native-export' });

  const adapters = createAdapters({
    probeAudioDuration: async () => 10800, // 3 hours -> 2 segments
    splitAudioIntoSegments: async (_media, segDir, plan, { stem }) => {
      fs.mkdirSync(segDir, { recursive: true });
      return plan.map(seg => {
        const tag = String(seg.index).padStart(2, '0');
        const segStem = `${stem}_seg${tag}`;
        const filePath = path.join(segDir, `${segStem}.mp3`);
        if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, `SEG${seg.index}-BYTES-`.repeat(200));
        return { ...seg, segStem, filePath };
      });
    },
    browserPool: {
      acquire: async () => ({ env: {}, release: async () => {} }),
      close: async () => {},
      releaseIdle: async () => {}
    },
    runProcess: async (_cmd, _args, opts) => {
      const wd = opts.env.QW_TARGET_DIR;
      const files = fs.readdirSync(wd).filter(f => f.endsWith('.mp3'));
      const segStem = path.basename(files[0], '.mp3');
      ranStems.push(segStem);
      const mdPath = path.join(wd, `${segStem}_原文.md`);
      fs.writeFileSync(mdPath, `新转写内容：${segStem}`, 'utf8');
      writeTranscriptProof(mdPath, { stem: segStem, mediaPath: path.join(wd, files[0]), recordTitle: segStem, method: 'native-export' });
      await opts.onLine?.(`DONE ${mdPath}`);
      return { stdout: '', stderr: '' };
    }
  });

  const result = await adapters.transcribe({
    id: 'long1',
    stem: 'task_long1',
    title: '长访谈',
    mode: 'audio',
    outputDir: outDir,
    workDir,
    artifacts: { mediaPath: media },
    config: { transcribeEngine: 'qianwen' }
  }, {
    log: () => {},
    update: () => {},
    publishOutput: async file => published.push(file)
  });

  // Segment 1 was resumed from cache; only segment 2 ran!
  assert.deepEqual(ranStems, ['task_long1_seg02']);
  assert.ok(fs.existsSync(result.originalPath));
  assert.equal(verifyTranscriptProof(result.originalPath, { stem: 'task_long1', mediaPath: media }), true);
  const mergedText = fs.readFileSync(result.originalPath, 'utf8');
  assert.match(mergedText, /第一段已缓存内容/);
  assert.match(mergedText, /新转写内容：task_long1_seg02/);
  // Temporary segment mp3 files cleaned up after merge
  assert.equal(fs.existsSync(seg1Mp3), false);
  assert.equal(isLongAudioTimeoutError(new Error('千问转写等待超时：记录尚未出现')), true);
});
