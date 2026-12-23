'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const { readJson, writeJson, objectState } = require('./json-state-store.cjs');
const { parseBiliHtmlMetadata } = require('./source-metadata.cjs');
const {
  isXiaoyuzhouPodcastUrl,
  isXiaoyuzhouEpisodeUrl,
  fetchXiaoyuzhouPodcastFeed,
  fetchXiaoyuzhouEpisode
} = require('./xiaoyuzhou.cjs');
const { resolveCreatorTemplateConfig } = require('./prompt-templates.cjs');
const {
  isGithubUrl,
  isXUrl,
  isDevSocialUrl,
  getDevSocialPlatform,
  normalizeGithubUrl,
  normalizeXUrl,
  fetchDevSocialFeed
} = require('./github-x-monitor.cjs');
const { syncCreatorFeedMarkdown } = require('./feed-markdown-store.cjs');

const DEFAULT_WATCH_URLS = ['https://space.bilibili.com/3706954182559948'];
const DEFAULT_INTERVAL_MINUTES = 20;
const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 1440;
const RECENT_AUTO_DOWNLOAD_WINDOW_MS = 72 * 60 * 60 * 1000;
const DEFAULT_MONITOR_VIDEO_LIMIT = 20;
const MAX_SEEN_PER_TARGET = 1000;
const MAX_CACHED_VIDEOS = 1000;

function normalizeWatchUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (/^\d{5,16}$/.test(text)) {
    return `https://space.bilibili.com/${text}`;
  }
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|spm_id_from|spm|from|share_|vd_source|buvid|is_story_h5|plat_id|unique_k|trackid)/i.test(key)) url.searchParams.delete(key);
    }
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    if (/(?:^|\.)space\.bilibili\.com$/i.test(url.hostname)) {
      const mid = url.pathname.match(/^\/(\d+)(?:\/(?:video|dynamic|lists|upload\/video))?$/i)?.[1];
      if (mid) return `https://space.bilibili.com/${mid}`;
    }
    const ghNormalized = normalizeGithubUrl(url.href);
    if (ghNormalized) return ghNormalized;
    const xNormalized = normalizeXUrl(url.href);
    if (xNormalized) return xNormalized;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function parseWatchUrls(input) {
  const rawList = Array.isArray(input)
    ? input
    : String(input || '').split(/[\r\n,;，；]+/);
  const result = [];
  for (const entry of rawList) {
    const clean = normalizeWatchUrl(entry);
    if (clean && !result.includes(clean)) result.push(clean);
  }
  return result;
}

function normalizeIntervalMinutes(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_INTERVAL_MINUTES;
  return Math.max(MIN_INTERVAL_MINUTES, Math.min(MAX_INTERVAL_MINUTES, Math.round(num)));
}

function normalizeMonitorConfig(config = {}) {
  const hasExplicitUrls = Object.prototype.hasOwnProperty.call(config, 'webMonitorUrls');
  const urls = hasExplicitUrls ? parseWatchUrls(config.webMonitorUrls) : [...DEFAULT_WATCH_URLS];
  const taskType = config.webMonitorTaskType === 'download-transcribe' ? 'download-transcribe' : 'download-transcribe-ai';
  return {
    enabled: config.webMonitorEnabled !== false,
    intervalMinutes: normalizeIntervalMinutes(config.webMonitorIntervalMinutes),
    urls,
    taskType
  };
}

function monitorStateSchema(value) {
  objectState(value);
  if (value.targets !== undefined && (typeof value.targets !== 'object' || value.targets === null || Array.isArray(value.targets))) {
    throw new Error('Invalid web monitor state: targets');
  }
  return value;
}

function defaultRunYtDlp(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { windowsHide: true, shell: false, encoding: 'utf8', timeout: options.timeoutMs || 60000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr }))
    );
  });
}

function canonicalItemUrl(entry, targetUrl) {
  const rawUrl = String(entry?.webpage_url || entry?.url || '').trim();
  const id = String(entry?.id || '').trim();
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  if (/^BV[0-9A-Za-z]{10}$/.test(id)) return `https://www.bilibili.com/video/${id}/`;
  if (/^BV[0-9A-Za-z]{10}$/.test(rawUrl)) return `https://www.bilibili.com/video/${rawUrl}/`;
  if (/youtube\.com|youtu\.be/i.test(targetUrl) && /^[A-Za-z0-9_-]{11}$/.test(id)) {
    return `https://www.youtube.com/watch?v=${id}`;
  }
  if (rawUrl) {
    try { return new URL(rawUrl, targetUrl).href; } catch {}
  }
  return null;
}

function extractPublishedInfo(entry) {
  const ts = Number(entry?.timestamp || entry?.release_timestamp || entry?.created || 0);
  if (Number.isFinite(ts) && ts > 1000000000) {
    const ms = ts > 100000000000 ? ts : ts * 1000;
    return { publishedAtMs: ms, publishedAt: new Date(ms).toISOString() };
  }
  const uploadDate = String(entry?.upload_date || '').trim();
  if (/^\d{8}$/.test(uploadDate)) {
    return { publishedAtMs: null, publishedAt: `${uploadDate.slice(0, 4)}-${uploadDate.slice(4, 6)}-${uploadDate.slice(6, 8)}` };
  }
  return { publishedAtMs: null, publishedAt: '' };
}

function normalizeCoverUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) return 'https:' + text;
  if (/^http:\/\//i.test(text)) return 'https://' + text.slice(7);
  return /^https:\/\//i.test(text) ? text : '';
}

function cleanAuthorName(raw, fallbackUrl = '') {
  let name = String(raw || '').trim();
  name = name.replace(/(?:的个人空间|的投稿视频|的频道).*$/i, '').trim();
  name = name.replace(/\s*[-–—|·]\s*.*(?:个人主页|bilibili|哔哩哔哩|youtube|视频|投稿|主页|space).*$/i, '').trim();
  name = name.replace(/(?:的个人空间|的投稿视频|的频道|个人主页)$/, '').trim();
  if (name) return name;
  const biliMid = String(fallbackUrl).match(/space\.bilibili\.com\/(\d+)/i)?.[1];
  if (biliMid) return `B站博主 ${biliMid}`;
  try { return new URL(fallbackUrl).hostname; } catch { return fallbackUrl || '未知博主'; }
}

