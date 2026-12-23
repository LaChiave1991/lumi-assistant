'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readJson, writeJson, objectState } = require('./json-state-store.cjs');

const NETEASE_HOST = 'music.163' + '.com';
const NETEASE_BASE = 'https://' + NETEASE_HOST;
const NETEASE_HOST_RE = new RegExp('(?:^|\\.)music\\.163' + '\\.com$', 'i');
const NETEASE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const neteaseAuthSchema = value => {
  const obj = objectState(value);
  if (obj.cookie !== undefined && typeof obj.cookie !== 'string') throw new Error('Invalid netease cookie');
  return obj;
};

function normalizeCoverUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) return 'https:' + text;
  if (/^http:\/\//i.test(text)) return 'https://' + text.slice(7);
  return /^https:\/\//i.test(text) ? text : '';
}

function isNeteaseUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return false;
  try {
    return NETEASE_HOST_RE.test(new URL(text).hostname);
  } catch {
    return false;
  }
}

function parseNeteaseUrl(raw) {
  const text = String(raw || '').trim();
  if (!text || !isNeteaseUrl(text)) return null;
  try {
    const normalizedText = text.replace('/#/', '/');
    const u = new URL(normalizedText);
    const id = u.searchParams.get('id') || u.pathname.match(/\/(?:song|playlist|album)\/(\d+)/)?.[1] || '';
    if (!/^\d+$/.test(id)) return null;
    if (/\/song(?:\/|$)/i.test(u.pathname)) {
      return { kind: 'song', id, canonicalUrl: `${NETEASE_BASE}/song?id=${id}` };
    }
    if (/\/playlist(?:\/|$)/i.test(u.pathname)) {
      return { kind: 'playlist', id, canonicalUrl: `${NETEASE_BASE}/playlist?id=${id}` };
    }
    if (/\/album(?:\/|$)/i.test(u.pathname)) {
      return { kind: 'album', id, canonicalUrl: `${NETEASE_BASE}/album?id=${id}` };
    }
    return null;
  } catch {
    return null;
  }
}

function extractNeteaseSongId(raw) {
  const parsed = parseNeteaseUrl(raw);
  return parsed?.kind === 'song' ? parsed.id : '';
}

