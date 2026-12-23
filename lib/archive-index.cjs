'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readJson, writeJson, objectState } = require('./json-state-store.cjs');
const { safeTitle } = require('./source-metadata.cjs');

const MAX_SCAN_BYTES = 256 * 1024;
const MAX_SYNTHESIS_CHARS_PER_DOC = 18000;

function fileExistsNonEmpty(file) {
  try {
    return Boolean(file && fs.existsSync(file) && fs.statSync(file).isFile() && fs.statSync(file).size > 0);
  } catch {
    return false;
  }
}

function findTaskFiles(task) {
  const outputs = Array.isArray(task?.outputs) ? task.outputs : [];
  let htmlPath = task?.artifacts?.htmlPath || outputs.find(f => /_(深度文章|视频分析)\.html?$/i.test(String(f))) || outputs.find(f => /\.html?$/i.test(String(f))) || '';
  let originalPath = task?.artifacts?.originalPath || outputs.find(f => /_原文\.md$/i.test(String(f))) || outputs.find(f => /\.md$/i.test(String(f))) || '';
  let mediaPath = task?.artifacts?.mediaPath || outputs.find(f => /\.(mp3|mp4|m4a|wav|webm)$/i.test(String(f))) || '';

  if (task?.outputDir && fs.existsSync(task.outputDir)) {
    try {
      const entries = fs.readdirSync(task.outputDir, { withFileTypes: true }).filter(e => e.isFile()).map(e => path.join(task.outputDir, e.name));
      if (!fileExistsNonEmpty(htmlPath)) {
        htmlPath = entries.find(f => /_(深度文章|视频分析)\.html?$/i.test(f)) || entries.find(f => /\.html?$/i.test(f)) || '';
      }
      if (!fileExistsNonEmpty(originalPath)) {
        originalPath = entries.find(f => /_原文\.md$/i.test(f)) || entries.find(f => /\.md$/i.test(f)) || '';
      }
      if (!fileExistsNonEmpty(mediaPath)) {
        mediaPath = entries.find(f => /\.(mp3|mp4|m4a|wav|webm)$/i.test(f)) || '';
      }
    } catch {}
  }

  return {
    htmlPath: fileExistsNonEmpty(htmlPath) ? path.resolve(htmlPath) : '',
    originalPath: fileExistsNonEmpty(originalPath) ? path.resolve(originalPath) : '',
    mediaPath: fileExistsNonEmpty(mediaPath) ? path.resolve(mediaPath) : '',
  };
}

