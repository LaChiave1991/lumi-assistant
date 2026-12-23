'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseGithubTarget,
  isGithubUrl,
  isGithubRepoUrl,
  isGithubUserUrl,
  normalizeGithubUrl,
  parseXHandle,
  isXUrl,
  normalizeXUrl,
  isDevSocialUrl,
  getDevSocialPlatform,
  parseRssOrAtomItems,
  fetchGithubFeed,
  fetchXFeed
} = require('../lib/github-x-monitor.cjs');
const { WebMonitor, normalizeWatchUrl } = require('../lib/web-monitor.cjs');
const { syncCreatorFeedMarkdown } = require('../lib/feed-markdown-store.cjs');
const { getRecommendations, resolveCreatorInput } = require('../lib/creator-discovery.cjs');

test('GitHub & X URL parsing and normalization work for user, repo, and handle links', () => {
  assert.deepEqual(parseGithubTarget('https://github.com/poteto/'), {
    type: 'user',
    owner: 'poteto',
    repo: '',
    url: 'https://github.com/poteto'
  });
  assert.deepEqual(parseGithubTarget('https://github.com/poteto/noodle.git'), {
    type: 'repo',
    owner: 'poteto',
    repo: 'noodle',
    url: 'https://github.com/poteto/noodle'
  });
  assert.equal(isGithubUrl('https://github.com/poteto'), true);
  assert.equal(isGithubUserUrl('https://github.com/poteto'), true);
  assert.equal(isGithubRepoUrl('https://github.com/poteto/noodle'), true);
  assert.equal(normalizeGithubUrl('https://github.com/poteto/noodle/tree/main'), 'https://github.com/poteto/noodle');
  assert.equal(normalizeWatchUrl('https://github.com/poteto/'), 'https://github.com/poteto');

  assert.equal(parseXHandle('https://x.com/poteto/status/123'), 'poteto');
  assert.equal(parseXHandle('https://twitter.com/poteto?s=20'), 'poteto');
  assert.equal(isXUrl('https://x.com/poteto'), true);
  assert.equal(normalizeXUrl('https://twitter.com/poteto/'), 'https://x.com/poteto');
  assert.equal(normalizeWatchUrl('https://twitter.com/poteto/'), 'https://x.com/poteto');

  assert.equal(isDevSocialUrl('https://github.com/poteto'), true);
  assert.equal(isDevSocialUrl('https://x.com/poteto'), true);
  assert.equal(isDevSocialUrl('https://space.bilibili.com/12345'), false);
  assert.equal(getDevSocialPlatform('https://github.com/poteto'), 'github');
  assert.equal(getDevSocialPlatform('https://x.com/poteto'), 'x');
});

test('fetchGithubFeed (user) aggregates public events and recently pushed repos as feed-only items', async () => {
  const mockFetch = async (url) => {
    if (url.endsWith('/users/poteto')) {
      return { ok: true, status: 200, json: async () => ({ login: 'poteto', name: 'Lauren Tan' }) };
    }
    if (url.includes('/events/public')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([
          {
            id: 'evt-1',
            type: 'ReleaseEvent',
            repo: { name: 'poteto/noodle' },
            created_at: '2026-12-20T10:00:00Z',
            payload: { release: { tag_name: 'v0.9.0', name: 'Noodle v0.9', html_url: 'https://github.com/poteto/noodle/releases/tag/v0.9.0' } }
          },
          {
            id: 'evt-2',
            type: 'PushEvent',
            repo: { name: 'poteto/noodle' },
            created_at: '2026-12-19T08:00:00Z',
            payload: { ref: 'refs/heads/main', commits: [{ sha: 'abcdef123456', message: 'feat: skill orchestration' }] }
          }
        ])
      };
    }
    if (url.includes('/repos?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([
          {
            id: 42,
            full_name: 'poteto/noodle',
            description: 'Orchestrate agents using skills',
            html_url: 'https://github.com/poteto/noodle',
            pushed_at: '2026-12-18T12:00:00Z',
            stargazers_count: 1200,
            fork: false
          }
        ])
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const feed = await fetchGithubFeed('https://github.com/poteto', { fetchImpl: mockFetch, limit: 10 });
  assert.equal(feed.platform, 'github');
  assert.match(feed.author, /Lauren Tan/);
  assert.ok(feed.items.length >= 2);
  assert.equal(feed.items[0].isFeedOnly, true);
  assert.equal(feed.items[0].platform, 'github');
  assert.equal(feed.items[0].url, 'https://github.com/poteto/noodle/releases/tag/v0.9.0');
});

