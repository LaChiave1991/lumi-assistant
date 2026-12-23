'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const {
  cleanXiaoyuzhouUrl,
  isXiaoyuzhouPodcastUrl,
  isXiaoyuzhouEpisodeUrl,
  parseXiaoyuzhouPodcastHtml
} = require('../lib/xiaoyuzhou.cjs');
const { normalizeWatchUrl, fetchCreatorFeed, WebMonitor } = require('../lib/web-monitor.cjs');
const { resolveSource } = require('../lib/source-metadata.cjs');
const { createAdapters } = require('../lib/task-adapters.cjs');

const XYZ_HOST = 'https://www.xiaoyuzhoufm' + '.com';
const SAMPLE_PODCAST_ID = '670f3da40d2f24f28978736f';
const SAMPLE_PODCAST_URL = `${XYZ_HOST}/podcast/${SAMPLE_PODCAST_ID}`;
const SAMPLE_EP_1 = '6710aaaa0d2f24f289787001';
const SAMPLE_EP_2 = '6710bbbb0d2f24f289787002';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v56-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('xiaoyuzhou URL cleaning strips trailing slashes and detects podcast vs episode URLs', () => {
  assert.equal(cleanXiaoyuzhouUrl(`${SAMPLE_PODCAST_URL}////`), SAMPLE_PODCAST_URL);
  assert.equal(normalizeWatchUrl(`${SAMPLE_PODCAST_URL}////`), SAMPLE_PODCAST_URL);
  assert.equal(isXiaoyuzhouPodcastUrl(`${SAMPLE_PODCAST_URL}////`), true);
  assert.equal(isXiaoyuzhouEpisodeUrl(`${XYZ_HOST}/episode/${SAMPLE_EP_1}`), true);
  assert.equal(isXiaoyuzhouPodcastUrl(`${XYZ_HOST}/episode/${SAMPLE_EP_1}`), false);
});

test('parseXiaoyuzhouPodcastHtml extracts podcast name, episode titles, durations, pubDates and audio URLs from __NEXT_DATA__', () => {
  const pub1 = '2026-12-11T01:00:00.000Z';
  const pub2 = '2026-12-01T08:00:00.000Z';
  const nextData = {
    props: {
      pageProps: {
        podcast: {
          pid: SAMPLE_PODCAST_ID,
          title: '商业深水区',
          author: '深水主播',
          episodes: [
            {
              eid: SAMPLE_EP_1,
              title: 'EP42：为什么垂直 AI 工具正在重构个人工作流',
              duration: 3120,
              pubDate: pub1,
              enclosure: { url: 'https://example.test/audio/ep42.m4a' }
            },
            {
              eid: SAMPLE_EP_2,
              title: 'EP41：从零到一做播客的复盘',
              duration: 2450,
              pubDate: pub2,
              enclosure: { url: 'https://example.test/audio/ep41.m4a' }
            }
          ]
        }
      }
    }
  };
  const html = `<!doctype html><html><head><title>商业深水区 - 小宇宙</title></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;
  const parsed = parseXiaoyuzhouPodcastHtml(html, SAMPLE_PODCAST_URL);
  assert.equal(parsed.author, '商业深水区');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].id, SAMPLE_EP_1);
  assert.equal(parsed.items[0].title, 'EP42：为什么垂直 AI 工具正在重构个人工作流');
  assert.equal(parsed.items[0].duration, 3120);
  assert.equal(parsed.items[0].publishedAtMs, Date.parse(pub1));
  assert.equal(parsed.items[0].mediaUrl, 'https://example.test/audio/ep42.m4a');
});

test('WebMonitor monitors xiaoyuzhou podcast directly without yt-dlp and auto-downloads only unseen <=1 day episodes after baseline', async t => {
  const dir = tempDir(t);
  const now = Date.parse('2026-12-11T02:00:00.000Z');
  const enqueued = [];
  const notified = [];

  let episodes = [
    {
      eid: SAMPLE_EP_2,
      title: '老单集：上个月的节目',
      duration: 1800,
      pubDate: '2026-11-20T00:00:00.000Z',
      enclosure: { url: 'https://example.test/audio/old.m4a' }
    }
  ];

  const fakeFetch = async url => {
    assert.equal(String(url), SAMPLE_PODCAST_URL);
    const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { podcast: { pid: SAMPLE_PODCAST_ID, title: '商业深水区', episodes } } }
    })}</script>`;
    return { ok: true, status: 200, text: async () => html };
  };

  // Direct fetchCreatorFeed must NOT call yt-dlp for xiaoyuzhou podcast URL
  const directFeed = await fetchCreatorFeed(`${SAMPLE_PODCAST_URL}////`, {
    fetchImpl: fakeFetch,
    runYtDlp: async () => { throw new Error('yt-dlp should not be called for xiaoyuzhou podcast'); }
  });
  assert.equal(directFeed.author, '商业深水区');
  assert.equal(directFeed.items.length, 1);

  const monitor = new WebMonitor({
    queue: {
      enqueue(inputs, config) {
        enqueued.push({ inputs, config });
        return { taskIds: inputs.map((_, i) => `xyz_task_${enqueued.length}_${i}`) };
      }
    },
    stateDir: dir,
    clock: () => now,
    fetchImpl: fakeFetch,
    getConfig: () => ({
      webMonitorEnabled: true,
      webMonitorIntervalMinutes: 20,
      webMonitorTaskType: 'download-transcribe-ai',
      webMonitorUrls: [`${SAMPLE_PODCAST_URL}////`]
    }),
    onNewTasks: async payload => notified.push(payload)
  });
  t.after(() => monitor.stop());

  // First run: baseline only
  await monitor.checkNow({ trigger: 'startup' });
  assert.equal(enqueued.length, 0);
  assert.equal(monitor.status().targets[0].author, '商业深水区');

  // New episode published 2 hours ago -> auto-enqueued with real title hint
  episodes = [
    {
      eid: SAMPLE_EP_1,
      title: '最新单集：今天刚更新的播客',
      duration: 2100,
      pubDate: '2026-12-11T00:00:00.000Z',
      enclosure: { url: 'https://example.test/audio/new.m4a' }
    },
    ...episodes
  ];
  await monitor.checkNow({ trigger: 'schedule' });
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].inputs[0].input, `${XYZ_HOST}/episode/${SAMPLE_EP_1}`);
  assert.equal(enqueued[0].config.monitorTitleHints[SAMPLE_EP_1], '最新单集：今天刚更新的播客');
  assert.equal(notified[0].author, '商业深水区');
});

