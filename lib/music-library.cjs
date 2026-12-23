'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const { readJson, writeJson, objectState } = require('./json-state-store.cjs');
const { resolveSource, safeTitle, parseBiliHtmlMetadata } = require('./source-metadata.cjs');
const { isXiaoyuzhouEpisodeUrl, cleanXiaoyuzhouUrl, extractEpisodeId, fetchXiaoyuzhouEpisode } = require('./xiaoyuzhou.cjs');
const { isNeteaseUrl, parseNeteaseUrl, extractNeteaseSongId } = require('./netease-music.cjs');

const MUSIC_VIRTUAL_HOST = 'https://music.lumi.local';
const DEFAULT_MUSIC_CONCURRENCY = 2;
const playlistSchema = value => {
  const obj = objectState(value);
  if (obj.tracks !== undefined && !Array.isArray(obj.tracks)) throw new Error('Expected tracks array');
  if (obj.playlists !== undefined && !Array.isArray(obj.playlists)) throw new Error('Expected playlists array');
  return obj;
};

function normalizeMusicUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (/^BV[0-9A-Za-z]{10}$/.test(text)) {
    return `https://www.bilibili.com/video/${text}/`;
  }
  if (isNeteaseUrl(text)) {
    const parsed = parseNeteaseUrl(text);
    return parsed ? parsed.canonicalUrl : null;
  }
  try {
    const u = new URL(text);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|spm_id_from|spm|from|share_|vd_source|buvid|is_story_h5|mid|plat_id|up_id|timestamp|unique_k)/i.test(key)) {
        u.searchParams.delete(key);
      }
    }
    if (/(?:^|\.)xiaoyuzhoufm\.com$/i.test(u.hostname)) {
      return cleanXiaoyuzhouUrl(u.href);
    }
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.href;
  } catch {
    return null;
  }
}

function parseMusicLinks(input) {
  const text = String(input || '').trim();
  if (!text) return [];
  const found = [];
  const urlMatches = text.match(/https?:\/\/[^\s<>"'，；]+/gi) || [];
  for (const raw of urlMatches) {
    const cleaned = raw.replace(/[.,;\])}。。，；]+$/g, '');
    const normalized = normalizeMusicUrl(cleaned);
    if (normalized) found.push(normalized);
  }
  if (!found.length) {
    for (const token of text.split(/[\r\n\s,，;；]+/)) {
      const normalized = normalizeMusicUrl(token);
      if (normalized) found.push(normalized);
    }
  }
  return [...new Set(found)];
}

function detectMusicPlatform(url) {
  const value = String(url || '');
  if (/(?:bilibili\.com|b23\.tv)/i.test(value) || /^BV[0-9A-Za-z]{10}$/.test(value)) return 'bilibili';
  if (/xiaoyuzhoufm\.com/i.test(value)) return 'xiaoyuzhou';
  if (isNeteaseUrl(value)) return 'netease';
  return 'generic';
}

function canonicalTrackKey(url) {
  const normalized = normalizeMusicUrl(url);
  if (!normalized) return '';
  const bv = normalized.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
  if (bv) {
    try {
      const p = new URL(normalized).searchParams.get('p') || '1';
      return `bili:${bv}:p${p}`;
    } catch {
      return `bili:${bv}:p1`;
    }
  }
  const eid = extractEpisodeId(normalized);
  if (eid) return `xyz:${eid}`;
  const nid = extractNeteaseSongId(normalized);
  if (nid) return `netease:${nid}`;
  return normalized;
}

function normalizeCoverUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) return 'https:' + text;
  if (/^http:\/\//i.test(text)) return 'https://' + text.slice(7);
  return /^https:\/\//i.test(text) ? text : '';
}

function extractSmartSongTitle(rawTitle) {
  const original = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  let candidate = original;
  // 1) Strip common audio/video file extensions (common in Bilibili multi-part names)
  candidate = candidate.replace(/\.(?:mp3|flac|wav|m4a|aac|ogg|ape|alac|mp4|mkv|webm|mov)$/i, '').trim();

  // 2) Prefer book-title brackets 《Song Name》 when there is a single clear pair
  const bookMatches = [...candidate.matchAll(/《([^《》]{1,80})》/g)];
  if (bookMatches.length === 1) {
    const inner = bookMatches[0][1].trim();
    if (inner.length >= 1) {
      candidate = inner;
    }
  } else {
    // 3) Strip noisy bracketed prefixes/suffixes like 【Hi-Res无损】 [4K] (Official MV)
    const noiseBracketRe = /(?:【[^】]*】|\[[^\]]*\])/g;
    const strippedBrackets = candidate.replace(noiseBracketRe, ' ').replace(/\s+/g, ' ').trim();
    if (strippedBrackets.length >= 1) {
      candidate = strippedBrackets;
    }
    // Strip parenthetical quality/marketing tags
    const noiseParenRe = /[（(][^）)]*(?:hi-?res|flac|无损|4k|8k|1080p|60fps|官方|official|mv|pv|live|纯享|完整版|完整|高清|歌词|字幕|动态歌词|建议戴耳机|耳机|杜比|全景声|音源|伴奏|cover|翻唱)[^）)]*[）)]/gi;
    const strippedParen = candidate.replace(noiseParenRe, ' ').replace(/\s+/g, ' ').trim();
    if (strippedParen.length >= 1) {
      candidate = strippedParen;
    }
  }

  // 4) Strip leading pure index / part numbers like "01.", "P3 ", "02 - "
  const strippedPrefix = candidate.replace(/^(?:(?:p|ep)\s*\d{1,3}|\d{1,3})\s*[.\-、:：\s]+\s*/i, '').trim();
  if (strippedPrefix.length >= 1) {
    candidate = strippedPrefix;
  }

  // 5) Strip trailing quality/marketing suffixes separated by / | -
  const strippedSuffix = candidate
    .replace(/(?:\s*[-–—|/·]\s*(?:hi-?res|flac|无损音质|无损|4k|1080p|60fps|official\s*mv|mv|纯享版?|完整版?|动态歌词|歌词版?|建议戴耳机|高音质))+$/i, '')
    .replace(/^[\s\-–—|/·_]+|[\s\-–—|/·_]+$/g, '')
    .trim();
  if (strippedSuffix.length >= 1) {
    candidate = strippedSuffix;
  }

  return candidate || original;
}

