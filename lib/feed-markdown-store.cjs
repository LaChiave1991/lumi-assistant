'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseGithubTarget, parseXHandle, getDevSocialPlatform } = require('./github-x-monitor.cjs');

const ENTRY_START_RE = /^<!--\s*lumi-item-id:\s*([^\s]+)(?:\s+ts=(\d+))?\s*-->$/;

function sanitizeFileSegment(input, fallback = 'creator') {
  const cleaned = String(input || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function buildCreatorFileStem(targetUrl, author, platform) {
  const plat = String(platform || getDevSocialPlatform(targetUrl) || 'feed').toLowerCase();
  const gh = parseGithubTarget(targetUrl);
  if (gh) {
    return gh.type === 'repo'
      ? `GitHub_${sanitizeFileSegment(`${gh.owner}_${gh.repo}`, 'repo')}`
      : `GitHub_${sanitizeFileSegment(gh.owner, 'user')}`;
  }
  const xHandle = parseXHandle(targetUrl);
  if (xHandle) {
    return `X_${sanitizeFileSegment(xHandle, 'user')}`;
  }
  const prefix = plat === 'github' ? 'GitHub' : (plat === 'x' ? 'X' : sanitizeFileSegment(plat, 'Feed'));
  return `${prefix}_${sanitizeFileSegment(author || targetUrl, 'creator')}`;
}

function resolveFeedMarkdownPath({ targetUrl = '', author = '', platform = '', outputDir = '', stateDir = '' } = {}) {
  const baseDir = String(outputDir || '').trim()
    ? path.join(String(outputDir).trim(), '文字动态合集')
    : path.join(String(stateDir || '.').trim(), 'feed-notes');
  const stem = buildCreatorFileStem(targetUrl, author, platform);
  return path.join(baseDir, `${stem}.md`);
}

function formatLocalTimestamp(msOrIso) {
  const d = typeof msOrIso === 'number' && Number.isFinite(msOrIso)
    ? new Date(msOrIso)
    : (msOrIso ? new Date(msOrIso) : null);
  if (!d || Number.isNaN(d.getTime())) return '时间未知';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatPlatformLabel(platform) {
  const p = String(platform || '').toLowerCase();
  if (p === 'github') return 'GitHub';
  if (p === 'x') return 'X (Twitter)';
  return platform || '文字动态';
}

function renderEntryMarkdown(item) {
  const id = String(item?.id || '').trim() || `item_${Date.now()}`;
  const ts = Number.isFinite(item?.publishedAtMs) ? Math.floor(item.publishedAtMs) : 0;
  const timeText = formatLocalTimestamp(ts || item?.publishedAt);
  const title = String(item?.title || item?.url || id).replace(/\r?\n+/g, ' ').trim();
  const summary = String(item?.summary || '').replace(/\r\n/g, '\n').trim();
  const url = String(item?.url || '').trim();
  const kind = String(item?.kind || 'post').trim();
  const lines = [
    `<!-- lumi-item-id: ${id}${ts > 0 ? ` ts=${ts}` : ''} -->`,
    `## ${timeText} · ${title}`,
    `- **类型**：${kind}${url ? ` · **原文**：[查看链接](${url})` : ''}`
  ];
  if (summary && summary !== title) {
    lines.push('', ...summary.split('\n').map(l => `> ${l}`));
  }
  lines.push('');
  return lines.join('\n');
}

function parseExistingEntries(markdownText) {
  const entries = new Map();
  const lines = String(markdownText || '').replace(/\r\n/g, '\n').split('\n');
  let currentId = '';
  let currentTs = 0;
  let buf = [];
  const flush = () => {
    if (!currentId) return;
    entries.set(currentId, {
      id: currentId,
      ts: currentTs,
      raw: buf.join('\n').trim() + '\n'
    });
    currentId = '';
    currentTs = 0;
    buf = [];
  };
  for (const line of lines) {
    const m = line.match(ENTRY_START_RE);
    if (m) {
      flush();
      currentId = m[1];
      currentTs = m[2] ? Number(m[2]) : 0;
      buf.push(line);
    } else if (currentId) {
      buf.push(line);
    }
  }
  flush();
  return entries;
}

function syncCreatorFeedMarkdown({ targetUrl = '', author = '', platform = '', items = [], outputDir = '', stateDir = '', nowIso = new Date().toISOString() } = {}) {
  const textItems = (Array.isArray(items) ? items : []).filter(it => it && (it.id || it.url || it.title));
  const filePath = resolveFeedMarkdownPath({ targetUrl, author, platform, outputDir, stateDir });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  let existingText = '';
  try {
    if (fs.existsSync(filePath)) existingText = fs.readFileSync(filePath, 'utf8');
  } catch {}

  const merged = parseExistingEntries(existingText);
  let addedCount = 0;
  for (const item of textItems) {
    const id = String(item.id || '').trim();
    if (!id) continue;
    const isNew = !merged.has(id);
    if (isNew) addedCount += 1;
    const ts = Number.isFinite(item.publishedAtMs) ? Math.floor(item.publishedAtMs) : (merged.get(id)?.ts || 0);
    merged.set(id, {
      id,
      ts,
      raw: renderEntryMarkdown(item)
    });
  }

  const ordered = [...merged.values()].sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
  const displayAuthor = String(author || targetUrl || '未知博主').trim();
  const header = [
    `# ${displayAuthor} · 文字动态合集`,
    '',
    `- **来源主页**：${targetUrl || '—'}`,
    `- **平台**：${formatPlatformLabel(platform || getDevSocialPlatform(targetUrl))}`,
    `- **最后更新**：${formatLocalTimestamp(nowIso)}`,
    `- **累计收录**：${ordered.length} 条`,
    '',
    '---',
    ''
  ].join('\n');

  const body = ordered.map(e => e.raw.trim()).join('\n\n') + (ordered.length ? '\n' : '');
  const content = header + body;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);

  return { filePath, totalCount: ordered.length, addedCount };
}

module.exports = {
  buildCreatorFileStem,
  resolveFeedMarkdownPath,
  parseExistingEntries,
  syncCreatorFeedMarkdown
};