async function fetchBilibiliAuthorName(targetUrl, fetchImpl) {
  const mid = String(targetUrl || '').match(/space\.bilibili\.com\/(\d+)/i)?.[1];
  if (!mid || typeof fetchImpl !== 'function') return '';
  try {
    const res = await fetchImpl(`https://api.bilibili.com/x/web-interface/card?mid=${encodeURIComponent(mid)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return '';
    const json = await res.json();
    return String(json?.data?.card?.name || '').trim();
  } catch { return ''; }
}

function isPlaceholderTitle(title, id) {
  const t = String(title || '').trim();
  if (!t) return true;
  if (id && t.toLowerCase() === String(id).trim().toLowerCase()) return true;
  return /^BV[0-9A-Za-z]{10}$/.test(t) || /^[0-9a-f]{24}$/i.test(t);
}

async function enrichXiaoyuzhouItems(items, { fetchImpl = globalThis.fetch, cachedMap = new Map(), enrichCover = false, concurrency = 2, maxFetch = 0, delayMs = 120, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const list = Array.isArray(items) ? items.map(item => ({ ...item })) : [];
  let detectedAuthor = '';
  const targets = [];

  for (const item of list) {
    if (!isXiaoyuzhouEpisodeUrl(item.url)) continue;
    const cached = cachedMap.get(item.id);
    if (cached) {
      if (isPlaceholderTitle(item.title, item.id) && !isPlaceholderTitle(cached.title, item.id)) item.title = cached.title;
      if (!item.duration && cached.duration) item.duration = cached.duration;
      if (!Number.isFinite(item.publishedAtMs) && Number.isFinite(cached.publishedAtMs)) {
        item.publishedAtMs = cached.publishedAtMs;
        item.publishedAt = cached.publishedAt || new Date(cached.publishedAtMs).toISOString();
      } else if (!item.publishedAt && cached.publishedAt) {
        item.publishedAt = cached.publishedAt;
      }
      if (!item.mediaUrl && cached.mediaUrl) item.mediaUrl = cached.mediaUrl;
      if (!item.cover && cached.cover) item.cover = normalizeCoverUrl(cached.cover);
    }
    if (isPlaceholderTitle(item.title, item.id) || !Number.isFinite(item.publishedAtMs) || (enrichCover && !item.cover)) {
      targets.push(item);
    }
  }

  if (!targets.length || typeof fetchImpl !== 'function') return { items: list, author: detectedAuthor };
  const queue = maxFetch > 0 ? targets.slice(0, maxFetch) : targets;
  let cursor = 0;

  async function worker() {
    while (cursor < queue.length) {
      const idx = cursor++;
      const current = queue[idx];
      if (idx > 0 && delayMs > 0) await sleep(delayMs);
      try {
        const ep = await fetchXiaoyuzhouEpisode(current.url, { fetchImpl, timeoutMs: 12000 });
        if (ep.title) current.title = ep.title;
        if (ep.duration > 0) current.duration = ep.duration;
        if (Number.isFinite(ep.publishedAtMs)) {
          current.publishedAtMs = ep.publishedAtMs;
          current.publishedAt = ep.publishedAt;
        }
        if (ep.mediaUrl) current.mediaUrl = ep.mediaUrl;
        if (ep.cover) current.cover = normalizeCoverUrl(ep.cover);
        if (!detectedAuthor && ep.author) detectedAuthor = ep.author;
      } catch {}
    }
  }

  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), queue.length) }, () => worker());
  await Promise.all(workers);
  return { items: list, author: detectedAuthor };
}

async function enrichBilibiliItems(items, { fetchImpl = globalThis.fetch, cachedMap = new Map(), enrichCover = false, concurrency = 2, maxFetch = 0, delayMs = 120, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const list = Array.isArray(items) ? items.map(item => ({ ...item })) : [];
  let detectedAuthor = '';
  const targets = [];

  for (const item of list) {
    const bvid = String(item.id || '').match(/^(BV[0-9A-Za-z]{10})$/)?.[1]
      || String(item.url || '').match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
    if (!bvid) continue;
    const cached = cachedMap.get(item.id) || cachedMap.get(bvid);
    if (cached) {
      if (isPlaceholderTitle(item.title, item.id) && !isPlaceholderTitle(cached.title, bvid)) item.title = cached.title;
      if (!item.duration && cached.duration) item.duration = cached.duration;
      if (!Number.isFinite(item.publishedAtMs) && Number.isFinite(cached.publishedAtMs)) {
        item.publishedAtMs = cached.publishedAtMs;
        item.publishedAt = cached.publishedAt || new Date(cached.publishedAtMs).toISOString();
      } else if (!item.publishedAt && cached.publishedAt) {
        item.publishedAt = cached.publishedAt;
      }
      if (!item.cover && cached.cover) item.cover = normalizeCoverUrl(cached.cover);
    }
    if (isPlaceholderTitle(item.title, item.id) || !Number.isFinite(item.publishedAtMs) || !Number(item.duration) || (enrichCover && !item.cover)) {
      targets.push({ item, bvid });
    }
  }

  if (!targets.length || typeof fetchImpl !== 'function') return { items: list, author: detectedAuthor };

  const queue = maxFetch > 0 ? targets.slice(0, maxFetch) : targets;
  let cursor = 0;
  let consecutiveRateLimits = 0;
  const reqHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Referer': 'https://www.bilibili.com/',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
  };

  async function fetchHtmlFallback(bvid) {
    try {
      const pageRes = await fetchImpl(`https://www.bilibili.com/video/${encodeURIComponent(bvid)}/`, {
        headers: reqHeaders,
        signal: AbortSignal.timeout(10000)
      });
      if (!pageRes.ok) return null;
      const html = await pageRes.text();
      const parsed = parseBiliHtmlMetadata(html, bvid);
      if (!parsed?.title) return null;
      return {
        title: parsed.title,
        duration: parsed.duration || 0,
        pubdate: parsed.pubdate || 0,
        pic: parsed.cover || '',
        owner: parsed.author ? { name: parsed.author } : undefined
      };
    } catch {
      return null;
    }
  }

  async function fetchViewWithRetry(bvid) {
    const url = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`;
    let hitRateLimit = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetchImpl(url, { headers: reqHeaders, signal: AbortSignal.timeout(8000) });
        if (res.status === 412 || res.status === 429 || res.status >= 500) {
          hitRateLimit = true;
          consecutiveRateLimits = Math.min(6, consecutiveRateLimits + 1);
          if (attempt < 2) {
            await sleep(Math.max(delayMs, 300) * (attempt + 1) * Math.min(3, consecutiveRateLimits));
            continue;
          }
          break;
        }
        if (!res.ok) break;
        const json = await res.json();
        if (json?.code === 0 && json.data) {
          consecutiveRateLimits = 0;
          return json.data;
        }
        if ((json?.code === -799 || json?.code === -412) && attempt < 2) {
          hitRateLimit = true;
          consecutiveRateLimits = Math.min(6, consecutiveRateLimits + 1);
          await sleep(Math.max(delayMs, 350) * (attempt + 1) * Math.min(3, consecutiveRateLimits));
          continue;
        }
        if (json?.code === -799 || json?.code === -412) hitRateLimit = true;
        break;
      } catch {
        if (attempt < 2) await sleep(Math.max(delayMs, 250) * (attempt + 1));
      }
    }
    if (hitRateLimit) {
      const fallback = await fetchHtmlFallback(bvid);
      if (fallback) {
        consecutiveRateLimits = Math.max(0, consecutiveRateLimits - 1);
        return fallback;
      }
    }
    return null;
  }

  async function worker() {
    while (cursor < queue.length) {
      const idx = cursor++;
      const current = queue[idx];
      if (idx > 0 && delayMs > 0) {
        const backoffMultiplier = consecutiveRateLimits > 0 ? Math.min(5, consecutiveRateLimits + 1) : 1;
        await sleep(delayMs * backoffMultiplier);
      }
      const data = await fetchViewWithRetry(current.bvid);
      if (!data) continue;
      if (data.title && String(data.title).trim()) current.item.title = String(data.title).trim();
      if (Number(data.duration) > 0) current.item.duration = Number(data.duration);
      if (data.pic) {
        const picUrl = normalizeCoverUrl(data.pic);
        if (picUrl) current.item.cover = picUrl;
      }
      const pubTs = Number(data.pubdate || data.ctime || 0);
      if (Number.isFinite(pubTs) && pubTs > 1000000000) {
        const ms = pubTs * 1000;
        current.item.publishedAtMs = ms;
        current.item.publishedAt = new Date(ms).toISOString();
      }
      if (!detectedAuthor && data.owner?.name) detectedAuthor = String(data.owner.name).trim();
    }
  }

  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), queue.length) }, () => worker());
  await Promise.all(workers);
  return { items: list, author: detectedAuthor };
}

function sortVideosLatestFirst(videos) {
  const list = Array.isArray(videos) ? videos : [];
  return list
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const aHas = Number.isFinite(a.item?.publishedAtMs);
      const bHas = Number.isFinite(b.item?.publishedAtMs);
      if (aHas && bHas && b.item.publishedAtMs !== a.item.publishedAtMs) {
        return b.item.publishedAtMs - a.item.publishedAtMs;
      }
      if (aHas !== bHas) return aHas ? -1 : 1;
      return a.idx - b.idx;
    })
    .map(entry => entry.item);
}

function mergeVideoLists(freshItems, existingItems, maxCount = MAX_CACHED_VIDEOS) {
  const existingMap = new Map();
  for (const oldItem of existingItems || []) {
    if (oldItem?.id) existingMap.set(oldItem.id, oldItem);
  }
  const merged = [];
  const seen = new Set();
  for (const raw of freshItems || []) {
    if (!raw?.id || seen.has(raw.id)) continue;
    seen.add(raw.id);
    const prev = existingMap.get(raw.id);
    if (prev) {
      merged.push({
        ...prev,
        ...raw,
        title: !isPlaceholderTitle(raw.title, raw.id) ? raw.title : (!isPlaceholderTitle(prev.title, prev.id) ? prev.title : raw.title),
        duration: Number(raw.duration) > 0 ? Number(raw.duration) : (Number(prev.duration) || 0),
        publishedAtMs: Number.isFinite(raw.publishedAtMs) ? raw.publishedAtMs : (Number.isFinite(prev.publishedAtMs) ? prev.publishedAtMs : null),
        publishedAt: raw.publishedAt || prev.publishedAt || '',
        cover: normalizeCoverUrl(raw.cover) || normalizeCoverUrl(prev.cover) || ''
      });
    } else {
      const cover = normalizeCoverUrl(raw.cover);
      merged.push(cover ? { ...raw, cover } : { ...raw });
    }
  }
  for (const oldItem of existingItems || []) {
    if (!oldItem?.id || seen.has(oldItem.id)) continue;
    seen.add(oldItem.id);
    merged.push({ ...oldItem });
  }
  return sortVideosLatestFirst(merged).slice(0, maxCount);
}

function extractLinksFromHtml(html, targetUrl) {
  const text = String(html || '');
  const items = [];
  const seen = new Set();
  const push = (id, url, title = '', publishedAtMs = null, publishedAt = '') => {
    if (!id || !url || seen.has(id)) return;
    seen.add(id);
    items.push({ id, url, title: title || id, duration: 0, publishedAtMs, publishedAt });
  };
  for (const match of text.matchAll(/\b(BV[0-9A-Za-z]{10})\b/g)) {
    push(match[1], `https://www.bilibili.com/video/${match[1]}/`);
  }
  for (const match of text.matchAll(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/gi)) {
    push(match[1], `https://www.youtube.com/watch?v=${match[1]}`);
  }
  for (const match of text.matchAll(/(?:https?:\/\/(?:www\.)?xiaoyuzhoufm\.com)?\/episode\/([A-Za-z0-9]{16,32})/gi)) {
    push(match[1], `https://www.xiaoyuzhoufm.com/episode/${match[1]}`);
  }
  for (const match of text.matchAll(/<item\b[\s\S]*?<link[^>]*>(https?:\/\/[^<\s]+)<\/link>[\s\S]*?<\/item>/gi)) {
    const link = match[1].trim();
    const titleMatch = match[0].match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const pubMatch = match[0].match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);
    const parsedMs = pubMatch ? Date.parse(pubMatch[1].trim()) : NaN;
    push(link, link, titleMatch ? titleMatch[1].trim() : link, Number.isFinite(parsedMs) ? parsedMs : null, Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : '');
  }
  return items.slice(0, 50);
}