test('fetchGithubFeed (repo) combines releases and commits in reverse chronological order', async () => {
  const mockFetch = async (url) => {
    if (url.endsWith('/repos/poteto/noodle')) {
      return { ok: true, status: 200, json: async () => ({ full_name: 'poteto/noodle', description: 'Agent orchestrator' }) };
    }
    if (url.includes('/releases?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([
          { id: 101, tag_name: 'v1.0.0', name: 'First Stable', html_url: 'https://github.com/poteto/noodle/releases/tag/v1.0.0', published_at: '2026-12-21T01:00:00Z', body: 'Stable release' }
        ])
      };
    }
    if (url.includes('/commits?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([
          { sha: '1234567890abcdef', html_url: 'https://github.com/poteto/noodle/commit/1234567', commit: { message: 'fix: parser edge case', author: { date: '2026-12-20T01:00:00Z' } } }
        ])
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const feed = await fetchGithubFeed('https://github.com/poteto/noodle', { fetchImpl: mockFetch, limit: 10 });
  assert.equal(feed.author, 'poteto/noodle');
  assert.equal(feed.items.length, 2);
  assert.equal(feed.items[0].kind, 'release');
  assert.equal(feed.items[1].kind, 'commit');
  assert.equal(feed.items[0].isFeedOnly, true);
});

