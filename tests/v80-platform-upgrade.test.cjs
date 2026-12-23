'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const { INLINE_LOG_TAIL_LIMIT, readTaskLogs, logFilePath } = require('../lib/task-log-store.cjs');
const { TaskQueue } = require('../lib/task-queue.cjs');
const { ytDlpAudioArgsForProfile, compressAudioForSpeechIfNeeded } = require('../lib/audio-transcribe-profile.cjs');
const { probeWhisperRuntime, transcribeWithWhisper, normalizeTranscribeEngine } = require('../lib/whisper-transcribe.cjs');
const { verifyTranscriptProof } = require('../lib/transcript-provenance.cjs');
const { createAdapters } = require('../lib/task-adapters.cjs');
const { updateYtDlp } = require('../lib/ytdlp-updater.cjs');
const {
  listPromptTemplates,
  resolvePromptTemplate,
  applyPromptTemplateToConfig,
  resolveCreatorTemplateConfig,
  upsertCustomPromptTemplate,
  removeCustomPromptTemplate,
} = require('../lib/prompt-templates.cjs');
const {
  listArchiveItems,
  readArchiveDocument,
  updateArchiveMeta,
  buildSynthesisMarkdown,
  extractHtmlDigest,
} = require('../lib/archive-index.cjs');
const { parseCommand } = require('../lib/feishu-command-policy.cjs');
const { extractHtmlFromDeepSeekAnswer, apiChatCompletionsUrl, extractApiText } = require('../lib/ai-html-extract.cjs');
const { createService } = require('../queue-service.cjs');

test('V8.0 P0-1: TaskQueue externalizes logs to JSONL and keeps queue.json inline tail compact', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v80-logs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const adapters = {
    metadata: async (_task, ctx) => {
      for (let i = 0; i < 60; i++) ctx.log(`line-${i}`);
      return { title: 'LogTest', sourceInfo: { author: 'Tester' } };
    },
    download: async (task) => {
      const f = path.join(task.outputDir, 'LogTest.mp3');
      fs.writeFileSync(f, 'audio');
      return { mediaPath: f };
    },
    close: async () => {},
  };
  const q = new TaskQueue({ rootDir: dir, stateDir: dir, adapters });
  t.after(() => q.close());
  const { taskIds } = q.enqueue([{ input: 'https://example.test/v1', kind: 'url', type: 'download', mode: 'audio' }], { outputDir: dir });
  await q.whenIdle();

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));
  const savedTask = saved.tasks.find(x => x.id === taskIds[0]);
  assert.ok(savedTask.logs.length <= INLINE_LOG_TAIL_LIMIT, `inline logs should be <= ${INLINE_LOG_TAIL_LIMIT}`);
  assert.equal(savedTask.logCount, 60);
  assert.ok(fs.existsSync(logFilePath(path.join(dir, 'logs'), taskIds[0])));

  const full = q.getTaskLogs(taskIds[0], { full: true });
  assert.equal(full.logs.length, 60);
  assert.equal(full.logs[0].message, 'line-0');
  assert.equal(full.logs[59].message, 'line-59');
  assert.equal(readTaskLogs(path.join(dir, 'logs'), taskIds[0], { limit: 10 }).length, 10);
});

test('V8.0 P0-3: speech audio profile emits 64kbps mono yt-dlp args and compresses large audio', async t => {
  const speechArgs = ytDlpAudioArgsForProfile('speech');
  assert.ok(speechArgs.includes('64K'));
  assert.ok(speechArgs.some(a => /-ac 1 -ar 22050 -b:a 64k/.test(a)));
  const origArgs = ytDlpAudioArgsForProfile('original');
  assert.deepEqual(origArgs, ['-x', '--audio-format', 'mp3', '--audio-quality', '0']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v80-speech-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'big.mp3');
  fs.writeFileSync(src, Buffer.alloc(1024, 1));
  let called = false;
  const out = await compressAudioForSpeechIfNeeded(src, {
    profile: 'speech',
    thresholdBytes: 512,
    runProcess: async (_cmd, args) => {
      called = true;
      const target = args[args.length - 1];
      fs.writeFileSync(target, Buffer.alloc(256, 2));
    },
  });
  assert.equal(called, true);
  assert.equal(out, src);
  assert.equal(fs.statSync(src).size, 256);
});

