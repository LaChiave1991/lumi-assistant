'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SPEECH_BITRATE_KBPS = 64;
const SPEECH_SAMPLE_RATE = 22050;
const SPEECH_COMPRESS_THRESHOLD_BYTES = 32 * 1024 * 1024; // 32 MB

function normalizeTranscribeAudioProfile(value) {
  return String(value || '').trim().toLowerCase() === 'speech' ? 'speech' : 'original';
}

function ytDlpAudioArgsForProfile(profile) {
  if (normalizeTranscribeAudioProfile(profile) === 'speech') {
    return [
      '-x',
      '--audio-format', 'mp3',
      '--audio-quality', `${SPEECH_BITRATE_KBPS}K`,
      '--postprocessor-args', `ExtractAudio:-ac 1 -ar ${SPEECH_SAMPLE_RATE} -b:a ${SPEECH_BITRATE_KBPS}k`,
    ];
  }
  return ['-x', '--audio-format', 'mp3', '--audio-quality', '0'];
}

function buildFfmpegSpeechArgs(inputFile, outputFile) {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-i', inputFile,
    '-vn',
    '-ac', '1',
    '-ar', String(SPEECH_SAMPLE_RATE),
    '-b:a', `${SPEECH_BITRATE_KBPS}k`,
    outputFile,
  ];
}

async function compressAudioForSpeechIfNeeded(mediaFile, { profile, runProcess, ffmpegPath = 'ffmpeg', log, thresholdBytes = SPEECH_COMPRESS_THRESHOLD_BYTES } = {}) {
  if (normalizeTranscribeAudioProfile(profile) !== 'speech') return mediaFile;
  if (!mediaFile || !fs.existsSync(mediaFile)) return mediaFile;
  const stat = fs.statSync(mediaFile);
  if (!stat.isFile() || stat.size < thresholdBytes) return mediaFile;
  if (typeof runProcess !== 'function') return mediaFile;
  const ext = path.extname(mediaFile).toLowerCase();
  const base = path.basename(mediaFile, ext);
  const compactTmp = path.join(path.dirname(mediaFile), `${base}.speech-tmp.mp3`);
  try {
    await runProcess(ffmpegPath, buildFfmpegSpeechArgs(mediaFile, compactTmp), { stageKey: 'download', timeoutMs: 20 * 60 * 1000 });
    if (fs.existsSync(compactTmp) && fs.statSync(compactTmp).size > 0 && fs.statSync(compactTmp).size < stat.size) {
      const beforeMB = (stat.size / (1024 * 1024)).toFixed(1);
      const afterMB = (fs.statSync(compactTmp).size / (1024 * 1024)).toFixed(1);
      if (ext === '.mp3') {
        fs.renameSync(compactTmp, mediaFile);
        log?.(`语音转写档位已压缩音频：${beforeMB} MB → ${afterMB} MB（64kbps 单声道，不损识别率，防千问大文件卡顿）`);
        return mediaFile;
      }
      const targetMp3 = path.join(path.dirname(mediaFile), `${base}.mp3`);
      fs.renameSync(compactTmp, targetMp3);
      log?.(`语音转写档位已压缩音频：${beforeMB} MB → ${afterMB} MB（64kbps 单声道）`);
      return targetMp3;
    }
  } catch (err) {
    log?.(`语音压缩跳过（保留原音频继续）：${String(err?.message || err).slice(0, 160)}`);
  } finally {
    try { fs.rmSync(compactTmp, { force: true }); } catch {}
  }
  return mediaFile;
}

module.exports = {
  SPEECH_BITRATE_KBPS,
  SPEECH_SAMPLE_RATE,
  SPEECH_COMPRESS_THRESHOLD_BYTES,
  normalizeTranscribeAudioProfile,
  ytDlpAudioArgsForProfile,
  buildFfmpegSpeechArgs,
  compressAudioForSpeechIfNeeded,
};