const WBI_MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
];
const BILI_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
let cachedWbiContext = { mixinKey: '', cookie: '', expiresAt: 0 };

function extractBiliMid(targetUrl) {
  return String(targetUrl || '').match(/space\.bilibili\.com\/(\d+)/i)?.[1] || '';
}

function extractBiliBvid(targetUrl) {
  const text = String(targetUrl || '').trim();
  if (!/(?:^|\.)bilibili\.com\/video\//i.test(text) && !/^BV[0-9A-Za-z]{10}$/.test(text)) return '';
  return text.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1] || '';
}

async function resolveBiliMidFromVideoUrl(targetUrl, fetchImpl) {
  const bvid = extractBiliBvid(targetUrl);
  if (!bvid || typeof fetchImpl !== 'function') return { mid: '', author: '' };
  const headers = { 'User-Agent': BILI_BROWSER_UA, 'Referer': 'https://www.bilibili.com/' };
  try {
    const res = await fetchImpl(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (res?.ok) {
      const json = await res.json();
      const mid = String(json?.data?.owner?.mid || '').trim();
      const author = String(json?.data?.owner?.name || '').trim();
      if (/^\d+$/.test(mid)) return { mid, author };
    }
  } catch {}
  try {
    const htmlRes = await fetchImpl(`https://www.bilibili.com/video/${encodeURIComponent(bvid)}/`, {
      headers,
      signal: AbortSignal.timeout(10000)
    });
    if (htmlRes?.ok) {
      const html = await htmlRes.text();
      const mid = html.match(/"owner"\s*:\s*\{\s*"mid"\s*:\s*(\d+)/)?.[1] || '';
      const author = html.match(/"owner"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/)?.[1] || '';
      if (/^\d+$/.test(mid)) return { mid, author };
    }
  } catch {}
  return { mid: '', author: '' };
}

function parseBiliDurationText(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.max(0, Math.round(val));
  const text = String(val || '').trim();
  if (!text) return 0;
  if (/^\d+$/.test(text)) return Number(text);
  const parts = text.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function getWbiMixinKey(imgKey, subKey) {
  const orig = `${imgKey || ''}${subKey || ''}`;
  if (orig.length < 32) return '';
  return WBI_MIXIN_KEY_ENC_TAB.map(i => orig[i] || '').join('').slice(0, 32);
}

function signWbiParams(params, mixinKey, wts = Math.floor(Date.now() / 1000)) {
  const clean = { ...params, wts: String(wts) };
  const query = Object.keys(clean)
    .sort()
    .map(k => {
      const v = String(clean[k] ?? '').replace(/[!'()*]/g, '');
      return `${encodeURIComponent(k)}=${encodeURIComponent(v)}`;
    })
    .join('&');
  const wRid = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  return `${query}&w_rid=${wRid}`;
}

async function getBiliWbiContext(fetchImpl, { forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && fetchImpl === globalThis.fetch && cachedWbiContext.mixinKey && cachedWbiContext.expiresAt > now) {
    return { mixinKey: cachedWbiContext.mixinKey, cookie: cachedWbiContext.cookie };
  }
  const headers = { 'User-Agent': BILI_BROWSER_UA, 'Referer': 'https://www.bilibili.com/' };
  let mixinKey = '';
  let cookie = '';
  try {
    const spiRes = await fetchImpl('https://api.bilibili.com/x/frontend/finger/spi', {
      headers,
      signal: AbortSignal.timeout(6000)
    });
    if (spiRes?.ok) {
      const spiJson = await spiRes.json();
      const b3 = spiJson?.data?.b_3;
      const b4 = spiJson?.data?.b_4;
      if (b3) cookie = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
    }
  } catch {}
  try {
    const navRes = await fetchImpl('https://api.bilibili.com/x/web-interface/nav', {
      headers: cookie ? { ...headers, Cookie: cookie } : headers,
      signal: AbortSignal.timeout(8000)
    });
    if (navRes?.ok) {
      const navJson = await navRes.json();
      const imgUrl = String(navJson?.data?.wbi_img?.img_url || '');
      const subUrl = String(navJson?.data?.wbi_img?.sub_url || '');
      const imgKey = imgUrl.slice(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'));
      const subKey = subUrl.slice(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'));
      mixinKey = getWbiMixinKey(imgKey, subKey);
    }
  } catch {}
  if (fetchImpl === globalThis.fetch && mixinKey) {
    cachedWbiContext = { mixinKey, cookie, expiresAt: now + 10 * 60 * 1000 };
  }
  return { mixinKey, cookie };
}

async function fetchBilibiliWbiSpaceFeed(mid, { fetchImpl, limit = 20, timeoutMs = 20000, forceRefreshWbi = false } = {}) {
  if (!mid || typeof fetchImpl !== 'function') return { author: '', items: [], error: 'no-fetch' };
  const { mixinKey, cookie } = await getBiliWbiContext(fetchImpl, { forceRefresh: forceRefreshWbi });
  if (!mixinKey) return { author: '', items: [], error: 'wbi-key-unavailable' };

  const ps = limit > 0 ? Math.min(30, Math.max(15, limit)) : 30;
  const maxPages = limit > 0 ? Math.min(20, Math.ceil(limit / ps)) : 20;
  const items = [];
  const seen = new Set();
  let author = '';
  const headers = {
    'User-Agent': BILI_BROWSER_UA,
    'Referer': `https://space.bilibili.com/${mid}/video`,
    'Origin': 'https://space.bilibili.com',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...(cookie ? { Cookie: cookie } : {})
  };

  for (let pn = 1; pn <= maxPages; pn++) {
    if (pn > 1) await new Promise(resolve => setTimeout(resolve, 180));
    const query = signWbiParams({ mid, ps, tid: 0, pn, keyword: '', order: 'pubdate', platform: 'web', web_location: '1550101' }, mixinKey);
    const url = `https://api.bilibili.com/x/space/wbi/arc/search?${query}`;
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(Math.min(timeoutMs, 12000)) });
    if (!res?.ok) {
      if (pn === 1 && !forceRefreshWbi && (res?.status === 412 || res?.status === 429)) {
        await new Promise(resolve => setTimeout(resolve, 350));
        return fetchBilibiliWbiSpaceFeed(mid, { fetchImpl, limit, timeoutMs, forceRefreshWbi: true });
      }
      return { author, items, error: items.length ? '' : `wbi HTTP ${res?.status || 'err'}` };
    }
    const json = await res.json();
    if (json?.code !== 0) {
      if (pn === 1 && !forceRefreshWbi && (json?.code === -352 || json?.code === -412 || json?.code === -799)) {
        await new Promise(resolve => setTimeout(resolve, 350));
        return fetchBilibiliWbiSpaceFeed(mid, { fetchImpl, limit, timeoutMs, forceRefreshWbi: true });
      }
      return { author, items, error: items.length ? '' : `wbi code ${json?.code}: ${json?.message || ''}` };
    }
    const vlist = json?.data?.list?.vlist;
    if (!Array.isArray(vlist) || !vlist.length) break;
    for (const v of vlist) {
      const bvid = String(v?.bvid || '').trim();
      if (!bvid || seen.has(bvid)) continue;
      seen.add(bvid);
      if (!author && v?.author) author = String(v.author).trim();
      const pubTs = Number(v?.created || 0);
      const publishedAtMs = Number.isFinite(pubTs) && pubTs > 1000000000 ? pubTs * 1000 : null;
      const cover = normalizeCoverUrl(v?.pic || '');
      items.push({
        id: bvid,
        url: `https://www.bilibili.com/video/${bvid}/`,
        title: String(v?.title || bvid).trim(),
        duration: parseBiliDurationText(v?.length),
        publishedAtMs,
        publishedAt: publishedAtMs ? new Date(publishedAtMs).toISOString() : '',
        ...(cover ? { cover } : {})
      });
      if (limit > 0 && items.length >= limit) break;
    }
    const totalCount = Number(json?.data?.page?.count || 0);
    if ((limit > 0 && items.length >= limit) || vlist.length < ps || (totalCount > 0 && items.length >= totalCount)) break;
  }
  return { author, items, error: '' };
}

async function fetchBilibiliDynamicFeed(mid, { fetchImpl, limit = 20, timeoutMs = 15000, cookie = '' } = {}) {
  if (!mid || typeof fetchImpl !== 'function') return { author: '', items: [], error: 'no-fetch' };
  const headers = {
    'User-Agent': BILI_BROWSER_UA,
    'Referer': `https://space.bilibili.com/${mid}/dynamic`,
    'Origin': 'https://space.bilibili.com',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...(cookie ? { Cookie: cookie } : {})
  };
  const maxPages = limit > 0 ? Math.min(10, Math.max(2, Math.ceil(limit / 8))) : 15;
  const items = [];
  const seen = new Set();
  let author = '';
  let offset = '';
  for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
    if (pageIdx > 0) await new Promise(resolve => setTimeout(resolve, 180));
    const url = `https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space?host_mid=${encodeURIComponent(mid)}&features=itemOpusStyle${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`;
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(Math.min(timeoutMs, 12000)) });
    if (!res?.ok) return { author, items, error: items.length ? '' : `dynamic HTTP ${res?.status || 'err'}` };
    const json = await res.json();
    if (json?.code !== 0) return { author, items, error: items.length ? '' : `dynamic code ${json?.code}: ${json?.message || ''}` };
    const rawItems = Array.isArray(json?.data?.items) ? json.data.items : [];
    if (!rawItems.length) break;
    for (const entry of rawItems) {
      const modAuthor = entry?.modules?.module_author;
      if (!author && modAuthor?.name) author = String(modAuthor.name).trim();
      const archive = entry?.modules?.module_dynamic?.major?.archive;
      const bvid = String(archive?.bvid || '').trim();
      if (!bvid || seen.has(bvid)) continue;
      seen.add(bvid);
      const pubTs = Number(modAuthor?.pub_ts || 0);
      const publishedAtMs = Number.isFinite(pubTs) && pubTs > 1000000000 ? pubTs * 1000 : null;
      const cover = normalizeCoverUrl(archive?.cover || '');
      items.push({
        id: bvid,
        url: `https://www.bilibili.com/video/${bvid}/`,
        title: String(archive?.title || bvid).trim(),
        duration: parseBiliDurationText(archive?.duration_text),
        publishedAtMs,
        publishedAt: publishedAtMs ? new Date(publishedAtMs).toISOString() : '',
        ...(cover ? { cover } : {})
      });
      if (limit > 0 && items.length >= limit) break;
    }
    if ((limit > 0 && items.length >= limit) || !json?.data?.has_more || !json?.data?.offset) break;
    offset = String(json.data.offset);
  }
  return { author, items, error: '' };
}

async function fetchBilibiliFallbackApis(mid, { fetchImpl, limit = 20, timeoutMs = 15000, cookie = '' } = {}) {
  if (!mid || typeof fetchImpl !== 'function') return { author: '', items: [], error: 'no-fetch' };
  const headers = {
    'User-Agent': BILI_BROWSER_UA,
    'Referer': `https://space.bilibili.com/${mid}/video`,
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...(cookie ? { Cookie: cookie } : {})
  };
  const items = [];
  const seen = new Set();
  let author = '';
  const pushArc = arc => {
    const bvid = String(arc?.bvid || '').trim();
    if (!bvid || seen.has(bvid)) return;
    seen.add(bvid);
    if (!author && arc?.author) author = String(arc.author).trim();
    const pubTs = Number(arc?.pubdate || arc?.ctime || arc?.created || 0);
    const publishedAtMs = Number.isFinite(pubTs) && pubTs > 1000000000 ? pubTs * 1000 : null;
    const cover = normalizeCoverUrl(arc?.pic || '');
    items.push({
      id: bvid,
      url: `https://www.bilibili.com/video/${bvid}/`,
      title: String(arc?.title || bvid).trim(),
      duration: parseBiliDurationText(arc?.duration || arc?.length),
      publishedAtMs,
      publishedAt: publishedAtMs ? new Date(publishedAtMs).toISOString() : '',
      ...(cover ? { cover } : {})
    });
  };
  try {
    const ps = limit > 0 ? Math.min(30, Math.max(15, limit)) : 30;
    const res = await fetchImpl(`https://api.bilibili.com/x/space/arc/search?mid=${encodeURIComponent(mid)}&ps=${ps}&pn=1&order=pubdate`, {
      headers,
      signal: AbortSignal.timeout(Math.min(timeoutMs, 10000))
    });
    if (res?.ok) {
      const json = await res.json();
      if (json?.code === 0 && Array.isArray(json?.data?.list?.vlist)) {
        for (const v of json.data.list.vlist) pushArc(v);
      }
    }
  } catch {}
  if (!items.length) {
    try {
      const res = await fetchImpl(`https://api.bilibili.com/x/polymer/web-space/seasons_series_list?mid=${encodeURIComponent(mid)}&page_num=1&page_size=20`, {
        headers,
        signal: AbortSignal.timeout(Math.min(timeoutMs, 10000))
      });
      if (res?.ok) {
        const json = await res.json();
        const seasons = json?.data?.items_lists?.seasons_list || [];
        const series = json?.data?.items_lists?.series_list || [];
        for (const group of [...seasons, ...series]) {
          for (const arc of group?.archives || []) pushArc(arc);
        }
      }
    } catch {}
  }
  const sliced = limit > 0 ? items.slice(0, limit) : items;
  return { author, items: sliced, error: sliced.length ? '' : 'fallback-apis-empty' };
}

async function fetchBilibiliSpaceViaBrowser(mid, { limit = 20, timeoutMs = 25000 } = {}) {
  if (!mid) return { author: '', items: [], error: 'no-mid' };
  let browser = null;
  try {
    const { resolvePlaywrightChromium, resolveChromeExecutable } = require('./chrome-session-policy.cjs');
    const chromium = resolvePlaywrightChromium();
    const executablePath = resolveChromeExecutable();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check']
    });
    const context = await browser.newContext({ userAgent: BILI_BROWSER_UA, locale: 'zh-CN' });
    const page = await context.newPage();
    let interceptedAuthor = '';
    const interceptedItems = [];
    const seen = new Set();
    page.on('response', async res => {
      try {
        if (!/\/x\/space\/(?:wbi\/)?arc\/search/i.test(res.url())) return;
        const json = await res.json().catch(() => null);
        const vlist = json?.data?.list?.vlist;
        if (!Array.isArray(vlist)) return;
        for (const v of vlist) {
          const bvid = String(v?.bvid || '').trim();
          if (!bvid || seen.has(bvid)) continue;
          seen.add(bvid);
          if (!interceptedAuthor && v?.author) interceptedAuthor = String(v.author).trim();
          const pubTs = Number(v?.created || 0);
          const publishedAtMs = Number.isFinite(pubTs) && pubTs > 1000000000 ? pubTs * 1000 : null;
          const cover = normalizeCoverUrl(v?.pic || '');
          interceptedItems.push({
            id: bvid,
            url: `https://www.bilibili.com/video/${bvid}/`,
            title: String(v?.title || bvid).trim(),
            duration: parseBiliDurationText(v?.length),
            publishedAtMs,
            publishedAt: publishedAtMs ? new Date(publishedAtMs).toISOString() : '',
            ...(cover ? { cover } : {})
          });
        }
      } catch {}
    });
    await page.goto(`https://space.bilibili.com/${mid}/video`, { waitUntil: 'domcontentloaded', timeout: Math.min(timeoutMs, 20000) });
    await page.waitForTimeout(3500);
    if (interceptedItems.length) {
      return { author: interceptedAuthor, items: limit > 0 ? interceptedItems.slice(0, limit) : interceptedItems, error: '' };
    }
    const domExtracted = await page.evaluate(() => {
      const out = [];
      const seenBv = new Set();
      for (const a of document.querySelectorAll('a[href*="/video/BV"]')) {
        const href = a.getAttribute('href') || '';
        const bv = href.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
        if (!bv || seenBv.has(bv)) continue;
        seenBv.add(bv);
        const title = (a.getAttribute('title') || a.innerText || '').trim();
        out.push({ id: bv, url: `https://www.bilibili.com/video/${bv}/`, title: title || bv, duration: 0, publishedAtMs: null, publishedAt: '' });
      }
      return { author: document.title || '', items: out };
    });
    const list = limit > 0 ? (domExtracted.items || []).slice(0, limit) : (domExtracted.items || []);
    return { author: domExtracted.author || '', items: list, error: list.length ? '' : 'browser-dom-empty' };
  } catch (err) {
    return { author: '', items: [], error: `browser: ${String(err?.message || err).slice(0, 140)}` };
  } finally {
    await browser?.close?.().catch(() => {});
  }
}