function readPrefixUtf8(filePath, maxBytes = MAX_SCAN_BYTES) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    const size = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(size);
    const read = fs.readSync(fd, buf, 0, size, 0);
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function extractSnippet(text, query) {
  const hay = String(text || '');
  const needle = String(query || '').trim();
  if (!hay || !needle) return '';
  const idx = hay.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return '';
  const start = Math.max(0, idx - 60);
  const end = Math.min(hay.length, idx + needle.length + 100);
  const slice = hay.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${slice}${end < hay.length ? '…' : ''}`;
}

function loadArchiveMeta(metaFile) {
  if (!metaFile) return {};
  try {
    return readJson(metaFile, objectState, {}).state || {};
  } catch {
    return {};
  }
}

function updateArchiveMeta(metaFile, taskId, patch = {}) {
  const id = String(taskId || '').trim();
  if (!id) throw new Error('缺少归档任务 ID。');
  const current = loadArchiveMeta(metaFile);
  const prev = current[id] && typeof current[id] === 'object' ? current[id] : {};
  const nextItem = { ...prev };
  if (patch.starred !== undefined) nextItem.starred = Boolean(patch.starred);
  if (patch.tags !== undefined) {
    const list = Array.isArray(patch.tags) ? patch.tags : String(patch.tags || '').split(/[,，\s]+/);
    nextItem.tags = [...new Set(list.map(t => String(t).trim().slice(0, 24)).filter(Boolean))].slice(0, 12);
  }
  if (patch.note !== undefined) nextItem.note = String(patch.note || '').trim().slice(0, 500);
  nextItem.updatedAt = new Date().toISOString();
  current[id] = nextItem;
  writeJson(metaFile, current, objectState);
  return { taskId: id, ...nextItem };
}

function listArchiveItems(tasks = [], { metaFile = '', query = '', author = '', tag = '', starredOnly = false, limit = 200 } = {}) {
  const metaMap = loadArchiveMeta(metaFile);
  const q = String(query || '').trim().toLowerCase();
  const authorFilter = String(author || '').trim().toLowerCase();
  const tagFilter = String(tag || '').trim().toLowerCase();
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));

  const allEntries = [];
  const authorCounts = new Map();
  const tagCounts = new Map();
  let withHtml = 0;
  let withTranscript = 0;
  let starredCount = 0;

  for (const task of tasks) {
    if (!task || task.deletedAt) continue;
    const files = findTaskFiles(task);
    if (!files.htmlPath && !files.originalPath) continue;
    const meta = metaMap[task.id] && typeof metaMap[task.id] === 'object' ? metaMap[task.id] : {};
    const itemAuthor = String(task.author || task.sourceInfo?.author || '').trim();
    const tags = Array.isArray(meta.tags) ? meta.tags : [];
    const starred = Boolean(meta.starred);
    if (files.htmlPath) withHtml += 1;
    if (files.originalPath) withTranscript += 1;
    if (starred) starredCount += 1;
    if (itemAuthor) authorCounts.set(itemAuthor, (authorCounts.get(itemAuthor) || 0) + 1);
    for (const tg of tags) tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);

    allEntries.push({
      taskId: task.id,
      taskNumber: task.taskNumber || '',
      title: String(task.title || task.source || task.id).trim(),
      author: itemAuthor,
      source: task.source || task.input || '',
      outputDir: task.outputDir || '',
      htmlPath: files.htmlPath,
      originalPath: files.originalPath,
      mediaPath: files.mediaPath,
      hasHtml: Boolean(files.htmlPath),
      hasTranscript: Boolean(files.originalPath),
      templateName: task.config?.activePromptTemplateName || '',
      createdAt: task.createdAt || '',
      finishedAt: task.finishedAt || task.updatedAt || task.createdAt || '',
      starred,
      tags,
      note: String(meta.note || ''),
      snippet: '',
      matchSource: '',
    });
  }

  allEntries.sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')));

  const filtered = [];
  for (const item of allEntries) {
    if (starredOnly && !item.starred) continue;
    if (authorFilter && item.author.toLowerCase() !== authorFilter) continue;
    if (tagFilter && !item.tags.some(t => t.toLowerCase() === tagFilter)) continue;

    if (q) {
      const hay = `${item.title} ${item.author} ${item.tags.join(' ')} ${item.note} ${item.templateName}`.toLowerCase();
      if (hay.includes(q)) {
        item.matchSource = 'meta';
        filtered.push(item);
        continue;
      }
      if (item.originalPath) {
        const text = readPrefixUtf8(item.originalPath);
        const snippet = extractSnippet(text, q);
        if (snippet) {
          item.snippet = snippet;
          item.matchSource = 'transcript';
          filtered.push(item);
          continue;
        }
      }
      continue;
    }
    filtered.push(item);
  }

  return {
    items: filtered.slice(0, cap),
    total: filtered.length,
    authors: [...authorCounts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })).slice(0, 60),
    tags: [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })).slice(0, 60),
    stats: { totalItems: allEntries.length, withHtml, withTranscript, starred: starredCount },
  };
}

function readArchiveDocument(tasks = [], taskId = '', { kind = 'html' } = {}) {
  const task = tasks.find(t => t && !t.deletedAt && t.id === taskId);
  if (!task) throw new Error('未找到对应的归档记录。');
  const files = findTaskFiles(task);
  const want = kind === 'transcript' ? 'transcript' : 'html';
  const chosenPath = want === 'transcript'
    ? (files.originalPath || files.htmlPath)
    : (files.htmlPath || files.originalPath);
  if (!chosenPath) throw new Error('该任务尚未生成可阅读的原文或 HTML 文章。');
  if (task.outputDir) {
    const rel = path.relative(path.resolve(task.outputDir), path.resolve(chosenPath));
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('拒绝读取任务目录之外的文件。');
    }
  }
  const actualKind = chosenPath === files.htmlPath ? 'html' : 'transcript';
  const content = fs.readFileSync(chosenPath, 'utf8');
  return {
    taskId: task.id,
    title: String(task.title || task.id),
    author: String(task.author || task.sourceInfo?.author || ''),
    outputDir: task.outputDir || '',
    kind: actualKind,
    filePath: chosenPath,
    content,
    hasHtml: Boolean(files.htmlPath),
    hasTranscript: Boolean(files.originalPath),
  };
}

function buildSynthesisMarkdown(tasks = [], taskIds = [], { outputDir, title = '' } = {}) {
  const uniqueIds = [...new Set((Array.isArray(taskIds) ? taskIds : []).map(x => String(x || '').trim()).filter(Boolean))];
  if (uniqueIds.length < 2) throw new Error('请至少选择 2 篇包含原文的归档记录再生成专题综述。');
  if (uniqueIds.length > 10) throw new Error('单次专题综述最多支持合并 10 篇原文，避免超过模型上下文上限。');

  const docs = [];
  for (const id of uniqueIds) {
    const task = tasks.find(t => t && !t.deletedAt && t.id === id);
    if (!task) continue;
    const files = findTaskFiles(task);
    if (!files.originalPath) continue;
    const raw = fs.readFileSync(files.originalPath, 'utf8').trim();
    if (!raw) continue;
    const clipped = raw.length > MAX_SYNTHESIS_CHARS_PER_DOC
      ? `${raw.slice(0, MAX_SYNTHESIS_CHARS_PER_DOC)}\n\n[...原文较长，已截断保留前 ${MAX_SYNTHESIS_CHARS_PER_DOC} 字...]`
      : raw;
    docs.push({
      id: task.id,
      title: String(task.title || task.id).trim(),
      author: String(task.author || task.sourceInfo?.author || '').trim(),
      body: clipped,
    });
  }
  if (docs.length < 2) throw new Error('所选记录中有效原文不足 2 篇，无法生成专题综述。');

  const synthTitle = String(title || '').trim() || `多篇专题综述（${docs.length}篇：${docs[0].title.slice(0, 24)}等）`;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const targetDir = path.resolve(outputDir);
  fs.mkdirSync(targetDir, { recursive: true });
  const filePath = path.join(targetDir, `${safeTitle(synthTitle, 70)}_${stamp}.md`);

  const sections = [
    `# ${synthTitle}`,
    '',
    `> 由 Lumi 知识归档库合并生成，共包含 ${docs.length} 篇原始逐字稿，请跨篇提炼共性规律、分歧观点与体系化结论。`,
    '',
  ];
  docs.forEach((doc, idx) => {
    sections.push(`---`, '', `## 素材 ${idx + 1}：${doc.title}${doc.author ? `（作者/来源：${doc.author}）` : ''}`, '', doc.body, '');
  });
  fs.writeFileSync(filePath, sections.join('\n'), 'utf8');
  return { filePath, title: synthTitle, sourceCount: docs.length, sourceTitles: docs.map(d => d.title) };
}

function extractHtmlDigest(htmlPath, { maxHighlights = 5 } = {}) {
  if (!fileExistsNonEmpty(htmlPath)) return null;
  try {
    const html = fs.readFileSync(htmlPath, 'utf8');
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const clean = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/\s+/g, ' ').trim();
    const title = clean(titleMatch?.[1] || '');
    const headings = [...html.matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/gi)]
      .map(m => clean(m[1]))
      .filter(t => t.length >= 4 && t.length <= 60 && !/目录|导航|随堂|参考文献/.test(t));
    const uniqueHeadings = [...new Set(headings)].slice(0, maxHighlights);
    const bodyOnly = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');
    const leadPara = [...bodyOnly.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map(m => clean(m[1]))
      .find(t => t.length >= 30 && t.length <= 260) || '';
    return { title, lead: leadPara.slice(0, 180), highlights: uniqueHeadings };
  } catch {
    return null;
  }
}

module.exports = {
  findTaskFiles,
  loadArchiveMeta,
  updateArchiveMeta,
  listArchiveItems,
  readArchiveDocument,
  buildSynthesisMarkdown,
  extractHtmlDigest,
};
