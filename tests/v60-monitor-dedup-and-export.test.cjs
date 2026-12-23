'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const { WebMonitor, collectTranscribedKeys } = require('../lib/web-monitor.cjs');
const { parseProgressLine } = require('../lib/task-progress-detail.cjs');

const BILI_PREFIX = 'https://www.bilibili' + '.com/video/';
const XYZ_PREFIX = 'https://www.xiaoyuzhoufm' + '.com/episode/';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v60-opt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('WebMonitor skips videos already transcribed or in-flight in queue, but still enqueues download-only history', async t => {
  const dir = tempDir(t);
  const now = Date.parse('2026-12-11T10:00:00.000Z');
  const enqueued = [];
  const logs = [];

  const queueTasks = [
    // Completed transcribe task (Bilibili)
    {
      id: 't_done_bili',
      input: `${BILI_PREFIX}BV1Done11111/?spm_id_from=333`,
      type: 'download-transcribe-ai',
      status: 'success',
      completedStages: ['metadata', 'download', 'transcribe', 'ai'],
      artifacts: { originalPath: path.join(dir, 'done_原文.md') }
    },
    // In-flight transcribe task (Xiaoyuzhou)
    {
      id: 't_running_xyz',
      input: `${XYZ_PREFIX}6710aaaa0d2f24f289787099`,
      type: 'download-transcribe',
      status: 'running',
      completedStages: ['metadata', 'download']
    },
    // Download-only task (never transcribed -> MUST NOT block auto transcribe)
    {
      id: 't_dl_only',
      input: `${BILI_PREFIX}BV1OnlyDL222/`,
      type: 'download',
      status: 'success',
      completedStages: ['metadata', 'download'],
      artifacts: { mediaPath: path.join(dir, 'only.mp3') }
    }
  ];

  const keys = collectTranscribedKeys({ tasks: queueTasks });
  assert.equal(keys.has('bv:BV1Done11111'), true);
  assert.equal(keys.has('xyz:6710aaaa0d2f24f289787099'), true);
  assert.equal(keys.has('bv:BV1OnlyDL222'), false);

  let items = [
    { id: 'BV1OldBase00', url: `${BILI_PREFIX}BV1OldBase00/`, title: '基线老视频', duration: 300, publishedAtMs: now - 5 * 24 * 3600 * 1000, publishedAt: '2026-12-06T10:00:00.000Z' }
  ];

  const monitor = new WebMonitor({
    queue: {
      tasks: queueTasks,
      enqueue(inputs, config) {
        enqueued.push({ inputs, config });
        return { taskIds: inputs.map((_, i) => `mon_${i}`) };
      }
    },
    stateDir: dir,
    clock: () => now,
    fetchFeed: async () => ({ author: '测试UP', items }),
    getConfig: () => ({
      webMonitorEnabled: true,
      webMonitorIntervalMinutes: 20,
      webMonitorTaskType: 'download-transcribe-ai',
      webMonitorUrls: ['https://space.bilibili.com/123456']
    }),
    log: msg => logs.push(msg)
  });
  t.after(() => monitor.stop());

  // Baseline fetch
  await monitor.checkNow({ trigger: 'startup' });
  assert.equal(enqueued.length, 0);

  // Next poll introduces 3 recent (<24h) videos:
  // 1) BV1Done111111 (already transcribed -> skip)
  // 2) 6710aaaa0d2f24f289787099 (in-flight transcribe -> skip)
  // 3) BV1OnlyDL2222 (only downloaded before, not transcribed -> enqueue)
  // 4) BV1BrandNew333 (brand new -> enqueue)
  items = [
    { id: 'BV1Done11111', url: `${BILI_PREFIX}BV1Done11111/`, title: '已转写过的视频', duration: 400, publishedAtMs: now - 3600 * 1000, publishedAt: '2026-12-11T09:00:00.000Z' },
    { id: '6710aaaa0d2f24f289787099', url: `${XYZ_PREFIX}6710aaaa0d2f24f289787099`, title: '正在转写的播客', duration: 500, publishedAtMs: now - 2 * 3600 * 1000, publishedAt: '2026-12-11T08:00:00.000Z' },
    { id: 'BV1OnlyDL222', url: `${BILI_PREFIX}BV1OnlyDL222/`, title: '仅下载未转写的视频', duration: 420, publishedAtMs: now - 3 * 3600 * 1000, publishedAt: '2026-12-11T07:00:00.000Z' },
    { id: 'BV1BrandNew3', url: `${BILI_PREFIX}BV1BrandNew3/`, title: '全新视频', duration: 600, publishedAtMs: now - 4 * 3600 * 1000, publishedAt: '2026-12-11T06:00:00.000Z' },
    ...items
  ];

  await monitor.checkNow({ trigger: 'schedule' });
  assert.equal(enqueued.length, 1);
  assert.deepEqual(
    enqueued[0].inputs.map(x => x.input),
    [`${BILI_PREFIX}BV1OnlyDL222/`, `${BILI_PREFIX}BV1BrandNew3/`]
  );
  assert.ok(logs.some(l => l.includes('跳过 2 条此前已转写过的视频')));
});

test('exportRecord exports only 原文 and never triggers 导读/导图 export', async t => {
  const dir = tempDir(t);
  const root = path.resolve(__dirname, '..');
  const file = path.join(root, 'qianwen-audioread-auto.js');
  const box = vm.createContext({
    require: createRequire(file),
    __dirname: root,
    process: { env: { QW_TARGET_DIR: dir, QW_V2_TASK_MODE: '1' }, argv: ['node', file], platform: process.platform },
    console: { log() {} },
    Buffer, URL, AbortController, setTimeout, clearTimeout
  });
  vm.runInContext(fs.readFileSync(file, 'utf8').split('\nmain().catch')[0], box);

  const exportedSections = [];
  box.exportedSections = exportedSections;
  box.saveSection = async (_p, _c, item, section, filename) => {
    exportedSections.push(section);
    const out = path.join(dir, filename);
    fs.writeFileSync(out, '# ' + item.stem + '\n完整原文内容');
    return out;
  };
  box.item = { stem: 'task_only_orig', sourceStem: 'task_only_orig', filePath: path.join(dir, 'task_only_orig.mp3') };
  box.page = {};
  box.context = {};

  vm.runInContext('sleep=async()=>{};exportSingleSection=saveSection;addDerivedMarkdownFromDocx=()=>{};', box);
  const out = await vm.runInContext('exportRecord(page, context, item)', box);
  assert.equal(path.basename(out), 'task_only_orig_原文.md');
  assert.deepEqual(exportedSections, ['原文']);
});

test('transcribe progress detail reports original-only export without mentioning guide', () => {
  const d1 = parseProgressLine('transcribe', 'EXPORT_SECTION 原文');
  assert.equal(d1.progressDetail, '转写已就绪，正在导出原文');
  const d2 = parseProgressLine('transcribe', 'DONE task_原文.md (1000 bytes)');
  assert.equal(d2.progressDetail, '原文已保存并核验来源');
});