async function fetchCreatorFeed(targetUrl, options = {}) {
  const runYtDlp = options.runYtDlp || defaultRunYtDlp;
  const ytDlpPath = options.ytDlpPath || 'yt-dlp';
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const limit = Number.isInteger(options.limit) && options.limit >= 0 ? options.limit : 10;

  if (isDevSocialUrl(targetUrl)) {
    return fetchDevSocialFeed(targetUrl, {
      fetchImpl,
      limit,
      timeoutMs: options.timeoutMs || 15000,
      githubToken: options.githubToken,
      xRssTemplate: options.xRssTemplate
    });
  }

  if (isXiaoyuzhouEpisodeUrl(targetUrl) && typeof fetchImpl === 'function') {
    try {
      const ep = await fetchXiaoyuzhouEpisode(targetUrl, { fetchImpl, timeoutMs: options.timeoutMs || 15000 });
      if (ep?.podcastUrl) {
        const feed = await fetchXiaoyuzhouPodcastFeed(ep.podcastUrl, {
          fetchImpl,
          limit,
          timeoutMs: options.timeoutMs || 25000
        });
        const enriched = await enrichXiaoyuzhouItems(feed.items, { fetchImpl, cachedMap: options.cachedMap });
        return {
          author: cleanAuthorName(feed.author || enriched.author || ep.author || '', ep.podcastUrl),
          items: enriched.items,
          resolvedUrl: ep.podcastUrl
        };
      }
    } catch {}
  }

  if (isXiaoyuzhouPodcastUrl(targetUrl)) {
    const feed = await fetchXiaoyuzhouPodcastFeed(targetUrl, {
      fetchImpl,
      limit,
      timeoutMs: options.timeoutMs || 25000
    });
    const enriched = await enrichXiaoyuzhouItems(feed.items, { fetchImpl, cachedMap: options.cachedMap });
    return {
      author: cleanAuthorName(feed.author || enriched.author || '', targetUrl),
      items: enriched.items
    };
  }

  const runYtDlpChain = async ytTargetUrl => {
    const args = ['--flat-playlist', '--dump-single-json', '--no-warnings', '--socket-timeout', '30'];
    if (limit > 0) args.push('--playlist-end', String(limit));
    args.push(ytTargetUrl);
    const { stdout } = await runYtDlp(ytDlpPath, args, { timeoutMs: options.timeoutMs || (limit === 0 || limit > 30 ? 90000 : 45000) });
    const data = JSON.parse(String(stdout || '{}'));
    const entries = Array.isArray(data.entries) ? data.entries : (data.id ? [data] : []);
    const items = [];
    for (const entry of entries) {
      const url = canonicalItemUrl(entry, targetUrl);
      const id = String(entry?.id || url || '').trim();
      if (!id || !url) continue;
      const pub = extractPublishedInfo(entry);
      const cover = normalizeCoverUrl(entry?.thumbnail || (Array.isArray(entry?.thumbnails) ? entry.thumbnails.at(-1)?.url : ''));
      items.push({ id, url, title: String(entry?.title || id).trim(), duration: Number(entry?.duration) || 0, publishedAtMs: pub.publishedAtMs, publishedAt: pub.publishedAt, ...(cover ? { cover } : {}) });
    }
    const rawAuthor = data.uploader || data.channel || data.creator || entries[0]?.uploader || entries[0]?.channel || data.title || '';
    return { author: rawAuthor, items };
  };

  // Dedicated 5-tier high-robustness chain for Bilibili creator space URLs
  // Also auto-upgrade Bilibili single-video URLs (/video/BV...) to their creator's space UID
  let biliMid = extractBiliMid(targetUrl);
  let resolvedBiliAuthor = '';
  if (!biliMid && extractBiliBvid(targetUrl) && typeof fetchImpl === 'function') {
    const resolved = await resolveBiliMidFromVideoUrl(targetUrl, fetchImpl);
    if (resolved.mid) {
      biliMid = resolved.mid;
      resolvedBiliAuthor = resolved.author || '';
    }
  }
  if (biliMid) {
    const spaceUrl = `https://space.bilibili.com/${biliMid}`;
    const errors = [];
    const customYtDlpOnly = Boolean(options.runYtDlp) && !options.fetchImpl;
    const finishBili = async (rawAuthor, rawItems) => {
      const enriched = await enrichBilibiliItems(rawItems, { fetchImpl, cachedMap: options.cachedMap, enrichCover: !customYtDlpOnly });
      let author = rawAuthor || resolvedBiliAuthor || enriched.author || '';
      if (!author || /^B站博主|^https?:/i.test(author)) {
        author = await fetchBilibiliAuthorName(spaceUrl, fetchImpl) || author;
      }
      return { author: cleanAuthorName(author, spaceUrl), items: enriched.items, resolvedUrl: spaceUrl };
    };

    if (customYtDlpOnly) {
      try {
        const res = await runYtDlpChain(targetUrl);
        if (res.items.length) return await finishBili(res.author, res.items);
      } catch (e) { errors.push(`yt-dlp: ${String(e?.message || e).slice(0, 100)}`); }
    }

    // L1: Bilibili WBI signed space arc search API
    if (typeof fetchImpl === 'function') {
      try {
        const l1 = await fetchBilibiliWbiSpaceFeed(biliMid, { fetchImpl, limit, timeoutMs: options.timeoutMs || 20000 });
        if (l1.items.length) return await finishBili(l1.author, l1.items);
        if (l1.error) errors.push(`L1(${l1.error})`);
      } catch (e) { errors.push(`L1(${String(e?.message || e).slice(0, 80)})`); }
    }

    // L2: Bilibili space dynamic feed API
    if (typeof fetchImpl === 'function') {
      try {
        const l2 = await fetchBilibiliDynamicFeed(biliMid, { fetchImpl, limit, timeoutMs: options.timeoutMs || 15000, cookie: cachedWbiContext.cookie });
        if (l2.items.length) return await finishBili(l2.author, l2.items);
        if (l2.error) errors.push(`L2(${l2.error})`);
      } catch (e) { errors.push(`L2(${String(e?.message || e).slice(0, 80)})`); }
    }

    // L3: yt-dlp --flat-playlist (with canonical /video path)
    if (!customYtDlpOnly) {
      try {
        const res = await runYtDlpChain(`https://space.bilibili.com/${biliMid}/video`);
        if (res.items.length) return await finishBili(res.author, res.items);
        errors.push('L3(yt-dlp-empty)');
      } catch (e) { errors.push(`L3(${String(e?.message || e).slice(0, 80)})`); }
    }

    // L4: Bilibili fallback classic & seasons/series APIs
    if (typeof fetchImpl === 'function') {
      try {
        const l4 = await fetchBilibiliFallbackApis(biliMid, { fetchImpl, limit, timeoutMs: options.timeoutMs || 15000, cookie: cachedWbiContext.cookie });
        if (l4.items.length) return await finishBili(l4.author, l4.items);
        if (l4.error) errors.push(`L4(${l4.error})`);
      } catch (e) { errors.push(`L4(${String(e?.message || e).slice(0, 80)})`); }
    }

    // L5: Playwright headless browser space rendering fallback
    const browserFetcher = typeof options.fetchViaBrowser === 'function'
      ? options.fetchViaBrowser
      : (options.allowBrowserFallback !== false && !options.fetchImpl && !options.runYtDlp ? fetchBilibiliSpaceViaBrowser : null);
    if (browserFetcher) {
      try {
        const l5 = await browserFetcher(biliMid, { limit, timeoutMs: options.timeoutMs || 25000 });
        if (l5?.items?.length) return await finishBili(l5.author, l5.items);
        if (l5?.error) errors.push(`L5(${l5.error})`);
      } catch (e) { errors.push(`L5(${String(e?.message || e).slice(0, 80)})`); }
    }

    throw new Error(`B站博主 ${biliMid} 视频列表加载失败（5 级链路均未获取到视频：${errors.join('；').slice(0, 220)}），请稍后点击刷新重试。`);
  }

  const isMediaSite = /(?:bilibili\.com|youtube\.com|youtu\.be)/i.test(targetUrl);

  if (isMediaSite || options.preferYtDlp) {
    try {
      const res = await runYtDlpChain(targetUrl);
      const enriched = await enrichBilibiliItems(res.items, { fetchImpl, cachedMap: options.cachedMap });
      let rawAuthor = res.author;
      if (!rawAuthor || /^B站博主|^https?:/i.test(rawAuthor)) {
        rawAuthor = enriched.author || await fetchBilibiliAuthorName(targetUrl, fetchImpl) || rawAuthor;
      }
      if (enriched.items.length || rawAuthor) return { author: cleanAuthorName(rawAuthor, targetUrl), items: enriched.items };
    } catch (ytError) {
      if (typeof fetchImpl !== 'function') throw ytError;
    }
  }

  if (typeof fetchImpl !== 'function') throw new Error('当前环境缺少 HTTP 抓取能力，无法检查网页更新。');
  const biliName = await fetchBilibiliAuthorName(targetUrl, fetchImpl);
  const response = await fetchImpl(targetUrl, {
    headers: { 'User-Agent': BILI_BROWSER_UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal: AbortSignal.timeout(options.timeoutMs || 25000)
  });
  if (!response.ok) throw new Error(`网页监控请求失败（HTTP ${response.status}）`);
  const html = await response.text();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawItems = extractLinksFromHtml(html, targetUrl);
  const sliced = limit > 0 ? rawItems.slice(0, limit) : rawItems;
  const enriched = await enrichBilibiliItems(sliced, { fetchImpl, cachedMap: options.cachedMap });
  const author = cleanAuthorName(biliName || enriched.author || titleMatch?.[1] || '', targetUrl);
  return { author, items: enriched.items };
}

async function fetchFeedItems(targetUrl, options = {}) {
  const feed = await fetchCreatorFeed(targetUrl, options);
  return feed.items;
}

function extractMediaIdentityKeys(raw) {
  const keys = new Set();
  const text = String(raw || '').trim();
  if (!text) return keys;
  const bv = text.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
  if (bv) keys.add(`bv:${bv}`);
  const eid = text.match(/\/episode\/([A-Za-z0-9]{16,32})/i)?.[1]
    || (/^[0-9a-f]{24}$/i.test(text) ? text : '');
  if (eid) keys.add(`xyz:${eid.toLowerCase()}`);
  const yt = text.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/i)?.[1];
  if (yt) keys.add(`yt:${yt}`);
  const normalized = normalizeWatchUrl(text);
  if (normalized) keys.add(`url:${normalized.toLowerCase()}`);
  return keys;
}

