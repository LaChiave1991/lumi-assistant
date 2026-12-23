'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { resolveSource, parseBiliHtmlMetadata } = require('../lib/source-metadata.cjs');
const { enrichBilibiliItems, WebMonitor } = require('../lib/web-monitor.cjs');
const { createAdapters } = require('../lib/task-adapters.cjs');

const SAMPLE_VIDEO_PREFIX = 'https://www.bilibili.com/video/';
const SAMPLE_SPACE = 'https://space.bilibili.com/' + '3706954182559948';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v55-title-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('parseBiliHtmlMetadata extracts exact title, pages, duration and owner from __INITIAL_STATE__ or og:title', () => {
  const stateHtml = `<!doctype html><html><head><title>占位_哔哩哔哩_bilibili</title></head><body><script>window.__INITIAL_STATE__=${JSON.stringify({
    videoData: {
      title: '深度拆解：为什么大厂都在重构 Agent 工作流',
      duration: 1245,
      pubdate: 1765400000,
      owner: { name: '架构观察者' },
      pages: [{ page: 1, cid: 101, part: '上集' }, { page: 2, cid: 202, part: '下集' }]
    }
  })};(function(){})();</script></body></html>`;
  const parsed = parseBiliHtmlMetadata(stateHtml, 'BV19FWw6WEMg');
  assert.equal(parsed.title, '深度拆解：为什么大厂都在重构 Agent 工作流');
  assert.equal(parsed.author, '架构观察者');
  assert.equal(parsed.duration, 1245);
  assert.equal(parsed.pages.length, 2);
  assert.equal(parsed.pages[1].cid, 202);

  const ogHtml = '<html><head><meta property="og:title" content="AI 商业化实战 &amp; 避坑指南_哔哩哔哩_bilibili"><meta name="author" content="独立开发者"></head></html>';
  const parsedOg = parseBiliHtmlMetadata(ogHtml, 'BV19FWw6WEMg');
  assert.equal(parsedOg.title, 'AI 商业化实战 & 避坑指南');
  assert.equal(parsedOg.author, '独立开发者');
});

test('resolveSource retries Bilibili HTTP 412 / code -799 and falls back to HTML page metadata when API is rate-limited', async () => {
  // 1) Transient code -799 recovers on retry
  let apiAttempts = 0;
  const recovered = await resolveSource('BV19FWw6WEMg', {
    retrySleep: async () => {},
    fetchJson: async () => {
      apiAttempts++;
      if (apiAttempts < 2) return { code: -799, message: '请求过于频繁，请稍后再试' };
      return { code: 0, data: { title: '重试后成功拿到的原标题', owner: { name: '作者A' }, pages: [{ page: 1, cid: 11 }] } };
    }
  });
  assert.equal(apiAttempts, 2);
  assert.equal(recovered.title, '重试后成功拿到的原标题');

  // 2) Persistent HTTP 412 falls back to video page HTML __INITIAL_STATE__
  let viewCalls = 0;
  let pageCalls = 0;
  const fallbackRes = await resolveSource('https://www.bilibili.com/video/BV19FWw6WEMg?p=2', {
    retrySleep: async () => {},
    fetchResponse: async url => {
      if (String(url).includes('/x/web-interface/view')) {
        viewCalls++;
        return { status: 412, ok: false, body: { cancel: async () => {} } };
      }
      pageCalls++;
      return {
        status: 200,
        ok: true,
        text: async () => `<script>window.__INITIAL_STATE__=${JSON.stringify({
          videoData: {
            title: 'HTML 兜底还原的真实标题',
            owner: { name: '作者B' },
            pages: [{ page: 1, cid: 11, part: 'P1' }, { page: 2, cid: 22, part: 'P2' }]
          }
        })};(function(){})();</script>`
      };
    }
  });
  assert.equal(viewCalls, 3);
  assert.equal(pageCalls, 1);
  assert.equal(fallbackRes.title, 'HTML 兜底还原的真实标题');
  assert.equal(fallbackRes.sourceInfo.cid, 22);
  assert.equal(fallbackRes.sourceInfo.part, 2);
});

test('enrichBilibiliItems falls back to video HTML on persistent 412 and adapts backoff delay', async () => {
  const sleeps = [];
  const items = [
    { id: 'BV1WCyZzNEZP', url: SAMPLE_VIDEO_PREFIX + 'BV1WCyZzNEZP/', title: 'BV1WCyZzNEZP', duration: 0, publishedAtMs: null, publishedAt: '' }
  ];
  const result = await enrichBilibiliItems(items, {
    concurrency: 1,
    delayMs: 100,
    sleep: async ms => { sleeps.push(ms); },
    fetchImpl: async url => {
      if (String(url).includes('/x/web-interface/view')) {
        return { ok: false, status: 412, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '<html><head><meta property="og:title" content="通过页面兜底补全的标题_哔哩哔哩_bilibili"><meta name="author" content="测试UP"></head></html>'
      };
    }
  });
  assert.equal(result.items[0].title, '通过页面兜底补全的标题');
  assert.equal(result.author, '测试UP');
  assert.ok(sleeps.length >= 2 && sleeps[1] > sleeps[0], 'backoff delay should grow on consecutive rate limits');
});

test('WebMonitor.checkNow self-heals leftover bare-BV cached videos in batches', async t => {
  const dir = tempDir(t);
  const monitor = new WebMonitor({
    queue: { enqueue: () => ({ taskIds: [] }) },
    stateDir: dir,
    getConfig: () => ({ webMonitorUrls: [SAMPLE_SPACE] }),
    fetchFeed: async () => ({
      author: '测试博主',
      items: [
        { id: 'BV1c1GHzLE7x', url: SAMPLE_VIDEO_PREFIX + 'BV1c1GHzLE7x/', title: 'BV1c1GHzLE7x', duration: 0, publishedAtMs: null, publishedAt: '' }
      ]
    }),
    fetchImpl: async url => {
      if (String(url).includes('/x/web-interface/view')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 0, data: { title: '定时自愈补齐的视频标题', duration: 360, pubdate: 1764000000, owner: { name: '测试博主' } } })
        };
      }
      return { ok: false, status: 404, text: async () => '' };
    }
  });
  t.after(() => monitor.stop());

  await monitor.checkNow({ trigger: 'manual' });
  const target = monitor.status().targets[0];
  assert.equal(target.videos[0].title, '定时自愈补齐的视频标题');
  assert.equal(target.videos[0].duration, 360);
});

test('task-adapters metadata reuses monitorTitleHints when live metadata lookup fails completely', async t => {
  const dir = tempDir(t);
  const input = 'https://www.bilibili.com/video/BV1qatf6YEj7/';
  const app = createAdapters({
    rootDir: dir,
    browserReuse: false,
    resolveSource: async () => { throw Error('Bilibili metadata HTTP 412'); }
  });
  t.after(() => app.close());

  const task = {
    id: 'hint-task',
    input,
    kind: 'url',
    type: 'download-transcribe',
    mode: 'audio',
    outputDir: dir,
    config: {
      monitorTitleHints: {
        BV1qatf6YEj7: '监控缓存透传的真实视频标题'
      }
    }
  };
  const res = await app.metadata(task, {});
  assert.equal(res.title, '监控缓存透传的真实视频标题');
  assert.equal(res.sourceInfo.rawTitle, '监控缓存透传的真实视频标题');
  assert.equal(res.sourceInfo.titlePending, false);
});
