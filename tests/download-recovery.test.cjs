const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { downloadFile } = require('../lib/bilibili-downloader.cjs');

async function fixture(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-http-'));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  return { url: `http://127.0.0.1:${server.address().port}`, target: path.join(dir, 'audio.mp4') };
}

test('interrupted download resumes validated partial bytes instead of restarting', async t => {
  const bytes = Buffer.alloc(64000, 7);
  const ranges = [];
  let calls = 0;
  const f = await fixture(t, (req, res) => {
    calls++; ranges.push(req.headers.range);
    const offset = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] || 0);
    res.writeHead(offset ? 206 : 200, { ETag: '"same-file"', 'Content-Length': bytes.length - offset,
      ...(offset ? { 'Content-Range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}` } : {}) });
    if (calls === 1) { res.write(bytes.subarray(0, 32000)); setTimeout(() => res.destroy(), 30); }
    else res.end(bytes.subarray(offset));
  });
  await downloadFile(f.url, f.target, { retryDelayMs: 0 });
  assert.equal(ranges[1], 'bytes=32000-');
  assert.deepEqual(fs.readFileSync(f.target), bytes);
});

test('continuous slow traffic cannot evade the total attempt deadline', async t => {
  const f = await fixture(t, (req, res) => {
    res.writeHead(200, { 'Content-Length': 100 });
    const timer = setInterval(() => res.write('a'), 10);
    const end = setTimeout(() => { clearInterval(timer); res.end('a'.repeat(80)); }, 200);
    res.on('close', () => { clearInterval(timer); clearTimeout(end); });
  });
  const start = Date.now();
  await assert.rejects(downloadFile(f.url, f.target, { retries: 1, timeoutMs: 1000, attemptTimeoutMs: 50 }), /deadline|timed out|abort/i);
  assert.ok(Date.now() - start < 500);
});

test('unavailable primary CDN switches to a supplied backup URL', async t => {
  const f = await fixture(t, (req, res) => {
    if (req.url === '/primary') { res.writeHead(503); res.end('offline'); }
    else res.end('valid backup audio');
  });
  await downloadFile(f.url + '/primary', f.target, { retries: 2, retryDelayMs: 0, backupUrls: [f.url + '/backup'] });
  assert.equal(fs.readFileSync(f.target, 'utf8'), 'valid backup audio');
});

test('server ignoring Range starts cleanly rather than duplicating partial bytes', async t => {
  let calls = 0;
  const f = await fixture(t, (req, res) => {
    calls++; res.writeHead(200, { ETag: '"same-file"', 'Content-Length': 8 });
    if (calls === 1) { res.write('1234'); setTimeout(() => res.destroy(), 30); }
    else res.end('12345678');
  });
  await downloadFile(f.url, f.target, { retryDelayMs: 0 });
  assert.equal(fs.readFileSync(f.target, 'utf8'), '12345678');
});

test('available backups do not disable same-CDN resume after an attempt deadline', async t => {
  const requests = [];
  const f = await fixture(t, (req, res) => {
    requests.push({ url: req.url, range: req.headers.range });
    if (req.headers.range) {
      res.writeHead(206, { ETag: '"same"', 'Content-Length': 4, 'Content-Range': 'bytes 4-7/8' });
      res.end('5678');
    } else {
      res.writeHead(200, { ETag: '"same"', 'Content-Length': 8 }); res.write('1234');
      const timer = setTimeout(() => res.end('5678'), 500);
      res.on('close', () => clearTimeout(timer));
    }
  });
  await downloadFile(f.url + '/primary', f.target, { retries: 3, retryDelayMs: 0, attemptTimeoutMs: 80,
    backupUrls: [f.url + '/backup'] });
  assert.equal(requests[1].url, '/primary');
  assert.equal(requests[1].range, 'bytes=4-');
  assert.equal(fs.readFileSync(f.target, 'utf8'), '12345678');
});