function collectTranscribedKeys(queue) {
  const keys = new Set();
  const rawTasks = Array.isArray(queue?.tasks)
    ? queue.tasks
    : (Array.isArray(queue?.snapshot?.()?.tasks) ? queue.snapshot().tasks : []);
  const NON_TRANSCRIBE_TYPES = new Set(['download', 'download-video-ai', 'video-ai']);
  const TERMINAL_STATUSES = new Set(['success', 'failed', 'stopped']);
  for (const task of rawTasks) {
    if (!task || task.deletedAt) continue;
    const stages = Array.isArray(task.completedStages) ? task.completedStages : [];
    const hasOriginal = Boolean(task.artifacts?.originalPath);
    const hasTranscribed = stages.includes('transcribe')
      || hasOriginal
      || (task.status === 'success' && task.type && !NON_TRANSCRIBE_TYPES.has(task.type));
    const isInFlightTranscribe = !TERMINAL_STATUSES.has(task.status)
      && Boolean(task.type && !NON_TRANSCRIBE_TYPES.has(task.type));
    if (!hasTranscribed && !isInFlightTranscribe) continue;
    const candidates = [
      task.input,
      task.source,
      task.sourceInfo?.url,
      task.sourceInfo?.bvid,
      task.sourceInfo?.id
    ];
    for (const c of candidates) {
      for (const k of extractMediaIdentityKeys(c)) keys.add(k);
    }
  }
  return keys;
}