function isUsablePartTitle(partTitle) {
  const t = String(partTitle || '').trim();
  if (!t) return false;
  if (/^(?:p?\d+|第\d+[集话期p])$/i.test(t)) return false;
  return true;
}

function pickSmartTrackTitle(resolved, rawUrl = '') {
  const mainRaw = String(resolved?.title || '').trim();
  const info = resolved?.sourceInfo || {};
  const partTitle = String(info.partTitle || '').trim();
  const pageCount = Number(info.pageCount) || 0;
  let hasExplicitPart = false;
  try {
    const u = new URL(String(rawUrl || info.url || ''));
    hasExplicitPart = u.searchParams.has('p') || u.searchParams.has('cid');
  } catch {}

  const isMultiPart = info.platform === 'bilibili' && (pageCount > 1 || hasExplicitPart);
  if (isMultiPart && isUsablePartTitle(partTitle)) {
    const smartPart = extractSmartSongTitle(partTitle);
    const smartMain = mainRaw ? extractSmartSongTitle(mainRaw) : '';
    return {
      title: smartPart || partTitle,
      collectionTitle: smartMain && smartMain !== smartPart ? mainRaw : ''
    };
  }
  return {
    title: extractSmartSongTitle(mainRaw) || mainRaw,
    collectionTitle: ''
  };
}

async function expandBilibiliMultiPart(url, { fetchImpl = globalThis.fetch, signal } = {}) {
  const normalized = normalizeMusicUrl(url);
  if (!normalized || typeof fetchImpl !== 'function') return null;
  let u;
  try { u = new URL(normalized); } catch { return null; }
  if (!/(?:^|\.)bilibili\.com$/i.test(u.hostname)) return null;
  // If user explicitly specified a part (?p=N or ?cid=...), respect single-part selection
  if (u.searchParams.has('p') || u.searchParams.has('cid')) return null;
  const bvid = u.pathname.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
  if (!bvid) return null;

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Referer': 'https://www.bilibili.com/'
  };
  let title = '';
  let author = '';
  let cover = '';
  let pages = [];

  try {
    const res = await fetchImpl(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
      headers,
      signal: signal || AbortSignal.timeout(10000)
    });
    if (res?.ok) {
      const json = await res.json();
      if (json?.code === 0 && json.data) {
        title = String(json.data.title || '').trim();
        author = String(json.data.owner?.name || '').trim();
        cover = normalizeCoverUrl(json.data.pic || '');
        if (Array.isArray(json.data.pages)) pages = json.data.pages;
      }
    }
  } catch {}

  if (pages.length <= 1) {
    try {
      const htmlRes = await fetchImpl(`https://www.bilibili.com/video/${encodeURIComponent(bvid)}/`, {
        headers,
        signal: signal || AbortSignal.timeout(12000)
      });
      if (htmlRes?.ok) {
        const html = await htmlRes.text();
        const parsed = parseBiliHtmlMetadata(html, bvid);
        if (parsed?.pages?.length > 1) {
          title = title || parsed.title || '';
          author = author || parsed.author || '';
          pages = parsed.pages;
        }
      }
    } catch {}
  }

  if (pages.length <= 1) return null;

  const expandedUrls = [];
  const hints = {};
  for (const p of pages) {
    const pageNum = Number(p?.page || 0);
    if (!Number.isInteger(pageNum) || pageNum < 1) continue;
    const partUrl = `https://www.bilibili.com/video/${bvid}?p=${pageNum}`;
    const rawPart = String(p?.part || '').trim();
    const smartTitle = isUsablePartTitle(rawPart)
      ? (extractSmartSongTitle(rawPart) || rawPart)
      : (extractSmartSongTitle(title) || `${bvid} P${pageNum}`);
    expandedUrls.push(partUrl);
    hints[partUrl] = {
      title: smartTitle,
      author,
      cover,
      duration: Number(p?.duration) || 0,
      collectionTitle: title
    };
  }
  return expandedUrls.length > 1 ? { urls: expandedUrls, hints, collectionTitle: title } : null;
}

