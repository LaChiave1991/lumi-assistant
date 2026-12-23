'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { writeTranscriptProof } = require('./transcript-provenance.cjs');

const VALID_MODELS = ['tiny', 'base', 'small', 'medium', 'large-v3', 'large-v3-turbo', 'distil-large-v3'];
const VALID_DEVICES = ['auto', 'cuda', 'cpu'];

function normalizeTranscribeEngine(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'whisper' || v === 'faster-whisper' || v === 'local') return 'whisper';
  if (v === 'auto' || v === 'hybrid') return 'auto';
  return 'qianwen';
}

function normalizeWhisperModel(value) {
  const v = String(value || '').trim().toLowerCase();
  return VALID_MODELS.includes(v) ? v : 'small';
}

function normalizeWhisperDevice(value) {
  const v = String(value || '').trim().toLowerCase();
  return VALID_DEVICES.includes(v) ? v : 'auto';
}

function candidatePythonBins(preferred = '') {
  const list = [];
  const push = p => {
    const clean = String(p || '').trim();
    if (clean && !list.includes(clean)) list.push(clean);
  };
  push(preferred);
  push(process.env.LUMI_WHISPER_PYTHON);
  const home = os.homedir();
  const skillVenv = path.join(home, '.agents', 'skills', 'faster-whisper', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(skillVenv)) push(skillVenv);
  push('python');
  push('python3');
  push('py');
  return list;
}

function probeWhisperRuntime({ pythonPath = '', spawnSyncImpl = spawnSync } = {}) {
  const candidates = candidatePythonBins(pythonPath);
  const checkCode = [
    'import json, sys',
    'import faster_whisper',
    'cuda = False',
    'try:',
    ' import ctranslate2',
    ' cuda = ctranslate2.get_cuda_device_count() > 0',
    'except Exception:',
    ' cuda = False',
    'print(json.dumps({"ok": True, "version": getattr(faster_whisper, "__version__", "unknown"), "cuda": cuda, "executable": sys.executable}))',
  ].join('\n');
  for (const bin of candidates) {
    try {
      const args = bin === 'py' ? ['-3', '-c', checkCode] : ['-c', checkCode];
      const res = spawnSyncImpl(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 6000 });
      if (res.status === 0 && res.stdout) {
        const line = String(res.stdout).trim().split(/\r?\n/).pop();
        const data = JSON.parse(line);
        if (data?.ok) {
          return {
            available: true,
            pythonPath: data.executable || bin,
            version: String(data.version || 'unknown'),
            cudaAvailable: Boolean(data.cuda),
            detail: `faster-whisper ${data.version || ''} (${data.cuda ? 'CUDA GPU 可用' : 'CPU 模式'})`,
          };
        }
      }
    } catch {}
  }
  return {
    available: false,
    pythonPath: '',
    version: '',
    cudaAvailable: false,
    detail: '未检测到本地 Python faster-whisper（可执行 pip install faster-whisper 启用）',
  };
}

