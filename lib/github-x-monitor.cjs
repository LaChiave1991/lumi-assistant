'use strict';

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_UA = 'LumiAssistant/2.0 (https://github.com/)';

const GITHUB_RESERVED_PATHS = new Set([
  'about', 'collections', 'contact', 'customer-stories', 'enterprise',
  'events', 'explore', 'features', 'gist', 'issues', 'join', 'login',
  'logout', 'marketplace', 'new', 'notifications', 'orgs', 'pricing',
  'pulls', 'readme', 'search', 'security', 'settings', 'signup',
  'sponsors', 'stars', 'team', 'topics', 'trending', 'users', 'watching'
]);

const X_RESERVED_PATHS = new Set([
  'compose', 'explore', 'hashtag', 'home', 'i', 'intent', 'login',
  'logout', 'messages', 'notifications', 'search', 'settings', 'share',
  'signup', 'tos', 'privacy'
]);

function decodeXmlEntities(input) {
  return String(input || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&amp;/g, '&');
}

function stripHtmlTags(input) {
  return decodeXmlEntities(String(input || ''))
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseGithubTarget(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (!/^(?:www\.)?github\.com$/i.test(url.hostname)) return null;
    const segments = url.pathname.split('/').map(s => s.trim()).filter(Boolean);
    if (!segments.length) return null;
    const owner = segments[0];
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return null;
    if (GITHUB_RESERVED_PATHS.has(owner.toLowerCase())) return null;
    if (segments.length === 1) {
      return { type: 'user', owner, repo: '', url: `https://github.com/${owner}` };
    }
    const rawRepo = segments[1].replace(/\.git$/i, '');
    if (!rawRepo || !/^[A-Za-z0-9._-]{1,100}$/.test(rawRepo)) {
      return { type: 'user', owner, repo: '', url: `https://github.com/${owner}` };
    }
    if (['repositories', 'stars', 'followers', 'following', 'projects', 'packages'].includes(rawRepo.toLowerCase())) {
      return { type: 'user', owner, repo: '', url: `https://github.com/${owner}` };
    }
    return {
      type: 'repo',
      owner,
      repo: rawRepo,
      url: `https://github.com/${owner}/${rawRepo}`
    };
  } catch {
    return null;
  }
}

function isGithubUrl(raw) {
  return Boolean(parseGithubTarget(raw));
}

function isGithubRepoUrl(raw) {
  return parseGithubTarget(raw)?.type === 'repo';
}

function isGithubUserUrl(raw) {
  return parseGithubTarget(raw)?.type === 'user';
}

function normalizeGithubUrl(raw) {
  return parseGithubTarget(raw)?.url || null;
}

function parseXHandle(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/^@[A-Za-z0-9_]{1,15}$/.test(text)) return text.slice(1);
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    if (!/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/i.test(url.hostname)) return '';
    const segments = url.pathname.split('/').map(s => s.trim()).filter(Boolean);
    if (!segments.length) return '';
    const handle = segments[0].replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) return '';
    if (X_RESERVED_PATHS.has(handle.toLowerCase())) return '';
    return handle;
  } catch {
    return '';
  }
}

