'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { SPEECH_BITRATE_KBPS, SPEECH_SAMPLE_RATE } = require('./audio-transcribe-profile.cjs');
const { writeTranscriptProof } = require('./transcript-provenance.cjs');

const DEFAULT_SPLIT_THRESHOLD_SECONDS = 2 * 60 * 60; // 120 minutes
const DEFAULT_SEGMENT_SECONDS = 90 * 60;             // 90 minutes per segment
const FALLBACK_SPLIT_THRESHOLD_SECONDS = 60 * 60;    // 60 minutes (fallback on timeout)
const MIN_TAIL_SEGMENT_SECONDS = 15 * 60;            // absorb tails < 15 minutes into previous segment

function formatHms(totalSeconds) {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = n => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function formatDurationZh(totalSeconds) {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0 && m > 0) return `${h} 小时 ${m} 分钟`;
  if (h > 0) return `${h} 小时`;
  return `${Math.max(1, m)} 分钟`;
}

function parseDurationFromFfmpegText(text) {
  const m = String(text || '').match(/Duration:\s*(\d{2,}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  if (!m) return null;
  const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

function execProbe(command, args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, shell: false, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

async function probeAudioDurationSeconds(mediaFile, { ffprobePath = 'ffprobe', ffmpegPath = 'ffmpeg' } = {}) {
  if (!mediaFile || !fs.existsSync(mediaFile)) return null;
  try {
    const res = await execProbe(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', mediaFile]
    );
    const val = Number.parseFloat(String(res?.stdout || '').trim());
    if (Number.isFinite(val) && val > 0) return val;
  } catch {}
  try {
    await execProbe(ffmpegPath, ['-hide_banner', '-i', mediaFile]);
  } catch (err) {
    const parsed = parseDurationFromFfmpegText(err?.stderr || err?.message || '');
    if (parsed) return parsed;
  }
  return null;
}

function computeAudioSegmentPlan(durationSeconds, {
  thresholdSeconds = DEFAULT_SPLIT_THRESHOLD_SECONDS,
  segmentSeconds = DEFAULT_SEGMENT_SECONDS,
  minTailSeconds = MIN_TAIL_SEGMENT_SECONDS,
  forceSplit = false
} = {}) {
  const total = Number(durationSeconds);
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!forceSplit && total <= thresholdSeconds) return null;

  const targetChunk = forceSplit
    ? Math.max(600, Math.min(segmentSeconds, Math.ceil(total / 2)))
    : Math.max(600, segmentSeconds);

  const segments = [];
  let cursor = 0;
  let index = 1;
  while (cursor < total) {
    const remaining = total - cursor;
    let chunkDur = Math.min(targetChunk, remaining);
    const nextRemaining = remaining - chunkDur;
    if (nextRemaining > 0 && nextRemaining < minTailSeconds) {
      chunkDur = remaining;
    }
    const startSec = cursor;
    const endSec = Math.min(total, cursor + chunkDur);
    segments.push({
      index,
      startSec,
      endSec,
      durationSec: Math.max(1, endSec - startSec)
    });
    cursor = endSec;
    index += 1;
  }
  return segments.length >= 2 ? segments : null;
}

function isLongAudioTimeoutError(error) {
  const msg = String(error?.message || error || '');
  return error?.code === 'TRANSCRIPTION_TIMEOUT'
    || /千问转写等待超时|记录尚未出现|TRANSCRIPTION_TIMEOUT/i.test(msg);
}

function buildFfmpegSegmentArgs(mediaFile, outputFile, startSec, durationSec) {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-ss', String(Math.floor(startSec)),
    '-t', String(Math.ceil(durationSec)),
    '-i', mediaFile,
    '-vn',
    '-ac', '1',
    '-ar', String(SPEECH_SAMPLE_RATE),
    '-b:a', `${SPEECH_BITRATE_KBPS}k`,
    outputFile
  ];
}

async function splitAudioIntoSegments(mediaFile, segDir, plan, { runProcess, ffmpegPath = 'ffmpeg', stem = 'audio', log } = {}) {
  if (!Array.isArray(plan) || plan.length < 2) throw new Error('无效的音频分段计划');
  if (typeof runProcess !== 'function') throw new Error('缺少 ffmpeg 进程执行器');
  fs.mkdirSync(segDir, { recursive: true });
  const results = [];
  for (const seg of plan) {
    const tag = String(seg.index).padStart(2, '0');
    const segStem = `${stem}_seg${tag}`;
    const filePath = path.join(segDir, `${segStem}.mp3`);
    const alreadyExists = fs.existsSync(filePath) && fs.statSync(filePath).isFile() && fs.statSync(filePath).size > 1024;
    if (!alreadyExists) {
      const tmpFile = `${filePath}.part.mp3`;
      try {
        await runProcess(
          ffmpegPath,
          buildFfmpegSegmentArgs(mediaFile, tmpFile, seg.startSec, seg.durationSec),
          { stageKey: 'transcribe', timeoutMs: 20 * 60 * 1000 }
        );
        if (!fs.existsSync(tmpFile) || fs.statSync(tmpFile).size <= 0) {
          throw new Error(`第 ${seg.index} 段音频拆分未生成有效文件`);
        }
        fs.renameSync(tmpFile, filePath);
      } finally {
        try { fs.rmSync(tmpFile, { force: true }); } catch {}
      }
      const sizeMB = (fs.statSync(filePath).size / (1024 * 1024)).toFixed(1);
      log?.(`已生成第 ${seg.index}/${plan.length} 段音频（${formatHms(seg.startSec)} – ${formatHms(seg.endSec)}，${sizeMB} MB）`);
    } else {
      log?.(`复用已有第 ${seg.index}/${plan.length} 段音频（${formatHms(seg.startSec)} – ${formatHms(seg.endSec)}）`);
    }
    results.push({ ...seg, segStem, filePath });
  }
  return results;
}

function stripRedundantSegmentHeader(markdownText, segStem) {
  const lines = String(markdownText || '').replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start += 1;
  if (start < lines.length && /^#\s+/.test(lines[start])) {
    const first = lines[start].replace(/^#\s+/, '').trim();
    if (!segStem || first.toLowerCase().includes(segStem.toLowerCase()) || /^task_[a-z0-9_]+$/i.test(first)) {
      start += 1;
      while (start < lines.length && !lines[start].trim()) start += 1;
    }
  }
  return lines.slice(start).join('\n').trim();
}

function mergeSegmentTranscripts({ segments, outputMdPath, title, stem, mediaPath, totalDurationSeconds }) {
  if (!Array.isArray(segments) || !segments.length) {
    throw new Error('缺少可合并的分段逐字稿');
  }
  const heading = String(title || stem || '音频逐字稿').trim();
  const intro = [
    `# ${heading}`,
    '',
    `> 本音频总时长约 ${formatDurationZh(totalDurationSeconds)}，已由 Lumi 助手自动拆分为 ${segments.length} 段完成转写并按时间顺序合并为完整逐字稿。`,
    ''
  ];
  const parts = [];
  for (const seg of segments) {
    const raw = fs.readFileSync(seg.transcriptPath, 'utf8');
    const body = stripRedundantSegmentHeader(raw, seg.segStem);
    if (!body) throw new Error(`第 ${seg.index} 段逐字稿内容为空，拒绝合并`);
    parts.push(
      `## 第 ${seg.index} / ${segments.length} 段（${formatHms(seg.startSec)} – ${formatHms(seg.endSec)}）`,
      '',
      body,
      ''
    );
  }
  const finalContent = [...intro, ...parts].join('\n').trim() + '\n';
  fs.mkdirSync(path.dirname(outputMdPath), { recursive: true });
  const tmpPath = `${outputMdPath}.${process.pid}.${Date.now()}.part`;
  fs.writeFileSync(tmpPath, finalContent, 'utf8');
  fs.renameSync(tmpPath, outputMdPath);
  writeTranscriptProof(outputMdPath, {
    stem,
    mediaPath,
    recordTitle: stem,
    method: 'segmented-merge'
  });
  return outputMdPath;
}

module.exports = {
  DEFAULT_SPLIT_THRESHOLD_SECONDS,
  DEFAULT_SEGMENT_SECONDS,
  FALLBACK_SPLIT_THRESHOLD_SECONDS,
  MIN_TAIL_SEGMENT_SECONDS,
  formatHms,
  formatDurationZh,
  parseDurationFromFfmpegText,
  probeAudioDurationSeconds,
  computeAudioSegmentPlan,
  isLongAudioTimeoutError,
  buildFfmpegSegmentArgs,
  splitAudioIntoSegments,
  mergeSegmentTranscripts
};