function isItemAlreadyTranscribed(item, transcribedKeys) {
  if (!item || !transcribedKeys || !transcribedKeys.size) return false;
  for (const candidate of [item.id, item.url]) {
    for (const k of extractMediaIdentityKeys(candidate)) {
      if (transcribedKeys.has(k)) return true;
    }
  }
  return false;
}

function selectRecentFreshItems(items, { seenIds = [], initializedAt = null, nowMs = Date.now(), windowMs = RECENT_AUTO_DOWNLOAD_WINDOW_MS } = {}) {
  // Never auto-download on initial baseline fetch; only trigger after baseline is established
  // and only for unseen videos with an explicit publish timestamp within the last 1 day (windowMs).
  if (!initializedAt) return [];
  const seenSet = new Set(seenIds);
  const fresh = [];
  for (const item of items || []) {
    if (!item?.id || seenSet.has(item.id)) continue;
    if (!Number.isFinite(item.publishedAtMs)) continue;
    const ageMs = nowMs - item.publishedAtMs;
    if (ageMs >= -60000 && ageMs <= windowMs) fresh.push(item);
  }
  return fresh;
}

const DEFAULT_CHECK_CONCURRENCY = 3;
const DEFAULT_SINGLE_FETCH_TIMEOUT_MS = 35000;

class WebMonitor extends EventEmitter {
  constructor({ queue, stateDir, getConfig = () => ({}), onNewTasks, fetchFeed, fetchItems, fetchImpl, clock = Date.now, timers = globalThis, log = () => {}, checkConcurrency = DEFAULT_CHECK_CONCURRENCY, fetchTimeoutMs = DEFAULT_SINGLE_FETCH_TIMEOUT_MS }) {
    super();
    this.queue = queue;
    this.stateDir = path.resolve(stateDir);
    this.getConfig = getConfig;
    this.onNewTasks = onNewTasks;
    this.usesCustomFetch = Boolean(fetchFeed || fetchItems);
    this.fetchImpl = fetchImpl;
    this.fetchFeed = fetchFeed || (fetchItems
      ? async (url, opts) => ({ author: cleanAuthorName('', url), items: await fetchItems(url, opts) })
      : fetchCreatorFeed);
    this.clock = clock;
    this.timers = timers;
    this.log = log;
    this.checkConcurrency = Math.max(1, Math.min(6, Number(checkConcurrency) || DEFAULT_CHECK_CONCURRENCY));
    this.fetchTimeoutMs = Math.max(500, Number(fetchTimeoutMs) || DEFAULT_SINGLE_FETCH_TIMEOUT_MS);
    this.timer = null;
    this.startupTimer = null;
    this.checking = false;
    this.checkProgress = { completed: 0, total: 0 };
    this.closed = false;
    this.inflightLoads = new Map();
    this.lastRunAt = null;
    this.lastError = '';
    this.lastSummary = '尚未检查';

    fs.mkdirSync(this.stateDir, { recursive: true });
    this.stateFile = path.join(this.stateDir, 'monitor-state.json');
    const recovered = readJson(this.stateFile, monitorStateSchema, { targets: {} });
    this.state = { targets: { ...(recovered.state.targets || {}) } };
  }

  _save() {
    writeJson(this.stateFile, this.state, monitorStateSchema);
  }

  status() {
    const cfg = normalizeMonitorConfig(this.getConfig());
    return {
      enabled: cfg.enabled,
      intervalMinutes: cfg.intervalMinutes,
      taskType: cfg.taskType,
      urls: cfg.urls,
      checking: this.checking,
      checkProgress: {
        completed: Number(this.checkProgress?.completed) || 0,
        total: Number(this.checkProgress?.total) || 0
      },
      lastRunAt: this.lastRunAt,
      lastError: this.lastError,
      lastSummary: this.lastSummary,
      targets: cfg.urls.map(url => {
        const record = this.state.targets[url] || {};
        return {
          url,
          author: cleanAuthorName(record.author || '', url),
          initialized: Boolean(record.initializedAt),
          seenCount: Array.isArray(record.seenIds) ? record.seenIds.length : 0,
          cachedVideoCount: Array.isArray(record.videos) ? record.videos.length : 0,
          lastCheckedAt: record.lastCheckedAt || null,
          lastTitle: record.lastTitle || '',
          lastError: record.lastError || '',
          markdownPath: record.markdownPath || '',
          videos: sortVideosLatestFirst(Array.isArray(record.videos) ? record.videos : [])
        };
      })
    };
  }

  _emitState() {
    const snapshot = this.status();
    this.emit('state', snapshot);
    return snapshot;
  }