test('V8.0 P1-1: local faster-whisper backend probes, writes verified provenance, and works as auto fallback', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v80-whisper-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(normalizeTranscribeEngine('whisper'), 'whisper');
  assert.equal(normalizeTranscribeEngine('auto'), 'auto');
  assert.equal(normalizeTranscribeEngine(''), 'qianwen');

  const probed = probeWhisperRuntime({
    pythonPath: 'mock-py',
    spawnSyncImpl: () => ({ status: 0, stdout: '{"ok":true,"version":"1.1.0","cuda":true,"executable":"mock-py"}\n' }),
  });
  assert.equal(probed.available, true);
  assert.equal(probed.cudaAvailable, true);

  const media = path.join(dir, 'sample.mp3');
  fs.writeFileSync(media, 'fake-mp3-bytes');
  const outMd = path.join(dir, 'sample_原文.md');
  let progressSeen = 0;
  await transcribeWithWhisper({
    mediaPath: media,
    outputMdPath: outMd,
    stem: 'sample',
    model: 'small',
    device: 'auto',
    probe: () => ({ available: true, pythonPath: 'mock-py', version: '1.1.0', cudaAvailable: true, detail: 'mock' }),
    runProcess: async (_cmd, args, opts) => {
      const targetMd = args[args.indexOf(outMd)];
      fs.writeFileSync(targetMd, '# sample\n\n**00:00**  你好世界\n', 'utf8');
      await opts.onLine?.('WHISPER_PROGRESS 66%');
    },
    onProgress: pct => { progressSeen = pct; },
  });
  assert.equal(progressSeen, 66);
  assert.equal(verifyTranscriptProof(outMd, { stem: 'sample', mediaPath: media }), true);

  // Verify auto-fallback in task-adapters.cjs when Qianwen fails
  const taskDir = path.join(dir, 'task1');
  fs.mkdirSync(taskDir, { recursive: true });
  let whisperFallbackCalled = false;
  const adapters = createAdapters({
    rootDir: root,
    browserReuse: false,
    runProcess: async () => { throw new Error('Simulated Qianwen outage'); },
    transcribeWithWhisper: async ({ mediaPath, outputMdPath, stem }) => {
      whisperFallbackCalled = true;
      fs.writeFileSync(outputMdPath, `# ${stem}\n\n**00:00**  兜底转写成功\n`, 'utf8');
      const { writeTranscriptProof } = require('../lib/transcript-provenance.cjs');
      writeTranscriptProof(outputMdPath, { stem, recordStem: stem, mediaPath, recordTitle: stem, method: 'local-whisper' });
      return { outputMdPath };
    },
  });
  const res = await adapters.transcribe({
    id: 't1',
    kind: 'file',
    type: 'transcribe',
    title: 'Demo',
    input: media,
    outputDir: taskDir,
    config: { transcribeEngine: 'auto', whisperModel: 'small' },
    sourceInfo: { internalStem: 'task_t1' },
  }, { log() {}, update() {}, publishOutput: async () => {} });
  assert.equal(whisperFallbackCalled, true);
  assert.ok(fs.existsSync(res.originalPath));
});

test('V8.0 P1-2: yt-dlp updater supports direct -U and automatic pip fallback', async () => {
  const calls = [];
  let versionCall = 0;
  const res = await updateYtDlp({
    ytDlpPath: 'yt-dlp',
    pythonPath: 'python',
    spawnSyncImpl: (_cmd, args) => {
      if (args[0] === '--version') {
        versionCall += 1;
        return { status: 0, stdout: versionCall === 1 ? '2026.10.01\n' : '2026.12.15\n' };
      }
      return { status: 0, stdout: '' };
    },
    runProcess: async (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'yt-dlp') return { stdout: 'You installed yt-dlp with pip or using the wheel from PyPi; Use that to update', stderr: '' };
      return { stdout: 'Successfully installed yt-dlp-2026.12.15', stderr: '' };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.updated, true);
  assert.equal(res.beforeVersion, '2026.10.01');
  assert.equal(res.afterVersion, '2026.12.15');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /pip install -U yt-dlp/);
});