function isXUrl(raw) {
  return Boolean(parseXHandle(raw) && /^https?:\/\//i.test(String(raw || '').trim()));
}

function normalizeXUrl(raw) {
  const handle = parseXHandle(raw);
  return handle ? `https://x.com/${handle}` : null;
}

function isDevSocialUrl(raw) {
  return isGithubUrl(raw) || isXUrl(raw);
}

function getDevSocialPlatform(raw) {
  if (isGithubUrl(raw)) return 'github';
  if (isXUrl(raw)) return 'x';
  return '';
}

function toTimestampMs(value) {
  if (!value) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 100000000000 ? value : value * 1000;
  }
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function buildGithubHeaders(token = '') {
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': GITHUB_UA,
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const cleanToken = String(token || process.env.GITHUB_TOKEN || '').trim();
  if (cleanToken) headers.Authorization = `Bearer ${cleanToken}`;
  return headers;
}

async function fetchJson(url, { fetchImpl = globalThis.fetch, headers = {}, timeoutMs = 15000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前环境缺少 fetch 实现');
  const res = await fetchImpl(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    const rateRemaining = res.headers?.get?.('x-ratelimit-remaining');
    if (res.status === 403 && rateRemaining === '0') {
      throw new Error('GitHub API 匿名请求已达每小时上限（可在环境变量设置 GITHUB_TOKEN 提升配额）');
    }
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

function formatGithubEventItem(ev, fallbackAuthor = '') {
  if (!ev || typeof ev !== 'object') return null;
  const repoName = String(ev.repo?.name || '').trim();
  const type = String(ev.type || '').trim();
  const payload = ev.payload || {};
  const publishedAtMs = toTimestampMs(ev.created_at);
  const publishedAt = Number.isFinite(publishedAtMs) ? new Date(publishedAtMs).toISOString() : '';
  const id = `gh-ev-${String(ev.id || '').trim() || `${type}-${repoName}-${ev.created_at || ''}`}`;
  const author = String(ev.actor?.login || fallbackAuthor || '').trim();

  if (type === 'ReleaseEvent' && payload.release) {
    const rel = payload.release;
    const tag = String(rel.tag_name || rel.name || '新版本').trim();
    const title = `[Release] ${repoName} ${tag}`.trim();
    const summary = stripHtmlTags(rel.body || rel.name || '').slice(0, 180);
    return {
      id,
      url: String(rel.html_url || `https://github.com/${repoName}/releases`).trim(),
      title,
      summary,
      publishedAtMs,
      publishedAt,
      duration: 0,
      platform: 'github',
      kind: 'release',
      author,
      isFeedOnly: true
    };
  }
  if (type === 'PushEvent') {
    const commits = Array.isArray(payload.commits) ? payload.commits : [];
    const firstMsg = String(commits[0]?.message || '').split(/\r?\n/)[0].trim();
    const count = Number(payload.size || payload.distinct_size || commits.length || 1);
    const branch = String(payload.ref || '').replace(/^refs\/heads\//, '').trim();
    const sha = String(payload.head || commits[0]?.sha || '').trim();
    const title = firstMsg
      ? `[Push] ${repoName}${branch ? ` (${branch})` : ''} · ${firstMsg}`
      : `[Push] ${repoName}${branch ? ` (${branch})` : ''} 更新 ${count} 个提交`;
    const url = sha && repoName
      ? `https://github.com/${repoName}/commit/${sha}`
      : `https://github.com/${repoName}`;
    return {
      id,
      url,
      title: title.slice(0, 160),
      summary: count > 1 ? `本次推送包含 ${count} 个提交` : '',
      publishedAtMs,
      publishedAt,
      duration: 0,
      platform: 'github',
      kind: 'push',
      author,
      isFeedOnly: true
    };
  }
  if (type === 'CreateEvent') {
    const refType = String(payload.ref_type || 'repository').trim();
    const ref = String(payload.ref || '').trim();
    const title = refType === 'repository'
      ? `[新建仓库] ${repoName}`
      : `[新建${refType}] ${repoName}${ref ? ` · ${ref}` : ''}`;
    return {
      id,
      url: `https://github.com/${repoName}`,
      title,
      summary: stripHtmlTags(payload.description || '').slice(0, 180),
      publishedAtMs,
      publishedAt,
      duration: 0,
      platform: 'github',
      kind: 'create',
      author,
      isFeedOnly: true
    };
  }
  if (type === 'PullRequestEvent' && payload.pull_request) {
    const pr = payload.pull_request;
    const action = String(payload.action || 'updated').trim();
    const title = `[PR ${action}] ${repoName}#${pr.number || ''} ${String(pr.title || '').trim()}`.trim();
    return {
      id,
      url: String(pr.html_url || `https://github.com/${repoName}/pulls`).trim(),
      title: title.slice(0, 160),
      summary: stripHtmlTags(pr.body || '').slice(0, 180),
      publishedAtMs,
      publishedAt,
      duration: 0,
      platform: 'github',
      kind: 'pr',
      author,
      isFeedOnly: true
    };
  }
  return null;
}

async function fetchGithubUserFeed(owner, { fetchImpl = globalThis.fetch, limit = 20, timeoutMs = 15000, githubToken = '' } = {}) {
  const headers = buildGithubHeaders(githubToken);
  const encoded = encodeURIComponent(owner);
  const [profileRes, eventsRes, reposRes] = await Promise.allSettled([
    fetchJson(`${GITHUB_API_BASE}/users/${encoded}`, { fetchImpl, headers, timeoutMs }),
    fetchJson(`${GITHUB_API_BASE}/users/${encoded}/events/public?per_page=25`, { fetchImpl, headers, timeoutMs }),
    fetchJson(`${GITHUB_API_BASE}/users/${encoded}/repos?sort=pushed&direction=desc&per_page=10`, { fetchImpl, headers, timeoutMs })
  ]);

  if (eventsRes.status === 'rejected' && reposRes.status === 'rejected') {
    throw new Error(`GitHub 用户抓取失败（${owner}）：${eventsRes.reason?.message || reposRes.reason?.message || '网络异常'}`);
  }

  const profile = profileRes.status === 'fulfilled' ? profileRes.value : {};
  const displayName = String(profile?.name || '').trim();
  const author = displayName ? `${displayName} (@${owner})` : `@${owner}`;
  const avatar = String(profile?.avatar_url || '').trim();
  const items = [];
  const seen = new Set();

  if (eventsRes.status === 'fulfilled' && Array.isArray(eventsRes.value)) {
    for (const ev of eventsRes.value) {
      const formatted = formatGithubEventItem(ev, owner);
      if (!formatted || seen.has(formatted.id)) continue;
      if (avatar && !formatted.cover) formatted.cover = avatar;
      seen.add(formatted.id);
      items.push(formatted);
    }
  }

  if (reposRes.status === 'fulfilled' && Array.isArray(reposRes.value)) {
    for (const repo of reposRes.value) {
      const fullName = String(repo?.full_name || '').trim();
      const pushedAtMs = toTimestampMs(repo?.pushed_at || repo?.updated_at);
      if (!fullName || !Number.isFinite(pushedAtMs)) continue;
      const dayKey = new Date(pushedAtMs).toISOString().slice(0, 10);
      const id = `gh-repo-${fullName.replace(/[^A-Za-z0-9._-]/g, '_')}-${dayKey}`;
      if (seen.has(id)) continue;
      const stars = Number(repo?.stargazers_count) || 0;
      const desc = String(repo?.description || '').trim();
      const lang = String(repo?.language || '').trim();
      items.push({
        id,
        url: String(repo?.html_url || `https://github.com/${fullName}`).trim(),
        title: `[仓库更新] ${fullName}${stars ? ` ★${stars}` : ''}`,
        summary: [lang, desc].filter(Boolean).join(' · ').slice(0, 180),
        publishedAtMs: pushedAtMs,
        publishedAt: new Date(pushedAtMs).toISOString(),
        duration: 0,
        platform: 'github',
        kind: 'repo',
        author,
        ...(avatar ? { cover: avatar } : {}),
        isFeedOnly: true
      });
      seen.add(id);
    }
  }

  items.sort((a, b) => (Number(b.publishedAtMs) || 0) - (Number(a.publishedAtMs) || 0));
  const capped = limit > 0 ? items.slice(0, limit) : items;
  return { author, items: capped, platform: 'github' };
}

async function fetchGithubRepoFeed(owner, repo, { fetchImpl = globalThis.fetch, limit = 20, timeoutMs = 15000, githubToken = '' } = {}) {
  const headers = buildGithubHeaders(githubToken);
  const full = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const [repoRes, releasesRes, commitsRes] = await Promise.allSettled([
    fetchJson(`${GITHUB_API_BASE}/repos/${full}`, { fetchImpl, headers, timeoutMs }),
    fetchJson(`${GITHUB_API_BASE}/repos/${full}/releases?per_page=8`, { fetchImpl, headers, timeoutMs }),
    fetchJson(`${GITHUB_API_BASE}/repos/${full}/commits?per_page=12`, { fetchImpl, headers, timeoutMs })
  ]);

  if (releasesRes.status === 'rejected' && commitsRes.status === 'rejected') {
    throw new Error(`GitHub 仓库抓取失败（${owner}/${repo}）：${releasesRes.reason?.message || commitsRes.reason?.message || '网络异常'}`);
  }

  const repoMeta = repoRes.status === 'fulfilled' ? repoRes.value : {};
  const avatar = String(repoMeta?.owner?.avatar_url || '').trim();
  const author = `${owner}/${repo}`;
  const items = [];
  const seen = new Set();

  if (releasesRes.status === 'fulfilled' && Array.isArray(releasesRes.value)) {
    for (const rel of releasesRes.value) {
      const tag = String(rel?.tag_name || rel?.name || '').trim();
      const id = `gh-rel-${owner}-${repo}-${String(rel?.id || tag)}`;
      if (seen.has(id)) continue;
      const publishedAtMs = toTimestampMs(rel?.published_at || rel?.created_at);
      items.push({
        id,
        url: String(rel?.html_url || `https://github.com/${owner}/${repo}/releases`).trim(),
        title: `[Release] ${tag || '新版本'}${rel?.name && rel.name !== tag ? ` · ${rel.name}` : ''}`.slice(0, 160),
        summary: stripHtmlTags(rel?.body || '').slice(0, 180),
        publishedAtMs,
        publishedAt: Number.isFinite(publishedAtMs) ? new Date(publishedAtMs).toISOString() : '',
        duration: 0,
        platform: 'github',
        kind: 'release',
        author,
        ...(avatar ? { cover: avatar } : {}),
        isFeedOnly: true
      });
      seen.add(id);
    }
  }

  if (commitsRes.status === 'fulfilled' && Array.isArray(commitsRes.value)) {
    for (const entry of commitsRes.value) {
      const sha = String(entry?.sha || '').trim();
      if (!sha) continue;
      const shortSha = sha.slice(0, 7);
      const id = `gh-commit-${owner}-${repo}-${shortSha}`;
      if (seen.has(id)) continue;
      const rawMsg = String(entry?.commit?.message || '').trim();
      const headline = rawMsg.split(/\r?\n/)[0].trim() || shortSha;
      const publishedAtMs = toTimestampMs(entry?.commit?.author?.date || entry?.commit?.committer?.date);
      const committer = String(entry?.author?.login || entry?.commit?.author?.name || owner).trim();
      items.push({
        id,
        url: String(entry?.html_url || `https://github.com/${owner}/${repo}/commit/${sha}`).trim(),
        title: `[Commit ${shortSha}] ${headline}`.slice(0, 160),
        summary: committer ? `提交者：${committer}` : '',
        publishedAtMs,
        publishedAt: Number.isFinite(publishedAtMs) ? new Date(publishedAtMs).toISOString() : '',
        duration: 0,
        platform: 'github',
        kind: 'commit',
        author,
        ...(avatar ? { cover: avatar } : {}),
        isFeedOnly: true
      });
      seen.add(id);
    }
  }

  items.sort((a, b) => (Number(b.publishedAtMs) || 0) - (Number(a.publishedAtMs) || 0));
  const capped = limit > 0 ? items.slice(0, limit) : items;
  return { author, items: capped, platform: 'github' };
}

async function fetchGithubFeed(targetUrl, options = {}) {
  const parsed = parseGithubTarget(targetUrl);
  if (!parsed) throw new Error('无效的 GitHub 链接。');
  if (parsed.type === 'repo') {
    return fetchGithubRepoFeed(parsed.owner, parsed.repo, options);
  }
  return fetchGithubUserFeed(parsed.owner, options);
}

function extractXmlTag(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  return String(block || '').match(re)?.[1] || '';
}

function normalizeXStatusUrl(link, fallbackUrl) {
  const raw = String(link || '').trim();
  if (!/^https?:\/\//i.test(raw)) return fallbackUrl;
  const m = raw.match(/^https?:\/\/[^/]+\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/i);
  if (m) return `https://x.com/${m[1]}/status/${m[2]}`;
  return raw;
}

function parseRssOrAtomItems(xml, sourceUrl, authorFallback = '') {
  const raw = String(xml || '');
  const items = [];
  const rssBlocks = [...raw.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map(m => m[1]);
  const atomBlocks = rssBlocks.length
    ? []
    : [...raw.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].map(m => m[1]);
  const blocks = rssBlocks.length ? rssBlocks : atomBlocks;

  for (const block of blocks) {
    const rawTitle = extractXmlTag(block, 'title');
    const rawDesc = extractXmlTag(block, 'description') || extractXmlTag(block, 'content') || extractXmlTag(block, 'summary');
    let link = stripHtmlTags(extractXmlTag(block, 'link'));
    if (!link) {
      link = String(block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || '').trim();
    }
    const guid = stripHtmlTags(extractXmlTag(block, 'guid') || extractXmlTag(block, 'id'));
    const pubRaw = stripHtmlTags(extractXmlTag(block, 'pubDate') || extractXmlTag(block, 'published') || extractXmlTag(block, 'updated'));
    const publishedAtMs = toTimestampMs(pubRaw);
    const title = stripHtmlTags(rawTitle) || stripHtmlTags(rawDesc).slice(0, 100);
    if (!title && !link) continue;
    const canonicalLink = normalizeXStatusUrl(link, sourceUrl);
    const statusIdMatch = canonicalLink.match(/\/status\/(\d+)/i) || guid.match(/\/status\/(\d+)/i);
    const idSource = statusIdMatch ? statusIdMatch[1] : (guid || canonicalLink || `${title}-${pubRaw}`);
    const id = `x-${idSource.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)}`;
    items.push({
      id,
      url: canonicalLink,
      title: title.slice(0, 160),
      summary: stripHtmlTags(rawDesc).slice(0, 220),
      publishedAtMs,
      publishedAt: Number.isFinite(publishedAtMs) ? new Date(publishedAtMs).toISOString() : '',
      duration: 0,
      platform: 'x',
      kind: 'post',
      author: authorFallback,
      isFeedOnly: true
    });
  }
  items.sort((a, b) => (Number(b.publishedAtMs) || 0) - (Number(a.publishedAtMs) || 0));
  return items;
}

const X_MIRROR_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function buildXCandidateRssUrls(handle, customTemplate = '') {
  const urls = [];
  const tpl = String(customTemplate || process.env.LUMI_X_RSS_TEMPLATE || '').trim();
  if (tpl && tpl.includes('{handle}')) {
    urls.push(tpl.replace(/\{handle\}/g, encodeURIComponent(handle)));
  }
  urls.push(
    `https://nitter.mie.foundation/${encodeURIComponent(handle)}/rss`,
    `https://xcopy.uk/${encodeURIComponent(handle)}/rss`
  );
  return [...new Set(urls)];
}

async function fetchXFeed(targetUrl, { fetchImpl = globalThis.fetch, limit = 20, timeoutMs = 12000, xRssTemplate = '' } = {}) {
  const handle = parseXHandle(targetUrl);
  if (!handle) throw new Error('无效的 X / Twitter 用户链接。');
  if (typeof fetchImpl !== 'function') throw new Error('当前环境缺少 fetch 实现');
  const author = `@${handle}`;
  const canonicalUrl = `https://x.com/${handle}`;
  const candidates = buildXCandidateRssUrls(handle, xRssTemplate);
  const errors = [];

  for (const feedUrl of candidates) {
    try {
      const res = await fetchImpl(feedUrl, {
        headers: { 'User-Agent': X_MIRROR_UA, 'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) {
        errors.push(`${new URL(feedUrl).hostname}(HTTP ${res.status})`);
        continue;
      }
      const xml = await res.text();
      const items = parseRssOrAtomItems(xml, canonicalUrl, author);
      if (items.length) {
        return { author, items: limit > 0 ? items.slice(0, limit) : items, platform: 'x' };
      }
      errors.push(`${new URL(feedUrl).hostname}(空内容)`);
    } catch (err) {
      errors.push(`${String(err?.message || err).slice(0, 60)}`);
    }
  }

  throw new Error(`X (@${handle}) 免登录源暂不可达（${errors.slice(0, 2).join('；')}）。可点击 ↗ 打开主页，或设置环境变量 LUMI_X_RSS_TEMPLATE 接入自有 RSSHub/Nitter 源。`);
}

async function fetchDevSocialFeed(targetUrl, options = {}) {
  if (isGithubUrl(targetUrl)) return fetchGithubFeed(targetUrl, options);
  if (isXUrl(targetUrl)) return fetchXFeed(targetUrl, options);
  throw new Error('不支持的开发者/社交媒体链接。');
}

module.exports = {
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
  formatGithubEventItem,
  parseRssOrAtomItems,
  fetchGithubUserFeed,
  fetchGithubRepoFeed,
  fetchGithubFeed,
  fetchXFeed,
  fetchDevSocialFeed
};