function buildWhisperRunnerScript() {
  return [
    'import sys, os, math',
    'sys.stdout.reconfigure(encoding="utf-8", errors="replace")',
    'sys.stderr.reconfigure(encoding="utf-8", errors="replace")',
    'from faster_whisper import WhisperModel',
    'media, out_md, stem, model_name, device_req, lang = sys.argv[1:7]',
    'device = device_req',
    'if device == "auto":',
    ' try:',
    '  import ctranslate2',
    '  device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"',
    ' except Exception:',
    '  device = "cpu"',
    'compute = "float16" if device == "cuda" else "int8"',
    'print(f"WHISPER_STAGE 加载本地模型 {model_name} (device={device}, compute={compute})", flush=True)',
    'model = WhisperModel(model_name, device=device, compute_type=compute)',
    'kwargs = {"vad_filter": True, "beam_size": 5}',
    'if lang and lang != "auto":',
    ' kwargs["language"] = lang',
    'segments, info = model.transcribe(media, **kwargs)',
    'duration = max(1.0, float(getattr(info, "duration", 0.0) or 0.0))',
    'print(f"WHISPER_STAGE 识别语言={getattr(info, \'language\', \'unknown\')} 时长={int(duration)}s，开始转写...", flush=True)',
    'def fmt_ts(sec):',
    ' s = max(0, int(sec))',
    ' h, rem = divmod(s, 3600)',
    ' m, sc = divmod(rem, 60)',
    ' return f"{h:02d}:{m:02d}:{sc:02d}" if h else f"{m:02d}:{sc:02d}"',
    'lines = [f"# {stem}", ""]',
    'last_pct = -1',
    'seg_count = 0',
    'for seg in segments:',
    ' txt = (seg.text or "").strip()',
    ' if not txt:',
    '  continue',
    ' seg_count += 1',
    ' lines.append(f"**{fmt_ts(seg.start)}**  {txt}")',
    ' pct = min(99, int(math.floor((float(seg.end or 0.0) / duration) * 100)))',
    ' if pct >= last_pct + 3:',
    '  last_pct = pct',
    '  print(f"WHISPER_PROGRESS {pct}%", flush=True)',
    'lines.append("")',
    'lines.append(f"<!-- transcribed by local faster-whisper ({model_name}/{device}), {seg_count} segments -->")',
    'tmp = out_md + ".part"',
    'with open(tmp, "w", encoding="utf-8", newline="\\n") as f:',
    ' f.write("\\n".join(lines) + "\\n")',
    'os.replace(tmp, out_md)',
    'print(f"WHISPER_DONE {out_md} segments={seg_count}", flush=True)',
  ].join('\n');
}

async function transcribeWithWhisper({
  mediaPath,
  outputMdPath,
  stem,
  model = 'small',
  device = 'auto',
  language = 'auto',
  pythonPath = '',
  runProcess,
  probe = probeWhisperRuntime,
  log,
  onProgress,
}) {
  if (!mediaPath || !fs.existsSync(mediaPath)) throw new Error('本地 Whisper 转写缺少媒体文件。');
  if (typeof runProcess !== 'function') throw new Error('缺少 runProcess 执行器。');
  const runtime = probe({ pythonPath });
  if (!runtime.available) {
    throw Object.assign(new Error(`本地 faster-whisper 未就绪：${runtime.detail}`), { code: 'WHISPER_UNAVAILABLE' });
  }
  fs.mkdirSync(path.dirname(outputMdPath), { recursive: true });
  const safeModel = normalizeWhisperModel(model);
  const safeDevice = normalizeWhisperDevice(device);
  const safeLang = String(language || 'auto').trim() || 'auto';
  log?.(`使用本地 faster-whisper（${runtime.detail}）转写：${path.basename(mediaPath)}`);
  const script = buildWhisperRunnerScript();
  const argv = runtime.pythonPath === 'py'
    ? ['-3', '-u', '-c', script, mediaPath, outputMdPath, stem, safeModel, safeDevice, safeLang]
    : ['-u', '-c', script, mediaPath, outputMdPath, stem, safeModel, safeDevice, safeLang];
  await runProcess(runtime.pythonPath, argv, {
    stageKey: 'transcribe',
    timeoutMs: 90 * 60 * 1000,
    onLine: async line => {
      const m = String(line || '').match(/WHISPER_PROGRESS\s+(\d+(?:\.\d+)?)%/);
      if (m) onProgress?.(Number(m[1]));
    },
  });
  if (!fs.existsSync(outputMdPath) || fs.statSync(outputMdPath).size === 0) {
    throw new Error('本地 faster-whisper 未生成有效的原文 Markdown。');
  }
  writeTranscriptProof(outputMdPath, {
    stem,
    recordStem: stem,
    mediaPath,
    recordTitle: stem,
    method: 'local-whisper',
  });
  return { outputMdPath, runtime };
}

module.exports = {
  VALID_MODELS,
  VALID_DEVICES,
  normalizeTranscribeEngine,
  normalizeWhisperModel,
  normalizeWhisperDevice,
  probeWhisperRuntime,
  buildWhisperRunnerScript,
  transcribeWithWhisper,
};
