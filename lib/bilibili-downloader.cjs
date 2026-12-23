const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream/promises');

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com/',
  Origin: 'https://www.bilibili.com',
};

function assertHttpUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || '').trim());
  } catch {
    throw new Error(`Invalid HTTP URL: ${value}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  return parsed;
}

function requestRaw(url, { timeoutMs = 30000, headers = {}, maxRedirects = 5, signal } = {}) {
  const parsed = assertHttpUrl(url);
  const transport = parsed.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const request = transport.get(parsed, { headers: { ...DEFAULT_HEADERS, ...headers }, signal }, response => {
      const statusCode = response.statusCode || 0;
      const location = response.headers.location;
      if (statusCode >= 300 && statusCode < 400 && location) {
        response.resume();
        if (maxRedirects <= 0) {
          reject(Object.assign(new Error(`Too many redirects while requesting ${parsed.href}`), { code: 'TOO_MANY_REDIRECTS' }));
          return;
        }
        requestRaw(new URL(location, parsed).href, { timeoutMs, headers, signal, maxRedirects: maxRedirects - 1 })
          .then(resolve, reject);
        return;
      }
      resolve({ response, url: parsed.href });
    });

    request.setTimeout(timeoutMs, () => {
      request.destroy(Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    });
    request.once('error', reject);
  });
}

async function requestText(url, options = {}) {
  const { response } = await requestRaw(url, options);
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if ((response.statusCode || 0) < 200 || (response.statusCode || 0) >= 300) {
    const error = new Error(`HTTP ${response.statusCode}: ${text.slice(0, 500)}`);
    error.code = 'HTTP_STATUS';
    error.statusCode = response.statusCode;
    error.body = text;
    throw error;
  }
  return text;
}

async function requestJson(url, options = {}) {
  const text = await requestText(url, options);
  try {
    return JSON.parse(text);
  } catch (cause) {
    const error = new Error(`Invalid JSON response: ${cause.message}`);
    error.code = 'INVALID_JSON';
    throw error;
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function downloadFile(url, targetPath, {
  retries = 3,
  retryDelayMs = 1000,
  timeoutMs = 30000,
  attemptTimeoutMs = 120000,
  backupUrls = [],
  headers = {},
  onProgress = null,
} = {}) {
  assertHttpUrl(url);
  const resolvedTarget = path.resolve(targetPath);
  const partPath = `${resolvedTarget}.part`;
  fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
  // Only this call's validated partial data may be resumed. A stale .part file
  // could belong to a different resource or an expired CDN URL.
  fs.rmSync(partPath, { force: true });
  const urls = [...new Set([url, ...backupUrls].filter(Boolean))];
  urls.forEach(assertHttpUrl);
  let urlIndex = 0;
  let validator = null;
  let expectedTotal = 0;
  let resumedCurrentRoute = false;

  let lastError;
  for (let attempt = 1; attempt <= Math.max(1, retries); attempt += 1) {
    const controller = new AbortController();
    const deadlineTimer = setTimeout(() => controller.abort(new Error('Download attempt deadline exceeded')), Math.max(1, attemptTimeoutMs));
    try {
      let offset = validator && fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
      const rangeHeaders = offset ? { Range: `bytes=${offset}-`, 'If-Range': validator } : {};
      const { response } = await requestRaw(urls[urlIndex], { timeoutMs, headers: { ...headers, ...rangeHeaders }, signal: controller.signal });
      const statusCode = response.statusCode || 0;
      if (statusCode < 200 || statusCode >= 300) {
        const body = await (async () => {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          return Buffer.concat(chunks).toString('utf8').slice(0, 500);
        })();
        const error = new Error(`HTTP ${statusCode}: ${body}`);
        error.code = 'HTTP_STATUS';
        error.statusCode = statusCode;
        throw error;
      }

      const responseValidator = response.headers.etag && !String(response.headers.etag).startsWith('W/') ? response.headers.etag : response.headers['last-modified'];
      const contentLength = Number(response.headers['content-length'] || 0);
      if (statusCode === 206) {
        const range = String(response.headers['content-range'] || '').match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (!offset || !range || Number(range[1]) !== offset || Number(range[2]) < offset ||
            Number(range[2]) + 1 !== Number(range[3]) ||
            (contentLength && contentLength !== Number(range[2]) - offset + 1) ||
            (expectedTotal && Number(range[3]) !== expectedTotal) ||
            (responseValidator && validator !== responseValidator)) {
          response.destroy(); fs.rmSync(partPath, { force: true }); validator = null;
          throw new Error('Invalid or changed Content-Range; partial data discarded.');
        }
        expectedTotal = Number(range[3]);
      } else {
        // Server ignored Range or resource changed: never append a full body.
        offset = 0;
        expectedTotal = contentLength;
      }
      validator = responseValidator || null;
      const expectedBytes = expectedTotal;
      let receivedBytes = offset;
      response.on('data', chunk => {
        receivedBytes += chunk.length;
        if (typeof onProgress === 'function') {
          onProgress({ receivedBytes, expectedBytes, attempt });
        }
      });

      await pipeline(response, fs.createWriteStream(partPath, { flags: offset ? 'a' : 'w' }));
      const actualBytes = fs.statSync(partPath).size;
      if (expectedBytes > 0 && actualBytes !== expectedBytes) {
        throw new Error(`Incomplete download: expected ${expectedBytes} bytes, received ${actualBytes}`);
      }
      if (actualBytes <= 0) throw new Error('Downloaded file is empty.');

      fs.rmSync(resolvedTarget, { force: true });
      fs.renameSync(partPath, resolvedTarget);
      return resolvedTarget;
    } catch (error) {
      lastError = error;
      if (controller.signal.aborted) {
        lastError = Object.assign(new Error(`Download attempt deadline exceeded after ${attemptTimeoutMs}ms`), { code: 'ETIMEDOUT' });
      }
      // A CDN failure can switch route; partial bytes must not be mixed across
      // independent routes without validating the resource identity first.
      const canResumeCurrent = validator && fs.existsSync(partPath) && fs.statSync(partPath).size > 0 &&
        !resumedCurrentRoute && error.code !== 'HTTP_STATUS';
      if (canResumeCurrent) {
        // Backup availability must not disable validated Range recovery. Give
        // this route one resume before abandoning it for a different CDN.
        resumedCurrentRoute = true;
      } else if (urls.length > 1) {
        urlIndex = (urlIndex + 1) % urls.length;
        validator = null; expectedTotal = 0;
        resumedCurrentRoute = false;
      }
      if (!validator) fs.rmSync(partPath, { force: true });
      if (attempt >= Math.max(1, retries)) break;
      await delay(Math.max(0, retryDelayMs) * attempt);
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  fs.rmSync(partPath, { force: true });
  throw lastError || new Error('Download failed.');
}

function extractBVID(value) {
  const text = String(value || '').trim();
  if (/^BV[A-Za-z0-9]+$/.test(text)) return text;
  return text.match(/BV[A-Za-z0-9]+/)?.[0] || null;
}

async function getVideoInfo(bvid, options = {}) {
  const data = await requestJson(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, options);
  if (data.code !== 0) {
    const error = new Error(`Bilibili API error: ${data.message || data.code}`);
    error.apiCode = data.code;
    throw error;
  }
  if (!data.data?.cid) throw new Error('Bilibili response did not include a playable page.');
  return data.data;
}

async function getVideoPlayurl(bvid, cid, options = {}) {
  const url = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=80&fnval=16&fnver=0&fourk=1`;
  const data = await requestJson(url, options);
  if (data.code !== 0) {
    const error = new Error(`Bilibili play URL error: ${data.message || data.code}`);
    error.apiCode = data.code;
    throw error;
  }
  return data.data || {};
}

module.exports = {
  assertHttpUrl,
  requestJson,
  downloadFile,
  extractBVID,
  getVideoInfo,
  getVideoPlayurl,
};
