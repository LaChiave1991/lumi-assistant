'use strict';

const XIAOYUZHOU_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Referer': 'https://www.xiaoyuzhoufm.com/',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
};

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function cleanXiaoyuzhouUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const u = new URL(text);
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.href.replace(/\/+$/, '');
  } catch {
    return text.replace(/\/+$/, '');
  }
}

function isXiaoyuzhouHost(urlOrHost) {
  try {
    const host = String(urlOrHost || '').includes('://') ? new URL(urlOrHost).hostname : String(urlOrHost || '');
    return /(?:^|\.)xiaoyuzhoufm\.com$/i.test(host);
  } catch {
    return false;
  }
}

function extractPodcastId(url) {
  const clean = cleanXiaoyuzhouUrl(url);
  if (!isXiaoyuzhouHost(clean)) return null;
  try {
    const u = new URL(clean);
    return u.pathname.match(/^\/podcast\/([A-Za-z0-9_-]+)/i)?.[1] || null;
  } catch {
    return null;
  }
}

function extractEpisodeId(url) {
  const clean = cleanXiaoyuzhouUrl(url);
  if (!isXiaoyuzhouHost(clean)) return null;
  try {
    const u = new URL(clean);
    return u.pathname.match(/^\/episode\/([A-Za-z0-9_-]+)/i)?.[1] || null;
  } catch {
    return null;
  }
}

function isXiaoyuzhouPodcastUrl(url) {
  return Boolean(extractPodcastId(url));
}

function isXiaoyuzhouEpisodeUrl(url) {
  return Boolean(extractEpisodeId(url));
}

function cleanXiaoyuzhouTitle(raw) {
  return decodeHtmlEntities(String(raw || ''))
    .replace(/\s*[-–—|·]\s*小宇宙(?:\s*[-–—|·]\s*听播客.*)?$/i, '')
    .trim();
}

function parsePubDateMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 1000000000) {
    return value > 100000000000 ? value : value * 1000;
  }
  const text = String(value || '').trim();
  if (!text) return null;
  if (/^\d{10,13}$/.test(text)) {
    const n = Number(text);
    return n > 100000000000 ? n : n * 1000;
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function extractNextData(html) {
  const text = String(html || '');
  const match = text.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try {
    return JSON.parse(match[1].trim());
  } catch {
    return null;
  }
}

function findNestedPodcast(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null;
  if (Array.isArray(obj.episodes) && obj.episodes.length && (obj.title || obj.pid || obj.author)) {
    return obj;
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      const found = findNestedPodcast(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function findNestedEpisode(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null;
  if ((obj.eid || obj.enclosure?.url || obj.media?.source?.url) && obj.title) {
    return obj;
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      const found = findNestedEpisode(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function extractAudioUrlFromEpisodeObj(ep) {
  const candidates = [
    ep?.enclosure?.url,
    ep?.media?.source?.url,
    ep?.media?.url,
    ep?.audioUrl,
    ep?.audio_url
  ].filter(v => typeof v === 'string' && /^https?:\/\//i.test(v.trim()));
  return candidates[0]?.trim() || '';
}

function extractAudioUrlFromHtml(html) {
  const text = decodeHtmlEntities(String(html || ''))
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/');
  const patterns = [
    /<meta[^>]+property=["']og:audio["'][^>]+content=["'](https?:\/\/[^"']+)["']/i,
    /<meta[^>]+content=["'](https?:\/\/[^"']+)["'][^>]+property=["']og:audio["']/i,
    /(?:enclosureUrl|enclosure_url|audioUrl|audio_url|mediaUrl|media_url)["']?\s*[:=]\s*["'](https?:\/\/[^"'\s\\]+)/i,
    /(https?:\/\/[^"'\s<>\\]+?\.(?:m4a|mp3)(?:\?[^"'\s<>\\]*)?)/i
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

function normalizeCoverUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) return 'https:' + text;
  if (/^http:\/\//i.test(text)) return 'https://' + text.slice(7);
  return /^https:\/\//i.test(text) ? text : '';
}

function extractCoverFromObj(obj) {
  const candidates = [
    obj?.image?.smallPicUrl,
    obj?.image?.thumbnailUrl,
    obj?.image?.picUrl,
    obj?.image?.middlePicUrl,
    obj?.image?.largePicUrl,
    typeof obj?.image === 'string' ? obj.image : '',
    obj?.cover,
    obj?.pic
  ];
  for (const c of candidates) {
    const clean = normalizeCoverUrl(c);
    if (clean) return clean;
  }
  return '';
}

function extractOgImage(html) {
  const m = String(html || '').match(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i)
    || String(html || '').match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']/i);
  return m ? normalizeCoverUrl(decodeHtmlEntities(m[1])) : '';
}

function parseXiaoyuzhouPodcastHtml(html, targetUrl = '') {
  const text = String(html || '');
  const nextData = extractNextData(text);
  const pageProps = nextData?.props?.pageProps || {};
  const podcast = pageProps.podcast || findNestedPodcast(pageProps) || null;
  const rawEpisodes = Array.isArray(podcast?.episodes)
    ? podcast.episodes
    : (Array.isArray(pageProps.episodes) ? pageProps.episodes : []);
  const podcastCover = extractCoverFromObj(podcast) || extractOgImage(text);

  let author = String(podcast?.title || podcast?.author || '').trim();
  if (!author) {
    const ogTitle = text.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
      || text.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    if (ogTitle) author = cleanXiaoyuzhouTitle(ogTitle[1]);
  }
  if (!author) {
    const titleTag = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) author = cleanXiaoyuzhouTitle(titleTag[1]);
  }
  if (!author) {
    const pid = extractPodcastId(targetUrl);
    author = pid ? `小宇宙播客 ${pid}` : '小宇宙播客';
  }

  const items = [];
  const seen = new Set();
  for (const ep of rawEpisodes) {
    const eid = String(ep?.eid || ep?.id || '').trim();
    if (!eid || seen.has(eid)) continue;
    seen.add(eid);
    const title = String(ep?.title || eid).trim();
    const duration = Number(ep?.duration) || 0;
    const publishedAtMs = parsePubDateMs(ep?.pubDate || ep?.publishedAt || ep?.createdAt);
    const publishedAt = Number.isFinite(publishedAtMs) ? new Date(publishedAtMs).toISOString() : '';
    const mediaUrl = extractAudioUrlFromEpisodeObj(ep);
    const cover = extractCoverFromObj(ep) || podcastCover;
    items.push({
      id: eid,
      url: `https://www.xiaoyuzhoufm.com/episode/${eid}`,
      title,
      duration,
      publishedAtMs,
      publishedAt,
      ...(cover ? { cover } : {}),
      ...(mediaUrl ? { mediaUrl } : {})
    });
  }

  // Fallback: extract episode links from HTML (both absolute and relative /episode/<eid>)
  if (!items.length) {
    for (const match of text.matchAll(/(?:https?:\/\/(?:www\.)?xiaoyuzhoufm\.com)?\/episode\/([A-Za-z0-9]{16,32})/gi)) {
      const eid = match[1];
      if (!eid || seen.has(eid)) continue;
      seen.add(eid);
      items.push({
        id: eid,
        url: `https://www.xiaoyuzhoufm.com/episode/${eid}`,
        title: eid,
        duration: 0,
        publishedAtMs: null,
        publishedAt: ''
      });
    }
  }

  return { author, items };
}

function parseXiaoyuzhouEpisodeHtml(html, episodeUrl = '') {
  const text = String(html || '');
  const eid = extractEpisodeId(episodeUrl) || '';
  const nextData = extractNextData(text);
  const pageProps = nextData?.props?.pageProps || {};
  const ep = pageProps.episode || findNestedEpisode(pageProps) || null;

  let title = String(ep?.title || '').trim();
  if (!title) {
    const ogTitle = text.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
      || text.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    if (ogTitle) title = cleanXiaoyuzhouTitle(ogTitle[1]);
  }
  if (!title) {
    const titleTag = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) title = cleanXiaoyuzhouTitle(titleTag[1]);
  }
  if (!title || /^小宇宙/.test(title)) return null;

  const author = String(ep?.podcast?.title || ep?.podcast?.author || ep?.author || '').trim();
  const podcastId = String(
    ep?.podcast?.pid
    || ep?.pid
    || text.match(/(?:https?:\/\/(?:www\.)?xiaoyuzhoufm\.com)?\/podcast\/([0-9a-f]{24})/i)?.[1]
    || ''
  ).trim();
  const podcastUrl = podcastId ? `https://www.xiaoyuzhoufm.com/podcast/${podcastId}` : '';
  const duration = Number(ep?.duration) || 0;
  const publishedAtMs = parsePubDateMs(ep?.pubDate || ep?.publishedAt || ep?.createdAt);
  const publishedAt = Number.isFinite(publishedAtMs) ? new Date(publishedAtMs).toISOString() : '';
  const mediaUrl = extractAudioUrlFromEpisodeObj(ep) || extractAudioUrlFromHtml(text);
  const cover = extractCoverFromObj(ep) || extractCoverFromObj(ep?.podcast) || extractOgImage(text);

  return {
    id: String(ep?.eid || eid).trim(),
    title,
    author,
    ...(podcastId ? { podcastId, podcastUrl } : {}),
    duration,
    publishedAtMs,
    publishedAt,
    ...(cover ? { cover } : {}),
    mediaUrl
  };
}

async function fetchXiaoyuzhouPodcastFeed(targetUrl, { fetchImpl = globalThis.fetch, limit = 0, timeoutMs = 25000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前环境缺少 HTTP 抓取能力，无法读取小宇宙播客。');
  const cleanUrl = cleanXiaoyuzhouUrl(targetUrl);
  const res = await fetchImpl(cleanUrl, {
    headers: XIAOYUZHOU_HEADERS,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`小宇宙播客页面请求失败（HTTP ${res.status}）`);
  const html = await res.text();
  const parsed = parseXiaoyuzhouPodcastHtml(html, cleanUrl);
  return {
    author: parsed.author,
    items: limit > 0 ? parsed.items.slice(0, limit) : parsed.items
  };
}

async function fetchXiaoyuzhouEpisode(episodeUrl, { fetchImpl = globalThis.fetch, signal, timeoutMs = 25000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前环境缺少 HTTP 抓取能力，无法读取小宇宙单集。');
  const cleanUrl = cleanXiaoyuzhouUrl(episodeUrl);
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const res = await fetchImpl(cleanUrl, {
    headers: XIAOYUZHOU_HEADERS,
    signal: combined
  });
  if (!res.ok) throw new Error(`小宇宙单集页面请求失败（HTTP ${res.status}）`);
  const html = await res.text();
  const parsed = parseXiaoyuzhouEpisodeHtml(html, cleanUrl);
  if (!parsed?.title) throw new Error('未能从小宇宙页面解析出单集标题。');
  return parsed;
}

module.exports = {
  XIAOYUZHOU_HEADERS,
  cleanXiaoyuzhouUrl,
  isXiaoyuzhouHost,
  isXiaoyuzhouPodcastUrl,
  isXiaoyuzhouEpisodeUrl,
  extractPodcastId,
  extractEpisodeId,
  parseXiaoyuzhouPodcastHtml,
  parseXiaoyuzhouEpisodeHtml,
  fetchXiaoyuzhouPodcastFeed,
  fetchXiaoyuzhouEpisode
};
