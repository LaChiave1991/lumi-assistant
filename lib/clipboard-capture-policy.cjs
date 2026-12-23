'use strict';

const MAX_CLIPBOARD_LENGTH = 4000;
const DEFAULT_DEDUP_MS = 5 * 60 * 1000;

function stripTrailingPunctuation(url) {
  return String(url || '').replace(/[.,;)\]}>》】"'，。；！？、]+$/g, '');
}

function extractShareTitle(rawText, matchedUrl) {
  const text = String(rawText || '').trim();
  const bracket = text.match(/【([^【】]{2,80})】/);
  if (bracket) return bracket[1].trim();
  const withoutUrl = text
    .replace(matchedUrl, ' ')
    .replace(/复制.*打开.*$/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (withoutUrl.length >= 3 && withoutUrl.length <= 90) return withoutUrl;
  return '';
}

function normalizeUrlForDedup(url) {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|spm|from|share_|vd_source|buvid|is_story_h5|p_mid|unique_k|si|feature|pp)/i.test(key)) {
        u.searchParams.delete(key);
      }
    }
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.href;
  } catch {
    return String(url || '').trim();
  }
}

function classifyClipboardText(rawText) {
  const text = String(rawText || '').trim();
  if (!text || text.length > MAX_CLIPBOARD_LENGTH) return null;

  let candidateUrl = '';
  const urlMatches = text.match(/https?:\/\/[^\s<>"'，；。！？]+/gi) || [];
  if (urlMatches.length > 0) {
    candidateUrl = stripTrailingPunctuation(urlMatches[0]);
  } else if (/^BV[0-9A-Za-z]{10}$/.test(text)) {
    candidateUrl = `https://www.bilibili.com/video/${text}`;
  } else {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname || '/';
  const full = parsed.href;
  const titleHint = extractShareTitle(text, candidateUrl);

  // 1. Bilibili Creator Home
  if (host === 'space.bilibili.com' && /^\/\d+(?:\/|$)/.test(pathname)) {
    const mid = pathname.match(/^\/(\d+)/)[1];
    const url = `https://space.bilibili.com/${mid}`;
    return {
      platform: 'bilibili',
      kind: 'creator',
      label: 'B站 UP 主主页',
      accent: '#FB7299',
      url,
      dedupKey: url,
      titleHint,
      actions: ['monitor'],
    };
  }

  // 2. Bilibili Video / b23 short link
  if (/(^|\.)bilibili\.com$/.test(host) && (/^\/video\/(BV[0-9A-Za-z]{10}|av\d+)/i.test(pathname) || /^\/list\//.test(pathname))
    || host === 'b23.tv' || host === 'www.b23.tv') {
    const dedupKey = normalizeUrlForDedup(full);
    return {
      platform: 'bilibili',
      kind: 'media',
      label: 'B站视频',
      accent: '#FB7299',
      url: full,
      dedupKey,
      titleHint,
      actions: ['article', 'learning', 'memo', 'music'],
    };
  }

  // 3. Xiaoyuzhou Episode & Podcast Home
  if (/(^|\.)xiaoyuzhoufm\.com$/.test(host)) {
    if (/^\/episode\/[A-Za-z0-9]{16,32}/i.test(pathname)) {
      const eid = pathname.match(/^\/episode\/([A-Za-z0-9]{16,32})/i)[1];
      const url = `https://www.xiaoyuzhoufm.com/episode/${eid}`;
      return {
        platform: 'xiaoyuzhou',
        kind: 'media',
        label: '小宇宙播客',
        accent: '#3B82F6',
        url,
        dedupKey: url,
        titleHint,
        actions: ['article', 'learning', 'memo'],
      };
    }
    if (/^\/podcast\/[A-Za-z0-9]{16,32}/i.test(pathname)) {
      const pid = pathname.match(/^\/podcast\/([A-Za-z0-9]{16,32})/i)[1];
      const url = `https://www.xiaoyuzhoufm.com/podcast/${pid}`;
      return {
        platform: 'xiaoyuzhou',
        kind: 'creator',
        label: '小宇宙播客主页',
        accent: '#3B82F6',
        url,
        dedupKey: url,
        titleHint,
        actions: ['monitor'],
      };
    }
  }

  // 4. YouTube Video / Shorts
  if ((/(^|\.)youtube\.com$/.test(host) && (/^\/watch$/i.test(pathname) && parsed.searchParams.get('v') || /^\/shorts\/[A-Za-z0-9_-]{6,}/i.test(pathname)))
    || host === 'youtu.be' && /^\/[A-Za-z0-9_-]{6,}/.test(pathname)) {
    const dedupKey = normalizeUrlForDedup(full);
    return {
      platform: 'youtube',
      kind: 'media',
      label: 'YouTube 视频',
      accent: '#EF4444',
      url: full,
      dedupKey,
      titleHint,
      actions: ['article', 'learning', 'memo'],
    };
  }

  // 5. fs.blog Podcast
  if (/(^|\.)fs\.blog$/.test(host) && /^\/knowledge-project-podcast\/[^/]+/i.test(pathname)) {
    const dedupKey = normalizeUrlForDedup(full);
    return {
      platform: 'fsblog',
      kind: 'media',
      label: 'fs.blog 播客',
      accent: '#0F766E',
      url: full,
      dedupKey,
      titleHint,
      actions: ['article', 'learning', 'memo'],
    };
  }

  // 6. Netease Cloud Music
  if (/(^|\.)music\.163\.com$/.test(host) && /(song|playlist|album)\?id=\d+|\/#\/(song|playlist|album)\?id=\d+/i.test(full)) {
    const dedupKey = normalizeUrlForDedup(full);
    return {
      platform: 'netease',
      kind: 'music',
      label: '网易云音乐',
      accent: '#E11D48',
      url: full,
      dedupKey,
      titleHint,
      actions: ['music'],
    };
  }

  return null;
}

function createClipboardDedupTracker({ cooldownMs = DEFAULT_DEDUP_MS, now = Date.now } = {}) {
  const seen = new Map();
  return {
    shouldShow(dedupKey) {
      if (!dedupKey) return false;
      const t = now();
      const prev = seen.get(dedupKey);
      if (prev !== undefined && t - prev < cooldownMs) return false;
      seen.set(dedupKey, t);
      if (seen.size > 200) {
        for (const [k, ts] of seen) {
          if (t - ts >= cooldownMs) seen.delete(k);
        }
      }
      return true;
    },
    markHandled(dedupKey) {
      if (dedupKey) seen.set(dedupKey, now());
    },
    clear() {
      seen.clear();
    },
  };
}

function buildClipboardActionRequest(capture, action, baseConfig = {}) {
  if (!capture || !capture.url) throw new Error('无效的剪贴板捕获对象。');
  const cfg = { ...baseConfig, headless: true, deepSeekHeadless: true };
  if (action === 'article') {
    return { channel: 'task:download-transcribe-ai', payload: { input: capture.url, mode: 'audio', config: cfg, promptTemplateId: 'default-article' }, label: '深度长文' };
  }
  if (action === 'learning') {
    return { channel: 'task:download-transcribe-ai', payload: { input: capture.url, mode: 'audio', config: cfg, promptTemplateId: 'vibe-learning' }, label: 'Vibe Learning 交互学习页' };
  }
  if (action === 'memo') {
    return { channel: 'task:download-transcribe-ai', payload: { input: capture.url, mode: 'audio', config: cfg, promptTemplateId: 'research-memo' }, label: '研报深度摘要' };
  }
  if (action === 'transcribe') {
    return { channel: 'task:download-transcribe', payload: { input: capture.url, mode: 'audio', config: cfg }, label: '下载并转写' };
  }
  if (action === 'music') {
    return { channel: 'music:add', payload: { input: capture.url }, label: '加入无损音乐库' };
  }
  if (action === 'monitor') {
    return { channel: 'clipboard:add-monitor', payload: { url: capture.url }, label: '加入博主监控' };
  }
  throw new Error(`未知剪贴板操作：${action}`);
}

module.exports = {
  MAX_CLIPBOARD_LENGTH,
  DEFAULT_DEDUP_MS,
  classifyClipboardText,
  normalizeUrlForDedup,
  createClipboardDedupTracker,
  buildClipboardActionRequest,
};