test('parseRssOrAtomItems and fetchXFeed parse RSS XML and handle unreachable sources gracefully', async () => {
  const sampleRss = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel><title>@poteto</title>
    <item>
      <title><![CDATA[Shipping noodle v0.9 today!]]></title>
      <link>https://nitter.gq/poteto/status/999001#m</link>
      <guid>https://nitter.gq/poteto/status/999001#m</guid>
      <pubDate>Sun, 20 Dec 2026 12:00:00 GMT</pubDate>
      <description><![CDATA[Check out github.com/poteto/noodle]]></description>
    </item>
  </channel></rss>`;

  const parsed = parseRssOrAtomItems(sampleRss, 'https://x.com/poteto', '@poteto');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].platform, 'x');
  assert.equal(parsed[0].isFeedOnly, true);
  assert.equal(parsed[0].id, 'x-999001');
  assert.equal(parsed[0].url, 'https://x.com/poteto/status/999001');

  const okFeed = await fetchXFeed('https://x.com/poteto', {
    xRssTemplate: 'https://rss.example.com/{handle}',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => sampleRss })
  });
  assert.equal(okFeed.author, '@poteto');
  assert.equal(okFeed.items.length, 1);

  await assert.rejects(
    () => fetchXFeed('https://x.com/poteto', {
      fetchImpl: async () => ({ ok: false, status: 503, text: async () => '' })
    }),
    /LUMI_X_RSS_TEMPLATE/
  );
});

test('WebMonitor.checkNow skips yt-dlp queue enqueue for GitHub/X feed-only targets and notifies onNewTasks', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v20-monitor-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));

  const enqueued = [];
  const notified = [];
  let runCount = 0;
  const nowMs = Date.parse('2026-12-21T10:00:00Z');

  const monitor = new WebMonitor({
    stateDir,
    clock: () => nowMs,
    getConfig: () => ({
      webMonitorEnabled: true,
      webMonitorUrls: ['https://github.com/poteto'],
      webMonitorTaskType: 'download-transcribe-ai'
    }),
    queue: {
      snapshot: () => ({ tasks: [] }),
      enqueue: (...args) => { enqueued.push(args); return { taskIds: ['should-not-happen'] }; }
    },
    fetchFeed: async () => {
      runCount += 1;
      if (runCount === 1) {
        return {
          author: 'Lauren Tan (@poteto)',
          platform: 'github',
          items: [{ id: 'gh-1', title: 'Initial release', url: 'https://github.com/poteto/noodle/releases/tag/v0.1', publishedAtMs: nowMs - 3600_000, publishedAt: '2026-12-21T09:00:00Z', isFeedOnly: true, platform: 'github' }]
        };
      }
      return {
        author: 'Lauren Tan (@poteto)',
        platform: 'github',
        items: [
          { id: 'gh-2', title: 'New release v0.2', url: 'https://github.com/poteto/noodle/releases/tag/v0.2', publishedAtMs: nowMs - 60_000, publishedAt: '2026-12-21T09:59:00Z', isFeedOnly: true, platform: 'github' },
          { id: 'gh-1', title: 'Initial release', url: 'https://github.com/poteto/noodle/releases/tag/v0.1', publishedAtMs: nowMs - 3600_000, publishedAt: '2026-12-21T09:00:00Z', isFeedOnly: true, platform: 'github' }
        ]
      };
    },
    onNewTasks: async (payload) => { notified.push(payload); }
  });

  // First check builds baseline without notification
  await monitor.checkNow({ force: true });
  assert.equal(enqueued.length, 0);
  assert.equal(notified.length, 0);

  // Second check detects new item -> must NOT enqueue video download, must notify feed-only
  await monitor.checkNow({ force: true });
  assert.equal(enqueued.length, 0);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].isFeedOnly, true);
  assert.deepEqual(notified[0].taskIds, []);
  assert.equal(notified[0].items.length, 1);
  assert.equal(notified[0].items[0].id, 'gh-2');
});

test('creator-discovery includes 土豆姐 (poteto) curated sources and resolves GitHub/X URLs directly', async () => {
  const curated = getRecommendations({ platform: 'all', category: 'tech-ai' });
  const potetoItems = curated.items.filter(i => /poteto/i.test(i.url));
  assert.ok(potetoItems.length >= 3, 'should include poteto GitHub user, noodle repo, and X handle');

  const resolvedGh = await resolveCreatorInput('https://github.com/poteto/noodle');
  assert.equal(resolvedGh.items.length, 1);
  assert.equal(resolvedGh.items[0].platform, 'github');
  assert.equal(resolvedGh.items[0].url, 'https://github.com/poteto/noodle');

  const resolvedX = await resolveCreatorInput('https://twitter.com/poteto');
  assert.equal(resolvedX.items.length, 1);
  assert.equal(resolvedX.items[0].platform, 'x');
  assert.equal(resolvedX.items[0].url, 'https://x.com/poteto');
});

test('syncCreatorFeedMarkdown and WebMonitor consolidate text posts into one deduplicated MD per creator', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v20-md-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const outputDir = path.join(tmpDir, 'out');
  const stateDir = path.join(tmpDir, 'state');

  // First write: 1 older post
  const r1 = syncCreatorFeedMarkdown({
    targetUrl: 'https://x.com/poteto',
    author: '@poteto',
    platform: 'x',
    outputDir,
    stateDir,
    nowIso: '2026-12-20T12:00:00Z',
    items: [
      { id: 'x-100', title: 'Older post', summary: 'Older body', url: 'https://x.com/poteto/status/100', publishedAtMs: Date.parse('2026-12-20T10:00:00Z'), kind: 'post' }
    ]
  });
  assert.equal(path.basename(r1.filePath), 'X_poteto.md');
  assert.equal(r1.totalCount, 1);

  // Second write: older post fell off API window, new post arrived -> must preserve older post AND append new post without duplication
  const r2 = syncCreatorFeedMarkdown({
    targetUrl: 'https://x.com/poteto',
    author: '@poteto',
    platform: 'x',
    outputDir,
    stateDir,
    nowIso: '2026-12-21T12:00:00Z',
    items: [
      { id: 'x-200', title: 'Newest post', summary: 'Shift left tip', url: 'https://x.com/poteto/status/200', publishedAtMs: Date.parse('2026-12-21T10:00:00Z'), kind: 'post' }
    ]
  });
  assert.equal(r2.filePath, r1.filePath);
  assert.equal(r2.totalCount, 2);
  assert.equal(r2.addedCount, 1);

  const md = fs.readFileSync(r2.filePath, 'utf8');
  assert.match(md, /# @poteto · 文字动态合集/);
  assert.match(md, /累计收录\*\*：2 条/);
  assert.ok(md.indexOf('Newest post') < md.indexOf('Older post'), 'newest post should appear first');
  assert.match(md, /Shift left tip/);
  assert.match(md, /Older body/);

  // WebMonitor.checkNow automatically writes and exposes markdownPath
  const nowMs = Date.parse('2026-12-21T12:00:00Z');
  const monitor = new WebMonitor({
    stateDir,
    clock: () => nowMs,
    getConfig: () => ({
      outputDir,
      webMonitorEnabled: true,
      webMonitorUrls: ['https://github.com/poteto']
    }),
    queue: { snapshot: () => ({ tasks: [] }), enqueue: () => ({ taskIds: [] }) },
    fetchFeed: async () => ({
      author: 'lauren (@poteto)',
      platform: 'github',
      items: [{ id: 'gh-99', title: 'Release v1.0', summary: 'Big launch', url: 'https://github.com/poteto/noodle/releases/tag/v1.0', publishedAtMs: nowMs - 1000, kind: 'release', isFeedOnly: true, platform: 'github' }]
    })
  });
  await monitor.checkNow();
  const status = monitor.status();
  const ghTarget = status.targets.find(x => x.url === 'https://github.com/poteto');
  assert.ok(ghTarget?.markdownPath && fs.existsSync(ghTarget.markdownPath));
  assert.equal(path.basename(ghTarget.markdownPath), 'GitHub_poteto.md');
  assert.match(fs.readFileSync(ghTarget.markdownPath, 'utf8'), /Release v1\.0/);
});
