'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { setTimeout: retryWait } = require('node:timers/promises');

function safeTitle(rawTitle, maxLength = 120) {
  if (typeof rawTitle !== 'string' || !rawTitle.trim()) throw new Error('未获取作者原标题，请重试元数据阶段。');
  let title = rawTitle.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, value => '_'.repeat(value.length));
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(title)) title = '_' + title;
  title = [...title].join('').slice(0, maxLength);
  if (/[\uD800-\uDBFF]$/.test(title)) title = title.slice(0,-1);
  return title.replace(/[. ]+$/g, value => '_'.repeat(value.length));
}
function metadataProcess(command,args,options) {
  return new Promise((resolve,reject) => execFile(command,args,{windowsHide:true,shell:false,encoding:'utf8',timeout:options.timeoutMs || 60000,signal:options.signal,maxBuffer:256*1024},(error,stdout,stderr)=>error ? reject(error) : resolve({stdout,stderr})));
}
const biliHost = host => /(?:^|\.)bilibili\.com$/i.test(host);
const shortHost = host => /^(?:www\.)?b23\.tv$/i.test(host);
const metadataHeaders = {'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36','Referer':'https://www.bilibili.com/','Accept-Language':'zh-CN,zh;q=0.9,en;q=0.8'};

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

function cleanBiliPageTitle(raw) {
  return decodeHtmlEntities(String(raw || ''))
    .replace(/_哔哩哔哩_bilibili\s*$/i, '')
    .replace(/\s*[-–—|]\s*哔哩哔哩\s*$/i, '')
    .trim();
}

function normalizeCoverUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) return 'https:' + text;
  if (/^http:\/\//i.test(text)) return 'https://' + text.slice(7);
  return /^https:\/\//i.test(text) ? text : '';
}