function formatDurationMs(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (!sec) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function normalizeNeteaseSong(song) {
  const id = String(song?.id || '').trim();
  if (!/^\d+$/.test(id)) return null;
  const title = String(song?.name || '').trim() || `网易云_${id}`;
  const artists = Array.isArray(song?.ar) ? song.ar : (Array.isArray(song?.artists) ? song.artists : []);
  const author = artists.map(a => String(a?.name || '').trim()).filter(Boolean).join(' / ');
  const albumObj = song?.al || song?.album || {};
  const album = String(albumObj?.name || '').trim();
  const cover = normalizeCoverUrl(albumObj?.picUrl || albumObj?.artist?.img1v1Url || '');
  const durationMs = Number(song?.dt || song?.duration || 0);
  const duration = durationMs > 0 ? Math.round(durationMs / 1000) : 0;
  const fee = Number(song?.fee || 0);
  const hasLossless = Boolean(song?.sq || song?.hr);
  const qualityLabel = hasLossless ? '无损 FLAC' : (fee === 1 ? 'VIP/试听' : '320K');
  return {
    id,
    songId: id,
    platform: 'netease',
    url: `${NETEASE_BASE}/song?id=${id}`,
    title,
    author,
    album,
    cover,
    duration,
    durationText: formatDurationMs(durationMs),
    fee,
    qualityLabel
  };
}

class NeteaseMusicClient {
  constructor({ stateDir, fetchImpl = globalThis.fetch } = {}) {
    this.stateDir = path.resolve(stateDir);
    this.fetchImpl = fetchImpl;
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.authFile = path.join(this.stateDir, 'netease-auth.json');
    const recovered = readJson(this.authFile, neteaseAuthSchema, { cookie: '', updatedAt: '' });
    this.auth = {
      cookie: String(recovered.state.cookie || '').trim(),
      updatedAt: String(recovered.state.updatedAt || '')
    };
  }

  _save() {
    writeJson(this.authFile, this.auth, neteaseAuthSchema);
  }

  status() {
    const hasMusicU = /MUSIC_U=[^;\s]+/i.test(this.auth.cookie);
    return {
      configured: Boolean(this.auth.cookie),
      hasMusicU,
      updatedAt: this.auth.updatedAt || ''
    };
  }

  setCookie(rawCookie) {
    let text = String(rawCookie || '').replace(/[\r\n]+/g, ' ').trim();
    if (!text) throw new Error('请输入有效的网易云 Cookie（包含 MUSIC_U=...）。');
    if (!text.includes('=') && text.length >= 20) {
      text = `MUSIC_U=${text}`;
    }
    this.auth = { cookie: text, updatedAt: new Date().toISOString() };
    this._save();
    return this.status();
  }

  logout() {
    this.auth = { cookie: '', updatedAt: '' };
    this._save();
    return this.status();
  }

  _headers(extraCookie = '') {
    const base = ['os=pc', 'appver=2.9.7', 'channel=netease', this.auth.cookie, extraCookie]
      .map(s => String(s || '').trim())
      .filter(Boolean)
      .join('; ');
    return {
      'User-Agent': NETEASE_UA,
      'Referer': `${NETEASE_BASE}/`,
      'Origin': NETEASE_BASE,
      'Accept': 'application/json, text/plain, */*',
      'Cookie': base
    };
  }

  async searchSongs(rawKeyword, { page = 1, pageSize = 20 } = {}) {
    const keyword = String(rawKeyword || '').trim();
    if (!keyword) throw new Error('请输入要搜索的歌名、歌手或专辑关键词。');
    if (typeof this.fetchImpl !== 'function') throw new Error('当前环境缺少网络请求能力。');

    const safePage = Math.max(1, Math.min(20, Number(page) || 1));
    const safeSize = Math.max(10, Math.min(30, Number(pageSize) || 20));
    const offset = (safePage - 1) * safeSize;

    const endpoints = [
      {
        url: `${NETEASE_BASE}/api/cloudsearch/pc`,
        body: `s=${encodeURIComponent(keyword)}&type=1&offset=${offset}&limit=${safeSize}&total=true`
      },
      {
        url: `${NETEASE_BASE}/api/search/get/web`,
        body: `s=${encodeURIComponent(keyword)}&type=1&offset=${offset}&limit=${safeSize}&total=true`
      }
    ];

    let lastErr = '';
    for (const ep of endpoints) {
      try {
        const res = await this.fetchImpl(ep.url, {
          method: 'POST',
          headers: {
            ...this._headers(),
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: ep.body,
          signal: AbortSignal.timeout(12000)
        });
        if (!res?.ok) {
          lastErr = `HTTP ${res?.status || 'err'}`;
          continue;
        }
        const json = await res.json();
        if (json?.code !== 200) {
          lastErr = `code ${json?.code}: ${json?.message || json?.msg || ''}`;
          continue;
        }
        const rawSongs = Array.isArray(json?.result?.songs) ? json.result.songs : [];
        const items = rawSongs.map(normalizeNeteaseSong).filter(Boolean);
        const total = Number(json?.result?.songCount || items.length) || 0;
        const numPages = Math.max(1, Math.ceil(total / safeSize));
        return {
          keyword,
          page: safePage,
          numPages,
          total,
          items,
          configured: this.status().configured
        };
      } catch (err) {
        lastErr = String(err?.message || err);
      }
    }
    throw new Error(`网易云搜索失败（${lastErr || '网络异常'}），请稍后重试。`);
  }

  async getSongDetail(songId) {
    const id = String(songId || '').trim();
    if (!/^\d+$/.test(id) || typeof this.fetchImpl !== 'function') return null;
    try {
      const url = `${NETEASE_BASE}/api/song/detail/?id=${encodeURIComponent(id)}&ids=%5B${encodeURIComponent(id)}%5D`;
      const res = await this.fetchImpl(url, {
        headers: this._headers(),
        signal: AbortSignal.timeout(10000)
      });
      if (!res?.ok) return null;
      const json = await res.json();
      const first = Array.isArray(json?.songs) ? json.songs[0] : null;
      return normalizeNeteaseSong(first);
    } catch {
      return null;
    }
  }

  async expandCollection(rawUrl) {
    const parsed = parseNeteaseUrl(rawUrl);
    if (!parsed || parsed.kind === 'song' || typeof this.fetchImpl !== 'function') return null;

    if (parsed.kind === 'playlist') {
      const res = await this.fetchImpl(`${NETEASE_BASE}/api/v6/playlist/detail?id=${encodeURIComponent(parsed.id)}&n=200`, {
        headers: this._headers(),
        signal: AbortSignal.timeout(12000)
      });
      if (!res?.ok) return null;
      const json = await res.json();
      const pl = json?.playlist;
      const tracks = Array.isArray(pl?.tracks) ? pl.tracks : [];
      if (!tracks.length) return null;
      const collectionTitle = String(pl?.name || '').trim();
      const urls = [];
      const hints = {};
      for (const rawSong of tracks) {
        const norm = normalizeNeteaseSong(rawSong);
        if (!norm) continue;
        urls.push(norm.url);
        hints[norm.url] = {
          title: norm.title,
          author: norm.author,
          cover: norm.cover,
          duration: norm.duration,
          collectionTitle
        };
      }
      return urls.length ? { urls, hints, collectionTitle } : null;
    }

    if (parsed.kind === 'album') {
      const res = await this.fetchImpl(`${NETEASE_BASE}/api/album/${encodeURIComponent(parsed.id)}`, {
        headers: this._headers(),
        signal: AbortSignal.timeout(12000)
      });
      if (!res?.ok) return null;
      const json = await res.json();
      const album = json?.album;
      const songs = Array.isArray(album?.songs) ? album.songs : [];
      if (!songs.length) return null;
      const collectionTitle = String(album?.name || '').trim();
      const urls = [];
      const hints = {};
      for (const rawSong of songs) {
        const norm = normalizeNeteaseSong(rawSong);
        if (!norm) continue;
        urls.push(norm.url);
        hints[norm.url] = {
          title: norm.title,
          author: norm.author,
          cover: norm.cover,
          duration: norm.duration,
          collectionTitle
        };
      }
      return urls.length ? { urls, hints, collectionTitle } : null;
    }

    return null;
  }

  async resolveAudioStream(songId) {
    const id = String(songId || '').trim();
    if (!/^\d+$/.test(id) || typeof this.fetchImpl !== 'function') return null;

    const attempts = [
      `${NETEASE_BASE}/api/song/enhance/player/url/v1?ids=%5B${encodeURIComponent(id)}%5D&level=lossless&encodeType=flac`,
      `${NETEASE_BASE}/api/song/enhance/player/url?ids=%5B${encodeURIComponent(id)}%5D&br=320000`
    ];

    for (const apiUrl of attempts) {
      try {
        const res = await this.fetchImpl(apiUrl, {
          headers: this._headers(),
          signal: AbortSignal.timeout(10000)
        });
        if (!res?.ok) continue;
        const json = await res.json();
        const item = Array.isArray(json?.data) ? json.data[0] : null;
        const streamUrl = String(item?.url || '').trim();
        if (!streamUrl || item?.freeTrialInfo) continue;
        return {
          url: streamUrl.replace(/^http:\/\//i, 'https://'),
          br: Number(item?.br || 0),
          type: String(item?.type || 'mp3').toLowerCase(),
          size: Number(item?.size || 0)
        };
      } catch {}
    }
    return null;
  }
}

module.exports = {
  NeteaseMusicClient,
  isNeteaseUrl,
  parseNeteaseUrl,
  extractNeteaseSongId,
  normalizeNeteaseSong
};