test('V8.0 P2-1: prompt templates support built-in presets, alias resolution, custom CRUD, and creator binding', () => {
  const list = listPromptTemplates();
  assert.ok(list.length >= 4);
  assert.equal(resolvePromptTemplate('学习')?.id, 'vibe-learning');
  assert.equal(resolvePromptTemplate('研报')?.id, 'research-memo');
  assert.equal(resolvePromptTemplate('速览')?.id, 'quick-cards');

  const { template, promptTemplates } = upsertCustomPromptTemplate({}, { name: '我的播客模板', prompt: '请用三段式总结' });
  assert.match(template.id, /^custom-/);
  const cfg = { promptTemplates, monitorCreatorTemplates: { 'https://space.bilibili.com/123': 'vibe-learning' } };
  assert.equal(resolvePromptTemplate('我的播客模板', cfg)?.id, template.id);

  const bound = resolveCreatorTemplateConfig(cfg, 'https://space.bilibili.com/123');
  assert.equal(bound.template?.id, 'vibe-learning');
  assert.match(bound.config.aiSummaryPrompt, /Vibe Learning/);

  const applied = applyPromptTemplateToConfig(cfg, 'research-memo');
  assert.equal(applied.activePromptTemplateId, 'research-memo');
  assert.match(applied.aiSummaryPrompt, /研报/);

  const remaining = removeCustomPromptTemplate(cfg, template.id);
  assert.equal(remaining.length, 0);
  assert.throws(() => removeCustomPromptTemplate(cfg, 'vibe-learning'), /内置模板不可删除/);
});

test('V8.0 P2-2: archive index searches full-text transcripts, manages stars/tags, reads safely, and synthesizes multi-docs', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v80-archive-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const metaFile = path.join(dir, 'archive-meta.json');
  const d1 = path.join(dir, 'ep1');
  const d2 = path.join(dir, 'ep2');
  fs.mkdirSync(d1, { recursive: true });
  fs.mkdirSync(d2, { recursive: true });
  const md1 = path.join(d1, '第一期_原文.md');
  const html1 = path.join(d1, '第一期_深度文章.html');
  const md2 = path.join(d2, '第二期_原文.md');
  fs.writeFileSync(md1, '# 第一期\n这里是关于量子计算与复利思维的深度访谈内容。', 'utf8');
  fs.writeFileSync(html1, '<!DOCTYPE html><html><head><title>复利深度解读</title></head><body><h1>复利深度解读</h1><p>这是一段超过三十个字的核心导读摘要内容，用来验证飞书摘要卡片提取是否准确可靠。</p><h2>核心模型一：指数增长</h2><h2>核心模型二：反脆弱</h2></body></html>', 'utf8');
  fs.writeFileSync(md2, '# 第二期\n讨论长期主义与工程复利的底层方法论。', 'utf8');

  const tasks = [
    { id: 't1', title: '第一期复利', author: '张小珺', status: 'success', outputDir: d1, outputs: [md1, html1], finishedAt: '2026-12-14T10:00:00Z' },
    { id: 't2', title: '第二期长期主义', author: '罗永浩', status: 'success', outputDir: d2, outputs: [md2], finishedAt: '2026-12-15T10:00:00Z' },
  ];

  updateArchiveMeta(metaFile, 't1', { starred: true, tags: '复利, 投资' });
  const hit = listArchiveItems(tasks, { metaFile, query: '量子计算' });
  assert.equal(hit.items.length, 1);
  assert.equal(hit.items[0].taskId, 't1');
  assert.equal(hit.items[0].matchSource, 'transcript');
  assert.match(hit.items[0].snippet, /量子计算/);
  assert.equal(hit.items[0].starred, true);
  assert.deepEqual(hit.items[0].tags, ['复利', '投资']);

  const doc = readArchiveDocument(tasks, 't1', { kind: 'html' });
  assert.equal(doc.kind, 'html');
  assert.match(doc.content, /复利深度解读/);

  const digest = extractHtmlDigest(html1);
  assert.equal(digest.title, '复利深度解读');
  assert.match(digest.lead, /超过三十个字/);
  assert.equal(digest.highlights.length, 2);

  const synth = buildSynthesisMarkdown(tasks, ['t1', 't2'], { outputDir: path.join(dir, 'synth'), title: '复利专题合集' });
  assert.equal(synth.sourceCount, 2);
  assert.ok(fs.existsSync(synth.filePath));
  const synthText = fs.readFileSync(synth.filePath, 'utf8');
  assert.match(synthText, /量子计算/);
  assert.match(synthText, /长期主义/);

  // Service RPC test for archive:synthesize + prompt:templates
  let enqueuedPayload = null;
  const service = createService({
    stateDir: dir,
    snapshot: () => ({ tasks }),
    enqueue: (inputs, cfg) => { enqueuedPayload = { inputs, cfg }; return { taskIds: ['synth_1'] }; },
  }, dir, null, null, null, null, null, { configProvider: () => ({ outputDir: dir }), stateDir: dir });

  const tplRes = await service('prompt:templates');
  assert.ok(tplRes.templates.length >= 4);
  const synthRes = await service('archive:synthesize', { taskIds: ['t1', 't2'], promptTemplateId: 'research-memo' });
  assert.deepEqual(synthRes.taskIds, ['synth_1']);
  assert.equal(enqueuedPayload.inputs[0].kind, 'markdown');
  assert.equal(enqueuedPayload.cfg.activePromptTemplateId, 'research-memo');
});