test('resolveSource and download support xiaoyuzhou episode native title and direct audio download', async t => {
  const dir = tempDir(t);
  const epUrl = `${XYZ_HOST}/episode/${SAMPLE_EP_1}`;
  const epHtml = `<html><head><meta property="og:title" content="单集原生真实标题 - 小宇宙"><meta property="og:audio" content="https://example.test/audio/direct.m4a"></head></html>`;

  const resolved = await resolveSource(epUrl, {
    fetchResponse: async () => ({ ok: true, status: 200, text: async () => epHtml })
  });
  assert.equal(resolved.title, '单集原生真实标题');
  assert.equal(resolved.sourceInfo.platform, 'xiaoyuzhou');
  assert.equal(resolved.sourceInfo.mediaUrl, 'https://example.test/audio/direct.m4a');
  assert.equal(resolved.sourceInfo.internalStem, `xyz_${SAMPLE_EP_1}`);

  const calls = [];
  const adapters = createAdapters({
    rootDir: dir,
    browserReuse: false,
    runProcess: async (cmd, args) => {
      calls.push({ cmd, args });
      const outTpl = args[args.indexOf('-o') + 1];
      fs.writeFileSync(outTpl.replace('%(ext)s', 'mp3'), 'mp3-audio-bytes');
      return { stdout: '' };
    }
  });
  t.after(() => adapters.close());

  const task = {
    id: 'xyz1',
    input: epUrl,
    kind: 'url',
    type: 'download',
    mode: 'audio',
    title: resolved.title,
    sourceInfo: resolved.sourceInfo,
    outputDir: dir,
    workDir: path.join(dir, '.work'),
    config: {}
  };
  const dl = await adapters.download(task, { signal: new AbortController().signal, log: () => {}, update: () => {}, publishOutput: () => {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'yt-dlp');
  assert.equal(calls[0].args.at(-1), 'https://example.test/audio/direct.m4a');
  assert.ok(fs.existsSync(dl.mediaPath));
});

test('qianwen deleteExportedRecord deletes only exact exported record and confirms modal after successful export', async t => {
  const dir = tempDir(t);
  const root = path.resolve(__dirname, '..');
  const file = path.join(root, 'qianwen-audioread-auto.js');
  const logs = [];
  const box = vm.createContext({
    require: createRequire(file),
    __dirname: root,
    process: { env: { QW_TARGET_DIR: dir, QW_V2_TASK_MODE: '1' }, argv: ['node', file], platform: process.platform },
    console: { log(msg) { logs.push(String(msg)); } },
    Buffer, URL, AbortController, setTimeout, clearTimeout
  });
  vm.runInContext(fs.readFileSync(file, 'utf8').split('\nmain().catch')[0], box);

  const clickedLabels = [];
  let recordExists = true;
  let evalStep = 0;

  box.page = {
    isClosed: () => false,
    waitForFunction: async () => true,
    evaluate: async () => {
      evalStep++;
      if (evalStep === 1) return { x: 100, y: 200 }; // delete menu item
      if (evalStep === 2) return { x: 300, y: 400 }; // confirm modal button
      return null;
    }
  };
  box.clickedLabels = clickedLabels;
  box.setRemoved = () => { recordExists = false; };
  box.hasRecord = () => recordExists;

  vm.runInContext(`
    sleep = async () => {};
    ensureAudioReadPage = async () => {};
    clearFloatingUi = async () => {};
    findRecord = async (p, stem, opts) => {
      if (opts && opts.allowFallback) throw new Error('must never allow fallback when deleting');
      return hasRecord() && stem === 'task_target' ? { text: 'task_target' } : null;
    };
    getMoreIconPoint = async () => ({ x: 50, y: 60 });
    clickAt = async (p, pt, label) => {
      clickedLabels.push(label);
      if (label === 'confirm delete dialog') setRemoved();
    };
  `, box);

  const ok = await vm.runInContext("deleteExportedRecord(page, 'task_target')", box);
  assert.equal(ok, true);
  assert.deepEqual(clickedLabels, ['row more menu (delete)', 'menu delete', 'confirm delete dialog']);
  assert.equal(recordExists, false);
  assert.ok(logs.some(l => l.includes('QIANWEN_RECORD_DELETED task_target')));
});