function defaultRunProcess(cmd, args, { signal, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, shell: false, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, signal }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} 执行失败：${String(stderr || err.message).split('\n')[0].slice(0, 260)}`));
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function measureIntegratedLufs(filePath, { ffmpegPath = 'ffmpeg', runProcess = defaultRunProcess, signal, targetLufs = -16 } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const { stderr } = await runProcess(
      ffmpegPath,
      ['-hide_banner', '-nostats', '-i', filePath, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'],
      { signal, timeoutMs: 60000 }
    );
    const match = String(stderr || '').match(/Integrated loudness:\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i);
    if (!match) return null;
    const integratedLufs = Number(match[1]);
    if (!Number.isFinite(integratedLufs) || integratedLufs < -70 || integratedLufs > 0) return null;
    const rawGain = targetLufs - integratedLufs;
    const replayGainDb = Math.round(Math.max(-10, Math.min(10, rawGain)) * 100) / 100;
    return { integratedLufs, replayGainDb };
  } catch {
    return null;
  }
}

async function convertAudioToFlac(inputPath, outputPath, { title = '', author = '', ffmpegPath = 'ffmpeg', runProcess = defaultRunProcess, signal } = {}) {
  const args = ['-hide_banner', '-y', '-v', 'error', '-i', inputPath, '-vn', '-c:a', 'flac'];
  if (title) args.push('-metadata', `title=${title}`);
  if (author) args.push('-metadata', `artist=${author}`);
  args.push(outputPath);
  await runProcess(ffmpegPath, args, { signal, timeoutMs: 180000 });
}

function defaultRunYtDlp(ytDlpPath, args, { onProgress, signal, timeoutMs = 45 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ytDlpPath, args, {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    let stdout = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGTERM'); } catch {}
      reject(new Error('无损音频下载超时。'));
    }, timeoutMs);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch {}
      reject(new Error('下载已取消。'));
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const parseLine = chunk => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (typeof onProgress === 'function') {
        const m = text.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
        if (m) {
          const pct = Math.min(95, Math.max(5, Math.round(Number(m[1]) * 0.9)));
          onProgress(pct);
        } else if (/\[ExtractAudio\]/i.test(text)) {
          onProgress(96);
        }
      }
    };
    child.stdout.on('data', parseLine);
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`无损音频下载失败（yt-dlp exit ${code}）：${stderr.trim().slice(-240) || '未知错误'}`));
    });
  });
}

function buildLosslessYtDlpArgs(targetUrl, outputTemplate, { platform = 'generic', referer = '', cookiesFile = '' } = {}) {
  const args = [
    '--no-playlist',
    '-f', 'bestaudio/best',
    '-x',
    '--audio-format', 'flac',
    '--audio-quality', '0',
    '--embed-metadata',
    '--socket-timeout', '30',
    '--retries', '3',
    '--fragment-retries', '10',
    '--extractor-retries', '3',
    '--retry-sleep', 'exp=1:20',
    '--continue',
    '--newline',
    '--no-overwrites'
  ];
  if (platform === 'bilibili') {
    args.push('--http-chunk-size', '10M', '--referer', referer || 'https://www.bilibili.com/');
    if (cookiesFile) args.push('--cookies', cookiesFile);
  } else if (platform === 'xiaoyuzhou') {
    args.push('--referer', referer || 'https://www.xiaoyuzhoufm.com/');
  } else if (referer) {
    args.push('--referer', referer);
  }
  args.push('-o', outputTemplate, '--', targetUrl);
  return args;
}

class MusicLibrary extends EventEmitter {
  constructor({
    rootDir,
    stateDir,
    getConfig = () => ({}),
    resolveMetadata = resolveSource,
    runYtDlp = defaultRunYtDlp,
    runProcess = defaultRunProcess,
    fetchImpl = globalThis.fetch,
    ytDlpPath = 'yt-dlp',
    ffmpegPath = 'ffmpeg',
    concurrency = DEFAULT_MUSIC_CONCURRENCY,
    biliAuth = null,
    neteaseClient = null,
    log = () => {}
  }) {
    super();
    this.rootDir = path.resolve(rootDir);
    this.stateDir = path.resolve(stateDir);
    this.getConfig = getConfig;
    this.resolveMetadata = resolveMetadata;
    this.runYtDlp = runYtDlp;
    this.runProcess = runProcess;
    this.fetchImpl = fetchImpl;
    this.ytDlpPath = ytDlpPath;
    this.ffmpegPath = ffmpegPath;
    this.concurrency = Math.max(1, Number(concurrency) || DEFAULT_MUSIC_CONCURRENCY);
    this.biliAuth = biliAuth;
    this.neteaseClient = neteaseClient;
    this.log = log;
    this.closed = false;
    this.backfilling = false;
    this.activeCount = 0;
    this.activeControllers = new Map();

    fs.mkdirSync(this.stateDir, { recursive: true });
    this.playlistFile = path.join(this.stateDir, 'playlist.json');
    const recovered = readJson(this.playlistFile, playlistSchema, { tracks: [], playlists: [] });
    const rawTracks = Array.isArray(recovered.state.tracks) ? recovered.state.tracks : [];
    this.tracks = rawTracks.map(item => {
      const copy = { ...item };
      if (copy.status === 'resolving' || copy.status === 'downloading') {
        copy.status = 'queued';
        copy.progress = 0;
      }
      return copy;
    });
    const validIds = new Set(this.tracks.map(t => t.id));
    const rawPlaylists = Array.isArray(recovered.state.playlists) ? recovered.state.playlists : [];
    this.playlists = rawPlaylists
      .filter(p => p && typeof p.id === 'string' && p.id && typeof p.name === 'string' && p.name.trim())
      .map(p => ({
        id: p.id,
        name: p.name.trim().slice(0, 60),
        trackIds: [...new Set((Array.isArray(p.trackIds) ? p.trackIds : []).filter(id => validIds.has(id)))],
        createdAt: p.createdAt || new Date().toISOString()
      }));
    this._save();
  }

  getMusicDir() {
    const cfg = this.getConfig() || {};
    const base = cfg.outputDir ? path.resolve(String(cfg.outputDir)) : this.rootDir;
    return path.join(base, 'LumiMusic');
  }

  _save() {
    writeJson(this.playlistFile, { tracks: this.tracks, playlists: this.playlists }, playlistSchema);
  }

  _decorateTrack(track) {
    const copy = { ...track };
    if (copy.status === 'ready') {
      if (!copy.filePath || !fs.existsSync(copy.filePath)) {
        copy.fileMissing = true;
      } else {
        copy.fileMissing = false;
      }
    }
    copy.audioUrl = copy.fileName ? `${MUSIC_VIRTUAL_HOST}/${encodeURIComponent(copy.fileName)}` : '';
    return copy;
  }

  status() {
    const musicDir = this.getMusicDir();
    const tracks = this.tracks.map(t => this._decorateTrack(t));
    const playlists = (this.playlists || []).map(p => ({
      id: p.id,
      name: p.name,
      trackIds: [...(p.trackIds || [])],
      createdAt: p.createdAt
    }));
    const counts = {
      total: tracks.length,
      ready: tracks.filter(t => t.status === 'ready' && !t.fileMissing).length,
      active: tracks.filter(t => ['queued', 'resolving', 'downloading'].includes(t.status)).length,
      failed: tracks.filter(t => t.status === 'failed').length
    };
    return { musicDir, tracks, playlists, counts };
  }

  _emitState() {
    const snapshot = this.status();
    this.emit('state', snapshot);
    return snapshot;
  }

  addLinks(rawInput, { hints = {}, playlistId = '' } = {}) {
    const urls = parseMusicLinks(rawInput);
    if (!urls.length) throw new Error('请输入有效的 B 站或小宇宙链接，支持一次粘贴多行。');

    const added = [];
    const skipped = [];
    const touchedIds = [];
    const existingByKey = new Map(this.tracks.map(t => [canonicalTrackKey(t.url), t]));

    for (const url of urls) {
      const key = canonicalTrackKey(url);
      const existing = existingByKey.get(key);
      if (existing) {
        touchedIds.push(existing.id);
        if (existing.status === 'failed' || (existing.status === 'ready' && (!existing.filePath || !fs.existsSync(existing.filePath)))) {
          existing.status = 'queued';
          existing.progress = 0;
          existing.error = '';
          added.push(existing);
        } else {
          skipped.push(existing);
        }
        continue;
      }
      const bv = url.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
      const eid = extractEpisodeId(url);
      const nid = extractNeteaseSongId(url);
      const hint = (hints && (hints[url] || (bv && hints[bv]) || (eid && hints[eid]) || (nid && hints[nid]))) || {};
      const platform = detectMusicPlatform(url);
      const track = {
        id: 'trk_' + crypto.randomBytes(6).toString('hex'),
        url,
        platform,
        title: String(hint.title || '').trim() || (bv || eid || (nid ? `网易云_${nid}` : url)),
        author: String(hint.author || '').trim(),
        cover: normalizeCoverUrl(hint.cover),
        duration: Number(hint.duration) || 0,
        ...(hint.collectionTitle ? { collectionTitle: String(hint.collectionTitle).trim() } : {}),
        fileName: '',
        filePath: '',
        format: 'FLAC',
        status: 'queued',
        progress: 0,
        error: '',
        addedAt: new Date().toISOString()
      };
      this.tracks.unshift(track);
      existingByKey.set(key, track);
      added.push(track);
      touchedIds.push(track.id);
    }

    if (playlistId) {
      const pl = this.playlists.find(p => p.id === playlistId);
      if (pl) {
        for (const tid of touchedIds) {
          if (!pl.trackIds.includes(tid)) pl.trackIds.unshift(tid);
        }
      }
    }

    this._save();
    const snapshot = this._emitState();
    this._pump();
    return { addedCount: added.length, skippedCount: skipped.length, state: snapshot };
  }

  async addLinksAsync(rawInput, { hints = {}, playlistId = '' } = {}) {
    const urls = parseMusicLinks(rawInput);
    if (!urls.length) throw new Error('请输入有效的 B 站或小宇宙链接，支持一次粘贴多行。');

    const finalUrls = [];
    const mergedHints = { ...(hints || {}) };
    for (const url of urls) {
      let expanded = null;
      const plat = detectMusicPlatform(url);
      if (plat === 'bilibili' && typeof this.fetchImpl === 'function') {
        try {
          expanded = await expandBilibiliMultiPart(url, { fetchImpl: this.fetchImpl });
        } catch {}
      } else if (plat === 'netease' && this.neteaseClient && typeof this.neteaseClient.expandCollection === 'function') {
        try {
          expanded = await this.neteaseClient.expandCollection(url);
        } catch {}
      }
      if (expanded?.urls?.length > 1) {
        // Reverse before unshift in addLinks so P1..PN appear in natural ascending order at top of playlist
        for (const subUrl of [...expanded.urls].reverse()) {
          finalUrls.push(subUrl);
          if (expanded.hints?.[subUrl]) {
            mergedHints[subUrl] = { ...(mergedHints[subUrl] || {}), ...expanded.hints[subUrl] };
          }
        }
      } else {
        finalUrls.push(url);
      }
    }
    return this.addLinks(finalUrls.join('\n'), { hints: mergedHints, playlistId });
  }

  createPlaylist(rawName) {
    const name = String(rawName || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) throw new Error('歌单名称不能为空。');
    if (this.playlists.some(p => p.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`歌单「${name}」已存在。`);
    }
    const playlist = {
      id: 'pl_' + crypto.randomBytes(5).toString('hex'),
      name,
      trackIds: [],
      createdAt: new Date().toISOString()
    };
    this.playlists.push(playlist);
    this._save();
    return { playlist, state: this._emitState() };
  }

  renamePlaylist(playlistId, rawName) {
    const pl = this.playlists.find(p => p.id === playlistId);
    if (!pl) throw new Error('未找到对应的歌单。');
    const name = String(rawName || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) throw new Error('歌单名称不能为空。');
    if (this.playlists.some(p => p.id !== playlistId && p.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`歌单「${name}」已存在。`);
    }
    pl.name = name;
    this._save();
    return this._emitState();
  }

  deletePlaylist(playlistId) {
    const idx = this.playlists.findIndex(p => p.id === playlistId);
    if (idx < 0) return this.status();
    this.playlists.splice(idx, 1);
    this._save();
    return this._emitState();
  }

  addTrackToPlaylist(playlistId, trackId) {
    const pl = this.playlists.find(p => p.id === playlistId);
    if (!pl) throw new Error('未找到对应的歌单。');
    const track = this.tracks.find(t => t.id === trackId);
    if (!track) throw new Error('未找到对应的歌曲。');
    if (!pl.trackIds.includes(trackId)) {
      pl.trackIds.unshift(trackId);
      this._save();
    }
    return this._emitState();
  }

  removeTrackFromPlaylist(playlistId, trackId) {
    const pl = this.playlists.find(p => p.id === playlistId);
    if (!pl) return this.status();
    const next = pl.trackIds.filter(id => id !== trackId);
    if (next.length !== pl.trackIds.length) {
      pl.trackIds = next;
      this._save();
    }
    return this._emitState();
  }

  setTrackPlaylists(trackId, playlistIds = []) {
    const track = this.tracks.find(t => t.id === trackId);
    if (!track) throw new Error('未找到对应的歌曲。');
    const wanted = new Set(Array.isArray(playlistIds) ? playlistIds : []);
    let changed = false;
    for (const pl of this.playlists || []) {
      const has = pl.trackIds.includes(trackId);
      const want = wanted.has(pl.id);
      if (want && !has) {
        pl.trackIds.unshift(trackId);
        changed = true;
      } else if (!want && has) {
        pl.trackIds = pl.trackIds.filter(id => id !== trackId);
        changed = true;
      }
    }
    if (changed) this._save();
    return this._emitState();
  }

  batchAddTracksToPlaylist(playlistId, trackIds = []) {
    const pl = this.playlists.find(p => p.id === playlistId);
    if (!pl) throw new Error('未找到对应的歌单。');
    const validIds = new Set(this.tracks.map(t => t.id));
    let changed = false;
    for (const tid of [...(Array.isArray(trackIds) ? trackIds : [])].reverse()) {
      if (!validIds.has(tid) || pl.trackIds.includes(tid)) continue;
      pl.trackIds.unshift(tid);
      changed = true;
    }
    if (changed) this._save();
    return this._emitState();
  }

  batchRemoveTracksFromPlaylist(playlistId, trackIds = []) {
    const pl = this.playlists.find(p => p.id === playlistId);
    if (!pl) return this.status();
    const drop = new Set(Array.isArray(trackIds) ? trackIds : []);
    const next = pl.trackIds.filter(id => !drop.has(id));
    if (next.length !== pl.trackIds.length) {
      pl.trackIds = next;
      this._save();
    }
    return this._emitState();
  }

  batchRemoveTracks(trackIds = [], { deleteFile = false } = {}) {
    const ids = [...new Set(Array.isArray(trackIds) ? trackIds : [])];
    for (const tid of ids) {
      const idx = this.tracks.findIndex(t => t.id === tid);
      if (idx < 0) continue;
      const [removed] = this.tracks.splice(idx, 1);
      for (const pl of this.playlists || []) {
        pl.trackIds = (pl.trackIds || []).filter(id => id !== tid);
      }
      const controller = this.activeControllers.get(tid);
      if (controller) {
        controller.abort();
        this.activeControllers.delete(tid);
      }
      if (deleteFile && removed?.filePath) {
        try {
          const musicDir = path.resolve(this.getMusicDir());
          const target = path.resolve(removed.filePath);
          if (target.startsWith(musicDir + path.sep) && fs.existsSync(target)) {
            fs.unlinkSync(target);
          }
        } catch {}
      }
    }
    this._save();
    return this._emitState();
  }

  retry(trackId) {
    const track = this.tracks.find(t => t.id === trackId);
    if (!track) throw new Error('未找到对应的歌单曲目。');
    if (['resolving', 'downloading'].includes(track.status)) return this.status();
    track.status = 'queued';
    track.progress = 0;
    track.error = '';
    this._save();
    const snapshot = this._emitState();
    this._pump();
    return snapshot;
  }

  remove(trackId, { deleteFile = false } = {}) {
    const idx = this.tracks.findIndex(t => t.id === trackId);
    if (idx < 0) return this.status();
    const [removed] = this.tracks.splice(idx, 1);
    for (const pl of this.playlists || []) {
      pl.trackIds = (pl.trackIds || []).filter(id => id !== trackId);
    }
    const controller = this.activeControllers.get(trackId);
    if (controller) {
      controller.abort();
      this.activeControllers.delete(trackId);
    }
    if (deleteFile && removed?.filePath) {
      try {
        const musicDir = path.resolve(this.getMusicDir());
        const target = path.resolve(removed.filePath);
        if (target.startsWith(musicDir + path.sep) && fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
      } catch {}
    }
    this._save();
    return this._emitState();
  }

  reorder(trackId, direction, { playlistId = '' } = {}) {
    if (playlistId && playlistId !== 'all') {
      const pl = this.playlists.find(p => p.id === playlistId);
      if (!pl) return this.status();
      const idx = pl.trackIds.indexOf(trackId);
      if (idx < 0) return this.status();
      const nextIdx = direction === 'up' ? idx - 1 : (direction === 'down' ? idx + 1 : idx);
      if (nextIdx < 0 || nextIdx >= pl.trackIds.length || nextIdx === idx) return this.status();
      const [item] = pl.trackIds.splice(idx, 1);
      pl.trackIds.splice(nextIdx, 0, item);
      this._save();
      return this._emitState();
    }
    const idx = this.tracks.findIndex(t => t.id === trackId);
    if (idx < 0) return this.status();
    const nextIdx = direction === 'up' ? idx - 1 : (direction === 'down' ? idx + 1 : idx);
    if (nextIdx < 0 || nextIdx >= this.tracks.length || nextIdx === idx) return this.status();
    const [item] = this.tracks.splice(idx, 1);
    this.tracks.splice(nextIdx, 0, item);
    this._save();
    return this._emitState();
  }

  rename(trackId, newTitle) {
    const track = this.tracks.find(t => t.id === trackId);
    if (!track) throw new Error('未找到对应的歌单曲目。');
    const clean = String(newTitle || '').replace(/\s+/g, ' ').trim();
    if (!clean) throw new Error('歌曲名称不能为空。');
    track.title = clean.slice(0, 160);
    track.customTitle = true;
    this._save();
    return this._emitState();
  }

  start() {
    this._pump();
    this._backfillLoudness().catch(() => {});
    return this.status();
  }

  async _backfillLoudness() {
    if (this.backfilling || this.closed) return;
    this.backfilling = true;
    try {
      while (!this.closed) {
        const pending = this.tracks.find(t =>
          t.status === 'ready' &&
          t.filePath &&
          fs.existsSync(t.filePath) &&
          !Number.isFinite(t.replayGainDb) &&
          !t._lufsScanned
        );
        if (!pending) break;
        pending._lufsScanned = true;
        const measured = await measureIntegratedLufs(pending.filePath, {
          ffmpegPath: this.ffmpegPath,
          runProcess: this.runProcess
        });
        if (measured && this.tracks.includes(pending)) {
          pending.integratedLufs = measured.integratedLufs;
          pending.replayGainDb = measured.replayGainDb;
          this._save();
          this._emitState();
        }
        await new Promise(resolve => setTimeout(resolve, 120));
      }
    } finally {
      this.backfilling = false;
    }
  }

  _pump() {
    if (this.closed) return;
    while (this.activeCount < this.concurrency) {
      const next = this.tracks.find(t => t.status === 'queued');
      if (!next) break;
      this.activeCount += 1;
      this._processTrack(next).finally(() => {
        this.activeCount -= 1;
        this._pump();
      });
    }
  }

  async _fetchBiliCoverFallback(bvid) {
    if (!bvid || typeof this.fetchImpl !== 'function') return '';
    try {
      const res = await this.fetchImpl(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://www.bilibili.com/' },
        signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) return '';
      const json = await res.json();
      return normalizeCoverUrl(json?.data?.pic || '');
    } catch {
      return '';
    }
  }

  async _processTrack(track) {
    const controller = new AbortController();
    this.activeControllers.set(track.id, controller);
    try {
      track.status = 'resolving';
      track.progress = 2;
      track.error = '';
      this._save();
      this._emitState();

      let mediaUrl = '';
      const originalInputUrl = track.url;
      if (track.platform === 'netease') {
        const songId = extractNeteaseSongId(track.url);
        if (songId && this.neteaseClient && typeof this.neteaseClient.getSongDetail === 'function') {
          try {
            const detail = await this.neteaseClient.getSongDetail(songId);
            if (detail) {
              if ((!track.customTitle && (!track.title || /^网易云_\d+$/.test(track.title))) && detail.title) track.title = detail.title;
              if (!track.author && detail.author) track.author = detail.author;
              if (!track.cover && detail.cover) track.cover = detail.cover;
              if (!track.duration && detail.duration) track.duration = detail.duration;
            }
          } catch {}
        }
      } else {
        try {
          const resolved = await this.resolveMetadata(track.url, {
            kind: 'url',
            signal: controller.signal,
            ytDlpPath: this.ytDlpPath
          });
          const picked = pickSmartTrackTitle(resolved, originalInputUrl);
          if (!track.customTitle && picked.title) {
            track.title = picked.title;
          }
          if (picked.collectionTitle) {
            track.collectionTitle = picked.collectionTitle;
          }
          if (resolved?.sourceInfo?.author) track.author = String(resolved.sourceInfo.author).trim();
          if (resolved?.sourceInfo?.mediaUrl) mediaUrl = String(resolved.sourceInfo.mediaUrl).trim();
          if (resolved?.sourceInfo?.platform) track.platform = resolved.sourceInfo.platform;
          if (resolved?.sourceInfo?.url) track.url = resolved.sourceInfo.url;
        } catch (metaErr) {
          if (controller.signal.aborted) throw metaErr;
        }
      }

      if (!track.cover) {
        if (isXiaoyuzhouEpisodeUrl(track.url)) {
          try {
            const ep = await fetchXiaoyuzhouEpisode(track.url, { fetchImpl: this.fetchImpl, signal: controller.signal, timeoutMs: 12000 });
            if (ep.cover) track.cover = normalizeCoverUrl(ep.cover);
            if (!track.duration && ep.duration) track.duration = ep.duration;
            if (!mediaUrl && ep.mediaUrl) mediaUrl = ep.mediaUrl;
            if (!track.author && ep.author) track.author = ep.author;
          } catch {}
        } else if (track.platform !== 'netease') {
          const bvid = track.url.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
          if (bvid) track.cover = await this._fetchBiliCoverFallback(bvid);
        }
      }

      if (!this.tracks.includes(track) || controller.signal.aborted) return;

      const musicDir = this.getMusicDir();
      fs.mkdirSync(musicDir, { recursive: true });
      const stem = `${safeTitle(track.title || track.id, 90)}_${track.id.slice(-6)}`;
      const fileName = `${stem}.flac`;
      const targetPath = path.join(musicDir, fileName);
      const outputTemplate = path.join(musicDir, `${stem}.%(ext)s`);

      track.status = 'downloading';
      track.progress = 5;
      this._save();
      this._emitState();

      let lastEmitAt = 0;
      const onProgress = pct => {
        if (pct === track.progress) return;
        track.progress = pct;
        const now = Date.now();
        if (now - lastEmitAt >= 400 || pct >= 95) {
          lastEmitAt = now;
          this._emitState();
        }
      };

      if (track.platform === 'netease') {
        await this._downloadNeteaseTrack(track, { targetPath, outputTemplate, onProgress, signal: controller.signal });
      } else {
        const downloadTarget = (track.platform === 'xiaoyuzhou' && mediaUrl) ? mediaUrl : track.url;
        let tempCookieFile = '';
        if (track.platform === 'bilibili' && this.biliAuth && typeof this.biliAuth.writeTempCookieFile === 'function') {
          try { tempCookieFile = this.biliAuth.writeTempCookieFile(); } catch {}
        }
        const args = buildLosslessYtDlpArgs(downloadTarget, outputTemplate, { platform: track.platform, cookiesFile: tempCookieFile });
        try {
          try {
            await this.runYtDlp(this.ytDlpPath, args, { onProgress, signal: controller.signal });
          } catch (dlErr) {
            if (controller.signal.aborted || downloadTarget === track.url) throw dlErr;
            const fallbackArgs = buildLosslessYtDlpArgs(track.url, outputTemplate, { platform: track.platform, cookiesFile: tempCookieFile });
            await this.runYtDlp(this.ytDlpPath, fallbackArgs, { onProgress, signal: controller.signal });
          }
        } finally {
          if (tempCookieFile) {
            try { fs.unlinkSync(tempCookieFile); } catch {}
          }
        }
      }

      if (!this.tracks.includes(track) || controller.signal.aborted) return;
      if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size <= 0) {
        throw new Error('未生成有效的 FLAC 无损音频文件。');
      }

      // Measure full-track integrated LUFS so playback maintains rock-solid constant volume
      const measured = await measureIntegratedLufs(targetPath, {
        ffmpegPath: this.ffmpegPath,
        runProcess: this.runProcess,
        signal: controller.signal
      });
      if (measured) {
        track.integratedLufs = measured.integratedLufs;
        track.replayGainDb = measured.replayGainDb;
      }

      track.fileName = fileName;
      track.filePath = targetPath;
      track.format = 'FLAC';
      track.status = 'ready';
      track.progress = 100;
      track.error = '';
      this._save();
      this._emitState();
      this.log(`音乐模式无损音频已就绪：${track.title}`, 'success');
    } catch (error) {
      if (!this.tracks.includes(track) || controller.signal.aborted) return;
      track.status = 'failed';
      track.error = String(error?.message || error).slice(0, 260);
      this._save();
      this._emitState();
      this.log(`音乐模式下载失败（${track.title}）：${track.error}`, 'error');
    } finally {
      this.activeControllers.delete(track.id);
    }
  }

  async _downloadNeteaseTrack(track, { targetPath, outputTemplate, onProgress, signal }) {
    const songId = extractNeteaseSongId(track.url);
    const stream = (songId && this.neteaseClient && typeof this.neteaseClient.resolveAudioStream === 'function')
      ? await this.neteaseClient.resolveAudioStream(songId)
      : null;

    if (stream?.url && typeof this.fetchImpl === 'function') {
      const ext = (stream.type || 'mp3').replace(/[^a-z0-9]/gi, '') || 'mp3';
      const tempRaw = `${targetPath}.src.${ext}`;
      try {
        onProgress(20);
        const res = await this.fetchImpl(stream.url, {
          headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://music.163.com/' },
          signal
        });
        if (!res?.ok) throw new Error(`网易云音频流请求失败（HTTP ${res?.status || 'err'}）`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length) throw new Error('网易云返回的音频流为空。');
        fs.writeFileSync(tempRaw, buf);
        onProgress(78);
        await convertAudioToFlac(tempRaw, targetPath, {
          title: track.title,
          author: track.author,
          ffmpegPath: this.ffmpegPath,
          runProcess: this.runProcess,
          signal
        });
        onProgress(96);
        return;
      } finally {
        try { if (fs.existsSync(tempRaw)) fs.unlinkSync(tempRaw); } catch {}
      }
    }

    // Fallback for VIP-only / gray Netease tracks: match full audio via Bilibili search + yt-dlp
    const query = [track.title, track.author].filter(Boolean).join(' ').trim();
    if (!query) throw new Error('该网易云曲目为版权受限或 VIP 专享，请配置网易云 Cookie 后重试。');
    let matchedBiliUrl = '';
    if (this.biliAuth && typeof this.biliAuth.searchVideos === 'function') {
      try {
        const sr = await this.biliAuth.searchVideos(query, { page: 1, pageSize: 5 });
        const best = (sr?.items || []).find(it => it?.url && (!track.duration || !it.duration || Math.abs(it.duration - track.duration) <= 45)) || sr?.items?.[0];
        if (best?.url) matchedBiliUrl = best.url;
      } catch {}
    }
    const fallbackTarget = matchedBiliUrl || `bilisearch1:${query}`;
    let tempCookieFile = '';
    if (this.biliAuth && typeof this.biliAuth.writeTempCookieFile === 'function') {
      try { tempCookieFile = this.biliAuth.writeTempCookieFile(); } catch {}
    }
    try {
      const args = buildLosslessYtDlpArgs(fallbackTarget, outputTemplate, { platform: 'bilibili', cookiesFile: tempCookieFile });
      await this.runYtDlp(this.ytDlpPath, args, { onProgress, signal });
    } catch {
      throw new Error('该网易云歌曲为 VIP/版权受限曲目且未匹配到替代音源，请在左侧配置网易云 Cookie 后重试。');
    } finally {
      if (tempCookieFile) {
        try { fs.unlinkSync(tempCookieFile); } catch {}
      }
    }
  }

  close() {
    this.closed = true;
    for (const controller of this.activeControllers.values()) {
      try { controller.abort(); } catch {}
    }
    this.activeControllers.clear();
  }
}

module.exports = {
  MUSIC_VIRTUAL_HOST,
  normalizeMusicUrl,
  parseMusicLinks,
  detectMusicPlatform,
  canonicalTrackKey,
  extractSmartSongTitle,
  pickSmartTrackTitle,
  expandBilibiliMultiPart,
  measureIntegratedLufs,
  convertAudioToFlac,
  buildLosslessYtDlpArgs,
  MusicLibrary
};