test('V8.0 P2-3 & P3: Feishu template commands, extracted AI HTML module, and V8.0 host/UI wiring', () => {
  assert.deepEqual(parseCommand('模板列表'), { kind: 'templates' });
  assert.deepEqual(parseCommand('换模板 12 学习'), { kind: 'rerunTemplate', number: '12', templateQuery: '学习' });
  assert.deepEqual(parseCommand('重做 8 研报'), { kind: 'rerunTemplate', number: '8', templateQuery: '研报' });

  const extracted = extractHtmlFromDeepSeekAnswer('好的，如下：\n```html\n<!DOCTYPE html><html><body><h1>Hi</h1></body></html>\n```');
  assert.match(extracted, /^<!DOCTYPE html>/i);
  assert.equal(apiChatCompletionsUrl('https://api.example.com/v1'), 'https://api.example.com/v1/chat/completions');
  assert.equal(extractApiText({ choices: [{ message: { content: 'ok' } }] }), 'ok');

  const programCs = fs.readFileSync(path.join(root, 'host', 'Program.cs'), 'utf8');
  const queueBridgeCs = fs.readFileSync(path.join(root, 'host', 'QueueBridge.cs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(root, 'ui', 'index.html'), 'utf8');
  assert.match(programCs, /LumiAssistant",\s*"WebView2"/);
  assert.match(programCs, /CoreWebView2Environment\.CreateAsync/);
  assert.match(programCs, /listArchive:/);
  assert.match(programCs, /updateYtDlp:/);
  assert.match(queueBridgeCs, /archive:/);
  assert.match(queueBridgeCs, /system:/);
  assert.match(indexHtml, /id="navArchive"/);
  assert.match(indexHtml, /id="archiveReaderDialog"/);
  assert.match(indexHtml, /id="createPromptTemplate"/);
  assert.match(indexHtml, /id="transcribeEngine"/);
  assert.match(indexHtml, /id="transcribeAudioProfile"/);
  assert.match(indexHtml, /id="updateYtDlpBtn"/);
});