function parseBiliHtmlMetadata(html, bvid) {
  const text = String(html || '');
  if (!text) return null;
  let title = '';
  let author = '';
  let duration = 0;
  let pubdate = 0;
  let cover = '';
  let pages = [];

  // 1) Try window.__INITIAL_STATE__ JSON block (has exact title, pages, cid, owner, duration, pubdate, pic)
  const stateIdx = text.indexOf('window.__INITIAL_STATE__=');
  if (stateIdx >= 0) {
    const start = text.indexOf('{', stateIdx);
    const endMarker = text.indexOf(';(function()', start);
    const endScript = text.indexOf('</script>', start);
    const end = endMarker > start ? endMarker : (endScript > start ? endScript : -1);
    if (start >= 0 && end > start) {
      const rawJson = text.slice(start, end).trim().replace(/;\s*$/, '');
      try {
        const state = JSON.parse(rawJson);
        const video = state?.videoData || state?.videoInfo || null;
        if (video && typeof video === 'object') {
          if (video.title) title = String(video.title).trim();
          if (video.owner?.name) author = String(video.owner.name).trim();
          if (Number(video.duration) > 0) duration = Number(video.duration);
          if (Number(video.pubdate || video.ctime) > 1000000000) pubdate = Number(video.pubdate || video.ctime);
          if (video.pic) cover = normalizeCoverUrl(video.pic);
          if (Array.isArray(video.pages) && video.pages.length) pages = video.pages;
          else if (video.cid) pages = [{ page: 1, cid: video.cid, part: '' }];
        }
      } catch {}
    }
  }

  // 2) Fallback to OpenGraph / meta / <title>
  if (!title) {
    const ogMatch = text.match(/<meta[^>]+(?:property|name)=["']og:title["'][^>]+content=["']([^"']+)["']/i)
      || text.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:title["']/i);
    if (ogMatch) title = cleanBiliPageTitle(ogMatch[1]);
  }
  if (!title) {
    const titleTag = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) title = cleanBiliPageTitle(titleTag[1]);
  }
  if (!author) {
    const authorMeta = text.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i)
      || text.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']author["']/i);
    if (authorMeta) author = decodeHtmlEntities(authorMeta[1]).trim();
  }
  if (!cover) {
    const ogImg = text.match(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i)
      || text.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']/i);
    if (ogImg) cover = normalizeCoverUrl(decodeHtmlEntities(ogImg[1]));
  }
  if (!title || /^BV[0-9A-Za-z]{10}$/.test(title) || /^哔哩哔哩$|^出错啦/.test(title)) return null;
  return { title, author, duration, pubdate, cover, pages, bvid };
}
function boundedSignal(options) {
  const deadline=AbortSignal.timeout(options.timeoutMs || 30000);
  return options.signal ? AbortSignal.any([options.signal,deadline]) : deadline;
}
async function transientRetry(operation,signal,options) {
  for(let attempt=0;attempt<3;attempt++) {
    signal.throwIfAborted();
    try{return await operation();}catch(error) {
      signal.throwIfAborted();
      const code=error.code || error.cause?.code;
      const transient=error.retryable || ['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(code);
      if(!transient || attempt===2)throw error;
      if(options.retrySleep)await options.retrySleep(300*(attempt+1),signal);
      else await retryWait(300*(attempt+1),undefined,{signal});
    }
  }
}
async function checkedResponse(url,signal,options) {
  return transientRetry(async()=>{
    const response=await (options.fetchResponse || fetch)(url,{signal,redirect:'manual',headers:metadataHeaders});
    if(response.status===429 || response.status>=500) {
      await response.body?.cancel().catch(()=>{});
      throw Object.assign(new Error(`B站网络暂时不可用 HTTP ${response.status}`),{retryable:true});
    }
    return response;
  },signal,options);
}
async function expandBiliShortLink(input,options) {
  let current=new URL(input);const signal=boundedSignal(options);
  const requestedPart=current.searchParams.get('p'),requestedCid=current.searchParams.get('cid');
  for(let redirects=0;redirects<5;redirects++) {
    const response=await checkedResponse(current.href,signal,options);
    const location=response.headers.get('location');
    await response.body?.cancel().catch(()=>{});
    if(response.status<300 || response.status>=400 || !location)throw new Error(`B站短链接未返回有效跳转地址（HTTP ${response.status}），请提供完整视频链接。`);
    const next=new URL(location,current);
    if(!['http:','https:'].includes(next.protocol) || (!shortHost(next.hostname)&&!biliHost(next.hostname)))throw new Error('B站短链接跳转目标不是有效 Bilibili 地址。');
    if(biliHost(next.hostname)) {
      if(!next.pathname.match(/\bBV[A-Za-z0-9]+/))throw new Error('B站短链接目标不是 BV 视频，请提供完整视频链接。');
      if(requestedPart!==null)next.searchParams.set('p',requestedPart);
      if(requestedCid!==null)next.searchParams.set('cid',requestedCid);
      return next;
    }
    current=next;
  }
  throw new Error('B站短链接跳转次数超过上限（5），停止解析。');
}
async function resolveSource(input, options = {}) {
  const text = String(input || '');
  options.signal?.throwIfAborted();
  const isLocal = options.kind === 'file' || options.kind === 'markdown' || (!/^https?:\/\//i.test(text) && !/^BV[A-Za-z0-9]+$/.test(text));
  if (isLocal) {
    const localPath = path.resolve(text);
    if (!fs.statSync(localPath).isFile()) throw new Error('来源不是可读取文件。');
    const title = path.basename(localPath, path.extname(localPath));
    return {title,sourceInfo:{platform:'local',rawTitle:title,safeTitle:safeTitle(title),localPath,basename:path.basename(localPath)}};
  }
  let url = /^BV[A-Za-z0-9]+$/.test(text) ? new URL(`https://www.bilibili.com/video/${text}`) : new URL(text);
  if (!['http:','https:'].includes(url.protocol)) throw new Error('仅支持 HTTP/HTTPS 来源。');
  if(require('./fsblog-podcast.cjs').isFsBlog(url.href))return require('./fsblog-podcast.cjs').resolveFsBlog(url.href,options);
  const xiaoyuzhou = require('./xiaoyuzhou.cjs');
  if (xiaoyuzhou.isXiaoyuzhouEpisodeUrl(url.href)) {
    const cleanUrl = xiaoyuzhou.cleanXiaoyuzhouUrl(url.href);
    const eid = xiaoyuzhou.extractEpisodeId(cleanUrl);
    try {
      const ep = await xiaoyuzhou.fetchXiaoyuzhouEpisode(cleanUrl, {
        fetchImpl: options.fetchResponse || globalThis.fetch,
        signal: options.signal,
        timeoutMs: options.timeoutMs || 25000
      });
      return {
        title: ep.title,
        sourceInfo: {
          platform: 'xiaoyuzhou',
          rawTitle: ep.title,
          safeTitle: safeTitle(ep.title),
          url: cleanUrl,
          id: ep.id || eid || '',
          author: ep.author || '',
          mediaUrl: ep.mediaUrl || '',
          internalStem: eid ? `xyz_${eid}` : undefined
        }
      };
    } catch (xyzError) {
      if (options.signal?.aborted || options.fetchResponse) throw xyzError;
    }
  }
  if(shortHost(url.hostname))url=await expandBiliShortLink(url.href,options);
  const bvid = /(?:^|\.)bilibili\.com$/i.test(url.hostname) ? url.pathname.match(/\bBV[A-Za-z0-9]+/)?.[0] : null;
  if (bvid) {
    const api = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`;
    const signal=boundedSignal(options);
    let video=null, apiError=null;
    try {
      const data=await transientRetry(async()=>{
        if(options.fetchJson){
          const json=await options.fetchJson(api,{signal});
          if(json&&(json.code===-799||json.code===-412))throw Object.assign(new Error(`Bilibili metadata rate limited: ${json.message||json.code}`),{retryable:true,rateLimited:true});
          return json;
        }
        const response=await (options.fetchResponse || fetch)(api,{signal,headers:metadataHeaders});
        if(!response.ok){
          await response.body?.cancel().catch(()=>{});
          const rateLimited=response.status===412||response.status===429;
          throw Object.assign(new Error(`Bilibili metadata HTTP ${response.status}`),{retryable:rateLimited||response.status>=500,rateLimited,httpStatus:response.status});
        }
        const json=await response.json();
        if(json&&(json.code===-799||json.code===-412))throw Object.assign(new Error(`Bilibili metadata rate limited: ${json.message||json.code}`),{retryable:true,rateLimited:true});
        return json;
      },signal,options);
      if (data.code !== 0 || !data.data) throw new Error(`Bilibili metadata: ${data.message || data.code}`);
      video = data.data;
    } catch (error) {
      apiError = error;
      signal.throwIfAborted();
      const canFallbackHtml = Boolean(options.fetchPageHtml) || (error.rateLimited && error.httpStatus !== 429 && !options.fetchJson);
      if (canFallbackHtml) {
        try {
          const pageUrl = `https://www.bilibili.com/video/${encodeURIComponent(bvid)}/`;
          let html = '';
          if (typeof options.fetchPageHtml === 'function') {
            html = await options.fetchPageHtml(pageUrl, { signal });
          } else {
            const pageRes = await (options.fetchResponse || fetch)(pageUrl, { signal, headers: metadataHeaders });
            if (pageRes.ok) html = await pageRes.text();
            else await pageRes.body?.cancel().catch(() => {});
          }
          const parsed = parseBiliHtmlMetadata(html, bvid);
          if (parsed?.title) {
            video = {
              title: parsed.title,
              owner: { name: parsed.author || '' },
              pages: parsed.pages.length ? parsed.pages : [{ page: 1, cid: 1, part: '' }],
              cid: parsed.pages[0]?.cid || 1
            };
          }
        } catch {}
      }
      if (!video && error.rateLimited && error.httpStatus !== 429 && !options.fetchJson && !options.fetchResponse && options.allowYtDlpFallback !== false) {
        try {
          const run = options.runProcess || metadataProcess;
          const template = '%(.{title,id,uploader,channel})j';
          const res = await run(options.ytDlpPath || 'yt-dlp', ['--print', template, '--skip-download', '--no-playlist', '--no-warnings', '--socket-timeout', '20', `https://www.bilibili.com/video/${bvid}/`], { signal, timeoutMs: 25000, captureStdout: true, maxStdoutBytes: 256 * 1024, logStdout: false });
          const meta = JSON.parse(res.stdout);
          if (meta?.title && String(meta.title).trim()) {
            video = { title: String(meta.title).trim(), owner: { name: meta.uploader || meta.channel || '' }, pages: [{ page: 1, cid: 1, part: '' }], cid: 1 };
          }
        } catch {}
      }
      if (!video) throw apiError;
    }
    const title = video.title;
    const safe = safeTitle(title);
    const pages = video.pages || (video.cid ? [{page:1,cid:video.cid,part:''}] : []);
    const requestedPart = Number(url.searchParams.get('p') || 1);
    const requestedCid = url.searchParams.get('cid');
    const page = requestedCid ? pages.find(p=>String(p.cid)===requestedCid) : pages.find(p=>Number(p.page)===requestedPart);
    if (!page?.cid) throw Object.assign(new Error('请求的分 P/page 或 cid 不存在。'),{code:'LUMI-INVALID-PART'});
    const part = Number(page.page || requestedPart);
    // Use a canonical source URL; share tracking is not needed for download identity.
    url=new URL(`https://www.bilibili.com/video/${bvid}`);
    url.searchParams.set('p',String(part));
    if(requestedCid)url.searchParams.set('cid',requestedCid);
    return {title,sourceInfo:{platform:'bilibili',rawTitle:title,safeTitle:safe,url:url.href,bvid,part,pageCount:pages.length,cid:page.cid,partTitle:page.part || '',author:video.owner?.name || '',internalStem:`${bvid}_p${part}`}};
  }
  const run = options.runProcess || metadataProcess;
  // Query only source identity, not megabytes of subtitle URLs and formats.
  const template = '%(.{title,id,extractor_key,extractor,uploader,channel})j';
  const args = ['--print',template,'--skip-download','--no-playlist','--no-warnings','--socket-timeout','30',url.href];
  const result = await run(options.ytDlpPath || 'yt-dlp',args,{signal:options.signal,timeoutMs:options.timeoutMs || 60000,captureStdout:true,maxStdoutBytes:256*1024,logStdout:false});
  let metadata;
  try { metadata = JSON.parse(result.stdout); } catch { throw new Error('yt-dlp 未返回有效来源元数据。'); }
  const title = metadata.title;
  return {title,sourceInfo:{platform:metadata.extractor_key || metadata.extractor || 'generic',rawTitle:title,safeTitle:safeTitle(title),url:url.href,id:metadata.id || '',author:metadata.uploader || metadata.channel || ''}};
}
module.exports = {resolveSource,safeTitle,parseBiliHtmlMetadata};
