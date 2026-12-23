'use strict';

function isCompleteHtmlDocument(html) {
  const value = String(html || '').trim();
  if (!/^<!doctype\s+html[\s>]/i.test(value)) return false;
  if (!/<html[\s>]/i.test(value)) return false;
  if (!/<body[\s>]/i.test(value)) return false;
  if (/TODO|TBD|<title>\s*\.{3}\s*<\/title>|<style>\s*\.{3}|<h1>\s*\.{3}|<!--\s*\u6bb5\u843d\u5f00\u59cb\s*-->|\u7701\u7565|\u6b64\u5904\u7565|\u7565\u53bb/i.test(value)) return false;
  return true;
}

function stripDeepSeekNoise(text) {
  let value = String(text || '');
  value = value.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const thinkEnd = value.lastIndexOf('</think>');
  if (thinkEnd >= 0) value = value.slice(thinkEnd + '</think>'.length);
  value = value.replace(/^\s*(?:\u597d\u7684|\u660e\u767d|\u4ee5\u4e0b\u662f|\u8fd9\u662f|\u8fd9\u662f\u4e00\u4e2a)[^\n<]*\n/i, '');
  return value.trimStart();
}

function normalizeHtmlDocument(fragment) {
  let value = String(fragment || '').trim();
  if (!value) return null;
  if (!/^<!doctype\s+html/i.test(value)) value = `<!DOCTYPE html>\n${value}`;
  if (!/<html[\s>]/i.test(value)) {
    const idx = value.search(/<body[\s>]/i);
    if (idx > 0) value = value.slice(0, idx) + '<html lang="zh">\n' + value.slice(idx);
  }
  if (!/<\/body>/i.test(value)) value = value.replace(/<\/html>\s*$/i, '') + '</body>\n</html>';
  if (!/<\/html>\s*$/i.test(value)) value += '\n</html>';
  return isCompleteHtmlDocument(value) ? value : null;
}

function extractHtmlFromDeepSeekAnswer(text, { log } = {}) {
  const value = stripDeepSeekNoise(String(text || ''));

  const fenced = value.match(/```(?:html|HTML)?\s*([\s\S]*?<\/html>)\s*```/);
  if (fenced && isCompleteHtmlDocument(fenced[1])) return fenced[1].trim();
  if (fenced) {
    const patched = normalizeHtmlDocument(fenced[1]);
    if (patched) return patched;
  }

  const htmlDocPattern = /<!doctype\s+html[\s>][\s\S]*?<\/html>/ig;
  const docs = [...value.matchAll(htmlDocPattern)].map(match => match[0].trim());
  const complete = docs.find(isCompleteHtmlDocument);
  if (complete) return complete;
  for (const doc of docs) {
    const patched = normalizeHtmlDocument(doc);
    if (patched) return patched;
  }

  const htmlPattern = /<html[\s>][\s\S]*?<\/html>/ig;
  const htmlOnlyDocs = [...value.matchAll(htmlPattern)].map(match => `<!DOCTYPE html>\n${match[0].trim()}`);
  const htmlOnlyComplete = htmlOnlyDocs.find(isCompleteHtmlDocument);
  if (htmlOnlyComplete) return htmlOnlyComplete;

  const partialDocMatch = value.match(/<!doctype\s+html[\s>][\s\S]*/i);
  if (partialDocMatch) {
    const patched = normalizeHtmlDocument(partialDocMatch[0].trim());
    if (patched) return patched;
  }

  const partialHtmlMatch = value.match(/<html[\s>][\s\S]*/i);
  if (partialHtmlMatch) {
    const patched = normalizeHtmlDocument(`<!DOCTYPE html>\n${partialHtmlMatch[0].trim()}`);
    if (patched) return patched;
  }

  if (/<!doctype\s+html/i.test(value)) log?.('DeepSeek returned malformed HTML-like text; waiting for a complete HTML5 document.');

  return null;
}

function apiChatCompletionsUrl(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('AI API Base URL is empty.');
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  if (/\/v1$/i.test(trimmed)) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function extractApiText(data) {
  if (!data) return '';
  if (typeof data.output_text === 'string') return data.output_text;
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  const content = choice?.message?.content ?? choice?.text ?? '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => part?.text || part?.content || '').join('\n');
  }
  return '';
}

module.exports = {
  isCompleteHtmlDocument,
  stripDeepSeekNoise,
  normalizeHtmlDocument,
  extractHtmlFromDeepSeekAnswer,
  apiChatCompletionsUrl,
  extractApiText,
};