  configure() {
    if (this.closed) return this.status();
    if (this.timer) {
      this.timers.clearInterval(this.timer);
      this.timer = null;
    }
    const cfg = normalizeMonitorConfig(this.getConfig());
    if (cfg.enabled && cfg.urls.length) {
      const ms = cfg.intervalMinutes * 60 * 1000;
      this.timer = this.timers.setInterval(() => {
        this.checkNow({ trigger: 'schedule' }).catch(error => {
          this.lastError = String(error?.message || error);
          this._emitState();
        });
      }, ms);
      if (typeof this.timer?.unref === 'function') this.timer.unref();
    }
    return this._emitState();
  }

  start({ startupDelayMs = 1500 } = {}) {
    const snapshot = this.configure();
    if (this.startupTimer) {
      this.timers.clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (snapshot.enabled && snapshot.urls.length) {
      const runStartup = () => {
        this.startupTimer = null;
        if (this.closed) return;
        this.checkNow({ trigger: 'startup' }).catch(error => {
          this.lastError = String(error?.message || error);
          this._emitState();
        });
      };
      if (startupDelayMs > 0) {
        this.startupTimer = this.timers.setTimeout(runStartup, startupDelayMs);
        if (typeof this.startupTimer?.unref === 'function') this.startupTimer.unref();
      } else {
        runStartup();
      }
    }
    return snapshot;
  }

  stop() {
    this.closed = true;
    if (this.startupTimer) {
      this.timers.clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.timer) {
      this.timers.clearInterval(this.timer);
      this.timer = null;
    }
    return this._emitState();
  }

  async loadCreatorVideos(rawUrl, { limit = DEFAULT_MONITOR_VIDEO_LIMIT, enrichMissing = true } = {}) {
    const url = normalizeWatchUrl(rawUrl);
    if (!url) throw new Error('无效的博主主页链接。');
    const dedupKey = `${url}|${limit}|${enrichMissing ? 1 : 0}`;
    if (this.inflightLoads?.has(dedupKey)) {
      return this.inflightLoads.get(dedupKey);
    }
    const run = (async () => {
      const existingRecord = this.state.targets[url] || {};
      const existingVideos = Array.isArray(existingRecord.videos) ? existingRecord.videos : [];
      const cachedMap = new Map(existingVideos.map(v => [v.id, v]));
      let feed = null;
      let lastFetchErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          feed = await this.fetchFeed(url, { limit, cachedMap, fetchImpl: this.fetchImpl });
          lastFetchErr = null;
          break;
        } catch (err) {
          lastFetchErr = err;
          if (this.closed || attempt >= 2) break;
          await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
        }
      }
      if (lastFetchErr) {
        const errMsg = String(lastFetchErr?.message || lastFetchErr).slice(0, 260);
        if (existingVideos.length > 0) {
          const nowIso = new Date(this.clock()).toISOString();
          const record = this.state.targets[url] || { seenIds: [], initializedAt: null, lastCheckedAt: null, lastTitle: '', lastError: '', videos: existingVideos };
          record.lastError = errMsg;
          this.state.targets[url] = record;
          this._save();
          this._emitState();
          return {
            url,
            author: cleanAuthorName(record.author || '', url),
            videos: sortVideosLatestFirst(existingVideos),
            total: existingVideos.length,
            fetchedAt: nowIso,
            warning: `本次刷新受限，已保留本地缓存列表（${errMsg}）`
          };
        }
        throw lastFetchErr;
      }

      const items = Array.isArray(feed?.items) ? feed.items : [];
      const maxCache = limit === 0
        ? MAX_CACHED_VIDEOS
        : Math.min(MAX_CACHED_VIDEOS, Math.max(limit, existingVideos.length > DEFAULT_MONITOR_VIDEO_LIMIT ? existingVideos.length : DEFAULT_MONITOR_VIDEO_LIMIT));
      let mergedVideos = mergeVideoLists(items, existingVideos, maxCache);
      let author = cleanAuthorName(feed?.author || existingRecord.author || '', url);

      if (enrichMissing && !isDevSocialUrl(url) && (!this.usesCustomFetch || typeof this.fetchImpl === 'function')) {
        const hasIncomplete = mergedVideos.some(v => isPlaceholderTitle(v.title, v.id) || !Number.isFinite(v.publishedAtMs) || !Number(v.duration) || !v.cover);
        if (hasIncomplete) {
          const enrichCap = limit === 0 ? 25 : 12;
          const enriched = isXiaoyuzhouPodcastUrl(url)
            ? await enrichXiaoyuzhouItems(mergedVideos, { fetchImpl: this.fetchImpl || globalThis.fetch, cachedMap, enrichCover: true, maxFetch: enrichCap })
            : await enrichBilibiliItems(mergedVideos, { fetchImpl: this.fetchImpl || globalThis.fetch, cachedMap, enrichCover: true, maxFetch: enrichCap });
          mergedVideos = sortVideosLatestFirst(enriched.items);
          if (enriched.author && (!feed?.author || /^B站博主|^小宇宙播客|^https?:/i.test(author))) {
            author = cleanAuthorName(enriched.author, url);
          }
        }
      }

      const nowIso = new Date(this.clock()).toISOString();
      const record = this.state.targets[url] || { seenIds: [], initializedAt: null, lastCheckedAt: null, lastTitle: '', lastError: '', videos: [] };
      record.author = author;
      record.videos = sortVideosLatestFirst(mergedVideos);
      if (record.videos[0]?.title) record.lastTitle = record.videos[0].title;
      record.lastError = '';
      if (isDevSocialUrl(url) && record.videos.length) {
        try {
          const rawCfg = this.getConfig() || {};
          const mdRes = syncCreatorFeedMarkdown({
            targetUrl: url,
            author: record.author,
            platform: getDevSocialPlatform(url),
            items: record.videos,
            outputDir: rawCfg.outputDir || '',
            stateDir: this.stateDir,
            nowIso
          });
          record.markdownPath = mdRes.filePath;
        } catch (mdErr) {
          this.log(`保存文字动态合集 MD 失败（${record.author}）：${mdErr?.message || mdErr}`, 'error');
        }
      }
      this.state.targets[url] = record;
      this._save();
      this._emitState();
      return { url, author, videos: record.videos, total: record.videos.length, fetchedAt: nowIso, markdownPath: record.markdownPath || '' };
    })().finally(() => {
      this.inflightLoads?.delete(dedupKey);
    });
    this.inflightLoads?.set(dedupKey, run);
    return run;
  }

  async checkNow({ trigger = 'manual' } = {}) {
    if (this.closed) return this.status();
    if (this.checking) return this.status();
    const rawConfig = this.getConfig() || {};
    const cfg = normalizeMonitorConfig(rawConfig);
    if (!cfg.urls.length) {
      this.lastSummary = '未配置监控博主';
      this.lastError = '';
      return this._emitState();
    }
    this.checking = true;
    this.checkProgress = { completed: 0, total: cfg.urls.length };
    this.lastError = '';
    this._emitState();
    let totalNew = 0;
    let totalBaseline = 0;
    const errors = [];
    const windowMs = RECENT_AUTO_DOWNLOAD_WINDOW_MS;
    try {
      const checkOneTarget = async targetUrl => {
        if (this.closed) return;
        const nowMs = this.clock();
        const nowIso = new Date(nowMs).toISOString();
        const record = this.state.targets[targetUrl] || { author: cleanAuthorName('', targetUrl), seenIds: [], initializedAt: null, lastCheckedAt: null, lastTitle: '', lastError: '', videos: [] };
        try {
          const cachedMap = new Map((record.videos || []).map(v => [v.id, v]));
          let feed = null;
          let lastFetchErr = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const timeoutMs = this.fetchTimeoutMs;
              let timer;
              try {
                feed = await Promise.race([
                  this.fetchFeed(targetUrl, { limit: DEFAULT_MONITOR_VIDEO_LIMIT, cachedMap, fetchImpl: this.fetchImpl, timeoutMs }),
                  new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error(`单博主抓取超时（>${Math.round(timeoutMs / 1000)}秒）`)), timeoutMs);
                    if (typeof timer.unref === 'function') timer.unref();
                  })
                ]);
              } finally {
                if (timer) clearTimeout(timer);
              }
              lastFetchErr = null;
              break;
            } catch (err) {
              lastFetchErr = err;
              if (this.closed || attempt >= 2) break;
              await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
            }
          }
          if (lastFetchErr) throw lastFetchErr;
          const items = Array.isArray(feed?.items) ? feed.items : [];
          if (feed?.author) record.author = cleanAuthorName(feed.author, targetUrl);
          record.lastCheckedAt = nowIso;
          record.lastError = '';
          if (items[0]?.title) record.lastTitle = items[0].title;

          const keepCap = (record.videos || []).length > DEFAULT_MONITOR_VIDEO_LIMIT ? MAX_CACHED_VIDEOS : DEFAULT_MONITOR_VIDEO_LIMIT;
          record.videos = mergeVideoLists(items, record.videos || [], keepCap);
          if (!isDevSocialUrl(targetUrl) && (!this.usesCustomFetch || typeof this.fetchImpl === 'function')) {
            const hasIncomplete = record.videos.some(v => isPlaceholderTitle(v.title, v.id) || !Number.isFinite(v.publishedAtMs) || !Number(v.duration) || !v.cover);
            if (hasIncomplete) {
              const healed = isXiaoyuzhouPodcastUrl(targetUrl)
                ? await enrichXiaoyuzhouItems(record.videos, { fetchImpl: this.fetchImpl || globalThis.fetch, cachedMap, enrichCover: true, maxFetch: 15 })
                : await enrichBilibiliItems(record.videos, { fetchImpl: this.fetchImpl || globalThis.fetch, cachedMap, enrichCover: true, maxFetch: 15 });
              record.videos = sortVideosLatestFirst(healed.items);
              if (healed.author && (!feed?.author || /^B站博主|^小宇宙播客|^https?:/i.test(record.author))) {
                record.author = cleanAuthorName(healed.author, targetUrl);
              }
            }
          }
          if (record.videos[0]?.title) record.lastTitle = record.videos[0].title;

          // Use enriched items (with healed timestamps/titles) instead of raw items so newly healed items are never missed
          const healedMap = new Map((record.videos || []).map(v => [v.id, v]));
          const evaluatedItems = items.map(item => healedMap.get(item.id) || item);

          const recentFresh = selectRecentFreshItems(evaluatedItems, { seenIds: record.seenIds || [], initializedAt: record.initializedAt, nowMs, windowMs });
          const transcribedKeys = collectTranscribedKeys(this.queue);
          const skippedTranscribed = [];
          const fresh = [];
          for (const item of recentFresh) {
            if (isItemAlreadyTranscribed(item, transcribedKeys)) skippedTranscribed.push(item);
            else fresh.push(item);
          }
          if (skippedTranscribed.length) {
            this.log(`博主监控跳过 ${skippedTranscribed.length} 条此前已转写过的视频（${record.author}）：${skippedTranscribed.map(i => i.title || i.id).slice(0, 3).join('、')}`, 'info');
          }
          const wasInitialized = Boolean(record.initializedAt);
          // Only mark items as seen if they have a valid publish timestamp (or during initial baseline / already transcribed).
          // Items temporarily missing publishedAtMs due to API rate limits stay unseen and will be re-checked next poll.
          const readyToMarkSeen = !wasInitialized
            ? evaluatedItems.map(i => i.id)
            : [
              ...evaluatedItems.filter(i => Number.isFinite(i.publishedAtMs)).map(i => i.id),
              ...fresh.map(i => i.id),
              ...skippedTranscribed.map(i => i.id)
            ];
          record.seenIds = [...new Set([...readyToMarkSeen, ...(record.seenIds || [])])].slice(0, MAX_SEEN_PER_TARGET);
          if (!record.initializedAt) record.initializedAt = nowIso;
          if (isDevSocialUrl(targetUrl) && record.videos.length) {
            try {
              const mdRes = syncCreatorFeedMarkdown({
                targetUrl,
                author: record.author,
                platform: getDevSocialPlatform(targetUrl),
                items: record.videos,
                outputDir: rawConfig.outputDir || '',
                stateDir: this.stateDir,
                nowIso
              });
              record.markdownPath = mdRes.filePath;
            } catch (mdErr) {
              this.log(`保存文字动态合集 MD 失败（${record.author}）：${mdErr?.message || mdErr}`, 'error');
            }
          }
          this.state.targets[targetUrl] = record;
          this._save();

          if (fresh.length) {
            if (isDevSocialUrl(targetUrl)) {
              totalNew += fresh.length;
              this.log(`开发者/社媒监控发现最近 3 天内 ${fresh.length} 条新动态（${record.author}），已整合写入 MD 合集并跳过视频下载。`, 'info');
              if (typeof this.onNewTasks === 'function') {
                await Promise.resolve(this.onNewTasks({ targetUrl, author: record.author, items: fresh, taskIds: [], taskType: 'feed-only', isFeedOnly: true, markdownPath: record.markdownPath || '' }))
                  .catch(err => this.log(`博主监控推送飞书提醒失败：${err?.message || err}`, 'error'));
              }
            } else {
              const taskInputs = fresh.map(item => ({ input: item.url, kind: 'url', type: cfg.taskType, mode: 'audio', author: record.author || '' }));
              const monitorTitleHints = {};
              const monitorAuthorHints = {};
              for (const item of fresh) {
                if (item.title && !isPlaceholderTitle(item.title, item.id)) {
                  monitorTitleHints[item.url] = item.title;
                  if (item.id) monitorTitleHints[item.id] = item.title;
                }
                if (record.author) {
                  monitorAuthorHints[item.url] = record.author;
                  if (item.id) monitorAuthorHints[item.id] = record.author;
                }
              }
              const { config: boundConfig, template: boundTemplate } = resolveCreatorTemplateConfig(rawConfig, targetUrl);
              const accepted = this.queue.enqueue(taskInputs, { ...boundConfig, monitorTitleHints, monitorAuthorHints });
              totalNew += fresh.length;
              this.log(`博主监控发现最近 3 天内 ${fresh.length} 条新视频（${record.author}${boundTemplate ? ` · 模板：${boundTemplate.name}` : ''}），已自动加入队列并同步飞书。`, 'info');
              if (typeof this.onNewTasks === 'function') {
                await Promise.resolve(this.onNewTasks({ targetUrl, author: record.author, items: fresh, taskIds: accepted.taskIds, taskType: cfg.taskType }))
                  .catch(err => this.log(`博主监控推送飞书提醒失败：${err?.message || err}`, 'error'));
              }
            }
          } else if (!wasInitialized) {
            totalBaseline += items.length;
            this.log(`博主监控已建立基线：${record.author}（记录 ${items.length} 条现有视频，首次拉取不自动下载；后续仅自动下载最近 3 天内新发布视频）。`, 'info');
          }
        } catch (error) {
          const message = String(error?.message || error).slice(0, 260);
          record.lastCheckedAt = nowIso;
          record.lastError = message;
          this.state.targets[targetUrl] = record;
          this._save();
          errors.push(`${record.author || targetUrl}：${message}`);
          this.log(`博主监控检查失败（${record.author || targetUrl}）：${message}`, 'error');
        } finally {
          this.checkProgress.completed = Math.min(this.checkProgress.total, (this.checkProgress.completed || 0) + 1);
          this._emitState();
        }
      };

      const concurrency = Math.min(this.checkConcurrency, cfg.urls.length);
      let cursor = 0;
      const workers = Array.from({ length: concurrency }, async () => {
        while (cursor < cfg.urls.length && !this.closed) {
          const idx = cursor++;
          await checkOneTarget(cfg.urls[idx]);
        }
      });
      await Promise.all(workers);
      this.lastRunAt = new Date(this.clock()).toISOString();
      this.lastError = errors.join('；');
      if (totalNew > 0) this.lastSummary = `发现最近 3 天内 ${totalNew} 条新视频，已自动入队转写`;
      else if (totalBaseline > 0) this.lastSummary = `已建立基线（${cfg.urls.length} 位博主），首次拉取不下载，后续仅自动下载最近 3 天内新视频`;
      else if (errors.length) this.lastSummary = `检查完成，${errors.length} 位博主获取异常`;
      else this.lastSummary = `${trigger === 'manual' ? '手动检查' : '定时检查'}完成，最近 3 天内暂无新视频`;
    } finally {
      this.checking = false;
      this._emitState();
    }
    return this.status();
  }
}

module.exports = {
  DEFAULT_WATCH_URLS,
  DEFAULT_INTERVAL_MINUTES,
  DEFAULT_MONITOR_VIDEO_LIMIT,
  RECENT_AUTO_DOWNLOAD_WINDOW_MS,
  sortVideosLatestFirst,
  normalizeWatchUrl,
  parseWatchUrls,
  normalizeIntervalMinutes,
  normalizeMonitorConfig,
  cleanAuthorName,
  isPlaceholderTitle,
  enrichBilibiliItems,
  enrichXiaoyuzhouItems,
  mergeVideoLists,
  extractPublishedInfo,
  extractLinksFromHtml,
  fetchCreatorFeed,
  fetchFeedItems,
  extractBiliMid,
  extractBiliBvid,
  resolveBiliMidFromVideoUrl,
  getWbiMixinKey,
  signWbiParams,
  parseBiliDurationText,
  extractMediaIdentityKeys,
  collectTranscribedKeys,
  selectRecentFreshItems,
  isGithubUrl,
  isXUrl,
  isDevSocialUrl,
  WebMonitor
};
