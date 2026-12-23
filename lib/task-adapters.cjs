'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolveSource, safeTitle } = require('./source-metadata.cjs');
const { createBrowserPool } = require('./browser-pool.cjs');
const {verifyTranscriptProof,proofPath}=require('./transcript-provenance.cjs');
const {waitMinutes}=require('./transcription-wait-policy.cjs');
const {resolveGeminiModel}=require('./gemini-models.cjs');
const {parseProgressLine}=require('./task-progress-detail.cjs');
const {safeDiagnostic,pickStageError}=require('./error-summary.cjs');
const {withYouTubeCookies}=require('./youtube-auth.cjs');

function redact(value, secrets = []) {
  let text = String(value || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  for (const secret of secrets.filter(Boolean)) text = text.split(String(secret)).join('[REDACTED]');
  return text.replace(/(Bearer\s+)[^\s"']+/ig,'$1[REDACTED]').replace(/([?&](?:token|api_key|key|signature|access_token)=)[^&\s]+/ig,'$1[REDACTED]').replace(/(\/\/)[^/@\s]+:[^/@\s]+@/g,'$1[REDACTED]@');
}
function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {reject(Object.assign(new Error('任务已取消 (aborted)'),{name:'AbortError'}));return;}
    const child = spawn(command, args, {cwd:options.cwd,env:options.env || process.env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='',pending=Promise.resolve(),failure=null,settled=false,cancelling=false,forceTimer=null,hardTimer=null;
    const buffers={stdout:'',stderr:''};
    const suppressCallLog={stdout:false,stderr:false};
    let failureDiagnostic='',failureHeadline='';
    let capturedStdoutBytes=0;
    const stdoutLimit=options.maxStdoutBytes ?? 4*1024*1024;
    const secrets=options.secrets || [];
    function dispatch(line,kind) {
      line=redact(line,secrets);
      if(suppressCallLog[kind])return;
      if(/^\s*Call log:\s*$/.test(line)){suppressCallLog[kind]=true;return;}
      if(kind==='stderr'&&!failureHeadline&&/^(?:ERROR:|Error:|(?:locator|page|browser|browserContext)\.[\w]+:|Gemini.*(?:错误|未就绪|拒绝|停止|超时|失败|未能|未启用))/.test(line.trim()))failureHeadline=line.trim().slice(0,1000);
      if(/ITEM_FAILED|Error:|超时|Timed out/i.test(line))failureDiagnostic=String(line).slice(-1500);
      pending=pending.then(()=>options.onLine?.(line)).catch(error=>{failure ||= error;});
    }
    function consume(kind,chunk) {
      const text=chunk.toString('utf8');
      if(kind==='stdout') {
        if(options.captureStdout) {
          capturedStdoutBytes+=Buffer.byteLength(text,'utf8');
          if(capturedStdoutBytes>stdoutLimit) {
            cancel(Object.assign(new Error(`结构化 stdout 输出超限 (limit ${stdoutLimit} bytes)，拒绝返回截断数据。`),{code:'ESTDOUTLIMIT'}));
            return;
          }
          stdout+=text;
        } else stdout=(stdout+text).slice(-4*1024*1024);
        if(options.logStdout===false)return;
      } else stderr=(stderr+text).slice(-1024*1024);
      buffers[kind]+=text;
      let index;while((index=buffers[kind].indexOf('\n'))>=0){dispatch(buffers[kind].slice(0,index).replace(/\r$/,''),kind);buffers[kind]=buffers[kind].slice(index+1);}
      if(buffers[kind].length>65536){dispatch(buffers[kind],kind);buffers[kind]='';}
    }
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>consume('stdout',chunk));child.stderr.on('data',chunk=>consume('stderr',chunk));
    const ownKill = force => {
      if(child.exitCode!==null || child.signalCode!==null || !child.pid) return;
      if(process.platform==='win32') {
        // PID-scoped descendants only. Never kill processes by executable name.
        const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T',...(force?['/F']:[])],{windowsHide:true,shell:false,stdio:'ignore'});
        killer.on('error',()=>{try{child.kill(force?'SIGKILL':'SIGTERM');}catch{}});
      } else {try{child.kill(force?'SIGKILL':'SIGTERM');}catch{}}
    };
    const cancel = error => {
      if(cancelling || settled) return;cancelling=true;failure ||= error;ownKill(false);
      forceTimer=setTimeout(()=>ownKill(true), options.killGraceMs || 2000);
      hardTimer=setTimeout(()=>finish(null), (options.killGraceMs || 2000)+5000);
    };
    const aborted=()=>cancel(Object.assign(new Error('任务已取消 (aborted)'),{name:'AbortError'}));
    const deadline=setTimeout(()=>cancel(Object.assign(new Error(`阶段超时 (deadline): ${options.timeoutMs || 3600000}ms`),{code:'ETIMEDOUT'})),options.timeoutMs || 3600000);
    options.signal?.addEventListener('abort',aborted,{once:true});
    async function finish(code,error) {
      if(settled)return;settled=true;clearTimeout(deadline);clearTimeout(forceTimer);clearTimeout(hardTimer);options.signal?.removeEventListener('abort',aborted);
      for(const [kind,value] of Object.entries(buffers))if(value)dispatch(value,kind);
      await pending;
      if(failure || error || code!==0) reject(failure || new Error(redact(error?.message || `进程退出 ${code}: ${pickStageError({stdout,stderr,headline:failureHeadline,diagnostic:failureDiagnostic})}`,secrets)));
      // stdout is transport data (including exact author titles); only emitted
      // logs and errors are redacted. Stage callers never persist raw transport.
      else resolve({stdout,stderr:redact(stderr,secrets)});
    }
    child.on('error',error=>finish(null,error));child.on('close',code=>finish(code));
  });
}
function completeFile(file) {return fs.existsSync(file) && fs.statSync(file).isFile() && fs.statSync(file).size>0;}
function atomicCopy(source,destination) {
  if(!completeFile(source)) throw new Error(`产物不存在或未完成: ${source}`);
  if(path.resolve(source)===path.resolve(destination))return destination;
  fs.mkdirSync(path.dirname(destination),{recursive:true});
  const temporary=`${destination}.${process.pid}.${Date.now()}.part`;
  try {fs.copyFileSync(source,temporary);fs.renameSync(temporary,destination);}finally{fs.rmSync(temporary,{force:true});}
  return destination;
}
function hasUnfinishedHtmlPlaceholder(text) {
  if (/<!--\s*(?:TODO|TBD)\b/i.test(text)) return true;
  const visible = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/ig, ' ');
  return /(?:^|[\s>(\[【])(?:TODO|TBD)\s*(?:[:：]|[\]】])/.test(visible);
}
function completeHtml(file) {
  if(!completeFile(file))return false;
  const text=fs.readFileSync(file,'utf8').trim();
  return /^<!doctype\s+html[\s>]/i.test(text) && /<html[\s>]/i.test(text) && /<head[\s>]/i.test(text) && /<\/head\s*>/i.test(text) && /<body[\s>]/i.test(text) && /<\/body\s*>/i.test(text) && /<\/html\s*>$/i.test(text) && !hasUnfinishedHtmlPlaceholder(text);
}
function checkDiskSpace(targetDir, minFreeBytes = 200 * 1024 * 1024, statfsImpl = fs.statfsSync) {
  if (typeof statfsImpl !== 'function' || !targetDir) return null;
  let stats;
  try {
    stats = statfsImpl(targetDir);
  } catch {
    return null;
  }
  const blockSize = Number(stats?.bsize || 0);
  const availBlocks = Number(stats?.bavail ?? stats?.bfree ?? 0);
  if (!Number.isFinite(blockSize) || !Number.isFinite(availBlocks) || blockSize <= 0) return null;
  const freeBytes = blockSize * availBlocks;
  if (freeBytes < minFreeBytes) {
    const freeMb = Math.floor(freeBytes / (1024 * 1024));
    const needMb = Math.ceil(minFreeBytes / (1024 * 1024));
    throw Object.assign(new Error(`磁盘剩余空间不足（当前约 ${freeMb} MB，至少需要 ${needMb} MB），已中止当前阶段以避免半截产物。`), { code: 'ENOSPC' });
  }
  return freeBytes;
}
const {normalizeThinkingLevel}=require('./gemini-settings.cjs');
const {isVideoTask,videoOptions}=require('./video-policy.cjs');
const {downloadVideo,probeVideo,convertVideo}=require('./video-media.cjs');
const {normalizeTranscribeAudioProfile,ytDlpAudioArgsForProfile,compressAudioForSpeechIfNeeded}=require('./audio-transcribe-profile.cjs');
const {normalizeTranscribeEngine,transcribeWithWhisper}=require('./whisper-transcribe.cjs');
const {
  DEFAULT_SPLIT_THRESHOLD_SECONDS,
  DEFAULT_SEGMENT_SECONDS,
  FALLBACK_SPLIT_THRESHOLD_SECONDS,
  formatDurationZh,
  formatHms,
  probeAudioDurationSeconds,
  computeAudioSegmentPlan,
  isLongAudioTimeoutError,
  splitAudioIntoSegments,
  mergeSegmentTranscripts
}=require('./audio-segment-splitter.cjs');
function createAdapters(options = {}) {
  const rootDir=path.resolve(options.rootDir || path.join(__dirname,'..'));
  const run=options.runProcess || runProcess;
  const resolve=options.resolveSource || resolveSource;
  const pool=options.browserPool || createBrowserPool(options.browserOptions);
  const active = new Set();
  let closed=false;
  function prepare(task) {
    if(closed)throw new Error('Adapters closed.');
    const outputDir=path.resolve(task.outputDir);
    const workDir=path.resolve(task.workDir || path.join(outputDir,'.work'));
    const relative=path.relative(outputDir,workDir);
    if(!relative || relative.startsWith('..') || path.isAbsolute(relative))throw new Error('任务工作目录必须位于独立输出目录内。');
    fs.mkdirSync(workDir,{recursive:true});
    const stem=task.sourceInfo?.internalStem || `task_${String(task.id).replace(/[^A-Za-z0-9_-]/g,'_')}`;
    if(!/^[A-Za-z0-9_-]+$/.test(stem))throw new Error('不安全的内部文件名。');
    const titleBudget=Math.min(120,240-outputDir.length-15);
    if(titleBudget<1)throw new Error('Windows 输出目录路径过长，请选择更短的输出目录。');
    return {outputDir,workDir,stem,title:safeTitle(task.title,titleBudget)};
  }
  function envFor(task,workDir) {
    const c=task.config || {};
    return {...process.env,QW_TARGET_DIR:workDir,QW_V2_FAST_MODE:'0',QW_V2_TASK_MODE:'1',QW_TRANSCRIPTION_WAIT_MINUTES:String(waitMinutes(c.transcriptionWaitMinutes ?? process.env.QW_TRANSCRIPTION_WAIT_MINUTES)),QW_ISOLATED_SESSION:'0',QW_LOW_RESOURCE_MODE:'1',QW_HEADLESS:c.headless?'1':'0',QW_DEEPSEEK_HEADLESS:c.deepSeekHeadless?'1':'0',QW_DEEPSEEK_THINKING_MODE:c.deepSeekThinkingMode || 'deep',QW_AI_PROVIDER:c.aiProvider || 'deepseek',QW_AI_API_BASE_URL:c.aiApiBaseUrl || '',QW_AI_API_KEY:c.aiApiKey || '',QW_AI_API_MODEL:c.aiApiModel || '',QW_GEMINI_THINKING_LEVEL:normalizeThinkingLevel(c.geminiThinkingLevel).toLowerCase(),QW_GEMINI_MODEL:resolveGeminiModel(c.geminiModel),QW_AI_SUMMARY_PROMPT:c.aiSummaryPrompt || '',QW_UPLOAD_WAIT_SECONDS:String(c.uploadWaitSeconds ?? 5),QW_EXPORT_WAIT_SECONDS:String(c.exportWaitSeconds ?? 5)};
  }
  async function execute(task,ctx,command,args,extra={}) {
    const controller=new AbortController();active.add(controller);
    const signal=ctx.signal ? AbortSignal.any([ctx.signal,controller.signal]) : controller.signal;
    const secrets=[task.config?.aiApiKey,process.env.QW_AI_API_KEY];
    const invoke=argv=>run(command,argv,{cwd:rootDir,signal,secrets,timeoutMs:extra.timeoutMs || options.stageTimeoutMs || 60*60*1000,...extra,onLine:async line=>{ctx.log?.(redact(line,secrets),'info');const detail=parseProgressLine(task.stageKey||extra.stageKey||'',line);if(detail)ctx.update?.(detail);await extra.onLine?.(line);}});
    try{return await (command===(options.ytDlpPath||'yt-dlp')?withYouTubeCookies(args,options.youtubeConfigDir,invoke):invoke(args));}finally{active.delete(controller);}
  }
  async function withBrowser(task,ctx,role,env,action) {
    // Optional opt-out is useful for offline tests and existing externally managed
    // browser setups. Default pool owns separate Qianwen/DeepSeek profiles.
    if(options.browserReuse===false)return action(env);
    const c=task.config || {};
    if(role==='transcribe'){
      ctx.log?.('正在清理此前的千问浏览器进程和运行时锁，然后干净启动（登录状态保留）。','info');
      ctx.update?.({stage:'正在重置千问浏览器',progressDetail:'清理旧进程后重新启动'});
    }
    let lease;
    try{
      lease=await pool.acquire(role,{signal:ctx.signal,headless:['ai','gemini'].includes(role)?Boolean(c.deepSeekHeadless):Boolean(c.headless),...(role==='gemini'?{browser:c.geminiBrowser||'chrome'}:{}),log:role==='transcribe'?(message=>ctx.log?.(message,'info')):undefined});
    }catch(error){
      if(role==='transcribe')ctx.log?.(String(error.message||error),'error');
      throw error;
    }
    const vars=role==='gemini'?{QW_GEMINI_DEBUG_PORT:String(lease.port),QW_GEMINI_BROWSER:c.geminiBrowser||'chrome'}:role==='transcribe'?{QW_CHROME_DEBUG_PORT:String(lease.port),QW_CHROME_PROFILE:lease.profile,QW_CHROME_BASE_PROFILE:lease.profile}:{QW_DEEPSEEK_DEBUG_PORT:String(lease.port),QW_DEEPSEEK_PROFILE:lease.profile,QW_DEEPSEEK_BASE_PROFILE:lease.profile,QW_DEEPSEEK_CDP_REUSE:'1'};
    try{return await action({...env,...vars});}finally{await lease.release();}
  }
  async function metadata(task,ctx) {
    ctx.signal?.throwIfAborted();
    let result;
    try {
      result=task.rerunOf?{title:task.rerunTitle,sourceInfo:{platform:'local',rawTitle:task.rerunTitle,rerunOf:task.rerunOf,internalStem:'task_'+task.id}}:await resolve(task.input,{kind:task.kind,signal:ctx.signal,ytDlpPath:options.ytDlpPath,runProcess:(command,args,extra)=>execute(task,ctx,command,args,extra)});
      if(typeof result?.title!=='string'||!result.title.trim())throw Error('未获取到作者原标题。');
    } catch(error) {
      ctx.signal?.throwIfAborted();
      if(task.kind!=='url'||task.rerunOf||error.code==='LUMI-INVALID-PART'||/YouTube 登录文件/.test(error.message))throw error;
      const input=String(task.input);
      const url=URL.canParse(input)?new URL(input):/^BV[A-Za-z0-9]{10}$/.test(input)?new URL('https://www.bilibili.com/video/'+input):null;
      if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||/(^|\.)fs\.blog$/i.test(url.hostname))throw error;
      const bili=/(^|\.)bilibili\.com$|^(www\.)?b23\.tv$/i.test(url.hostname);
      const part=url.searchParams.get('p');
      if(bili&&(url.searchParams.has('cid')||url.searchParams.getAll('p').length>1||(part!==null&&!/^[1-9]\d*$/.test(part))))throw error;
      const bvid=bili?url.pathname.match(/^\/video\/(BV[A-Za-z0-9]{10})(?:\/|$)/)?.[1]:null;
      const hints=task.config?.monitorTitleHints&&typeof task.config.monitorTitleHints==='object'?task.config.monitorTitleHints:null;
      const authorHints=task.config?.monitorAuthorHints&&typeof task.config.monitorAuthorHints==='object'?task.config.monitorAuthorHints:null;
      const hintedRaw=hints?(hints[url.href]||hints[input]||(bvid&&hints[bvid])||''):'';
      const hintedAuthorRaw=authorHints?(authorHints[url.href]||authorHints[input]||(bvid&&authorHints[bvid])||''):'';
      const hintedAuthor=typeof hintedAuthorRaw==='string'&&hintedAuthorRaw.trim()?hintedAuthorRaw.trim():String(task.author||'').trim();
      const hinted=typeof hintedRaw==='string'&&hintedRaw.trim()&&!/^BV[A-Za-z0-9]{10}$/.test(hintedRaw.trim())?hintedRaw.trim():'';
      const title=hinted||(bvid?(bvid+(part?'_p'+part:'')):'链接_'+task.id);
      // Without verified Bilibili metadata, do not use the first-part-only helper.
      result={title,sourceInfo:{platform:'generic',rawTitle:hinted||null,safeTitle:safeTitle(title),url:url.href,author:hintedAuthor,titlePending:!hinted}};
      ctx.log?.(hinted?'联网获取标题受限，已复用博主监控缓存的真实标题。':'未获取到作者原标题；按原链接尝试下载，暂用编号命名。','info');
    }
    if(!result.sourceInfo)result.sourceInfo={};
    if(!result.sourceInfo.author&&task.author)result.sourceInfo.author=task.author;
    ctx.finalizeOutputDir?.(result.title);
    const outputDir=path.resolve(task.outputDir);fs.mkdirSync(outputDir,{recursive:true});
    const temporary=path.join(outputDir,'source.json.part');fs.writeFileSync(temporary,JSON.stringify({...result.sourceInfo,title:result.title},null,2),'utf8');fs.renameSync(temporary,path.join(outputDir,'source.json'));
    if(task.rerunOf){
      const {hashFile}=require('./transcript-provenance.cjs');
      if(hashFile(isVideoTask(task)?task.artifacts.mediaPath:task.artifacts.originalPath)!==task.rerunOriginalHash)throw Error('AI 重做原文快照校验失败，未提交 AI。');
      const video=isVideoTask(task),source=video?task.artifacts.mediaPath:task.artifacts.originalPath;
      const p=prepare(task),copy=atomicCopy(source,path.join(outputDir,p.title+(video?path.extname(source):'_原文.md')));
      if(video)task.artifacts.mediaPath=copy;else task.artifacts.originalPath=copy;await ctx.publishOutput?.(copy);
    }
    ctx.update?.(result);return result;
  }
  async function download(task,ctx) {
    const p=prepare(task);checkDiskSpace(p.outputDir,options.minFreeBytes,options.statfsSync);const downloadDir=path.join(p.workDir,'download');fs.mkdirSync(downloadDir,{recursive:true});
    if(task.kind!=='url') {
      const mediaPath=atomicCopy(task.input,path.join(p.outputDir,`${p.title}${path.extname(task.input)}`));await ctx.publishOutput?.(mediaPath);return {mediaPath};
    }
    if(task.mode==='video'){
      if(task.sourceInfo?.platform==='fsblog')throw Error('fs.blog 播客没有视频流，请选择音频 MP3。');
      const file=await downloadVideo(task.sourceInfo?.url||task.input,downloadDir,p.stem,task.config,(command,args,extra)=>execute(task,ctx,command,args,extra),{...options,onProgress:(percent,encode)=>ctx.update?.({stageProgress:percent,progressDetail:`视频${encode?'转码':'封装'} ${percent.toFixed(1)}% · 正在核验完整文件`})});
      ctx.signal?.throwIfAborted();const mediaPath=atomicCopy(file,path.join(p.outputDir,p.title+'.'+videoOptions(task.config).format));await ctx.publishOutput?.(mediaPath);return{mediaPath};
    }
    const ext=task.mode==='video'?'.mp4':'.mp3';const temporaryMedia=path.join(downloadDir,p.stem+ext);
    const url=task.sourceInfo?.url || task.input;
    try { if(task.sourceInfo?.platform==='fsblog'){
      if(task.mode==='video')throw Error('fs.blog 播客提供音频，请选择“音频 MP3”；不会把音频伪装成 MP4。');
      const podcastSource=path.join(downloadDir,'podcast-source.json');
      fs.writeFileSync(podcastSource+'.part',JSON.stringify(task.sourceInfo),'utf8');fs.renameSync(podcastSource+'.part',podcastSource);
      await execute(task,ctx,options.nodePath||process.execPath,[path.join(rootDir,'podcast-download.cjs'),podcastSource,temporaryMedia],{stageKey:'download',timeoutMs:options.downloadTimeoutMs||45*60*1000});
    } else if(task.sourceInfo?.platform==='xiaoyuzhou' && task.mode!=='video') {
      const targetMediaUrl = task.sourceInfo.mediaUrl || url;
      const audioArgs = ytDlpAudioArgsForProfile(task.config?.transcribeAudioProfile);
      const args=['--no-playlist','--socket-timeout','30','--retries','3','--fragment-retries','10','--extractor-retries','3','--retry-sleep','exp=1:20','--continue','--newline','--no-overwrites','--referer','https://www.xiaoyuzhoufm.com/',...audioArgs,'-o',path.join(downloadDir,p.stem+'.%(ext)s'),'--',targetMediaUrl];
      try {
        await execute(task,ctx,options.ytDlpPath || 'yt-dlp',args,{stageKey:'download',timeoutMs:options.downloadTimeoutMs || 60*60*1000});
      } catch (xyzErr) {
        ctx.signal?.throwIfAborted();
        if (targetMediaUrl === url) throw xyzErr;
        const fallbackArgs=['--no-playlist','--socket-timeout','30','--retries','3','--fragment-retries','10','--extractor-retries','3','--retry-sleep','exp=1:20','--continue','--newline','--no-overwrites','--referer','https://www.xiaoyuzhoufm.com/',...audioArgs,'-o',path.join(downloadDir,p.stem+'.%(ext)s'),'--',url];
        await execute(task,ctx,options.ytDlpPath || 'yt-dlp',fallbackArgs,{stageKey:'download',timeoutMs:options.downloadTimeoutMs || 60*60*1000});
      }
    } else if(task.mode==='video' || Number(task.sourceInfo?.part || 1)>1 || task.sourceInfo?.platform!=='bilibili') {
      const args=['--no-playlist','--socket-timeout','30','--retries','3','--fragment-retries','10','--extractor-retries','3','--retry-sleep','exp=1:20','--continue','--newline','--no-overwrites'];
      if(/^(?:https?:\/\/)?(?:[^/]+\.)?bilibili\.com\//i.test(url))args.push('--http-chunk-size','10M');
      if(task.mode==='video')args.push('-f','bv*+ba/b','--merge-output-format','mp4');else args.push(...ytDlpAudioArgsForProfile(task.config?.transcribeAudioProfile));
      args.push('-o',path.join(downloadDir,p.stem+'.%(ext)s'),'--',url);
      await execute(task,ctx,options.ytDlpPath || 'yt-dlp',args,{stageKey:'download',timeoutMs:options.downloadTimeoutMs || 60*60*1000});
    } else {
      await execute(task,ctx,options.powershellPath || 'powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(rootDir,'bilibili-download-mp3.ps1'),'-TargetDir',downloadDir,'-HelperPath',path.join(rootDir,'download.cjs'),'-InputText',`${p.stem} ${url}`,'-Mode',task.mode || 'audio'],{stageKey:'download',timeoutMs:options.downloadTimeoutMs || 60*60*1000});
    }} catch(error) {
      ctx.signal?.throwIfAborted();
      if(!/^https?:\/\/(?:[^/]+\.)?bilibili\.com\/video\/BV[A-Za-z0-9]{10}(?:[/?#]|$)/i.test(url))throw error;
      ctx.log?.('B 站常规下载失败，尝试使用已登录浏览器分段下载。','info');
      await require('./bilibili-browser-download.cjs').downloadBiliAudio(url,downloadDir,temporaryMedia,(command,args,extra)=>execute(task,ctx,command,args,{stageKey:'download',...extra}),options);
    }
    if(!completeFile(temporaryMedia))throw new Error('下载没有生成任务所属的完整媒体文件。');
    const finalTempMedia = task.mode === 'video' ? temporaryMedia : await compressAudioForSpeechIfNeeded(temporaryMedia, {
      profile: task.config?.transcribeAudioProfile,
      runProcess: (command, args, extra) => execute(task, ctx, command, args, extra),
      ffmpegPath: options.ffmpegPath || 'ffmpeg',
      log: msg => ctx.log?.(msg, 'info'),
    });
    const mediaPath=atomicCopy(finalTempMedia,path.join(p.outputDir,p.title+ext));await ctx.publishOutput?.(mediaPath);return {mediaPath};
  }
  async function transcribe(task,ctx) {
    const p=prepare(task);checkDiskSpace(p.outputDir,options.minFreeBytes,options.statfsSync);const media=task.artifacts?.mediaPath || (task.kind==='file'?task.input:null);
    if(!media || !completeFile(media))throw new Error('转写缺少已完成的媒体文件。');
    const engine = normalizeTranscribeEngine(task.config?.transcribeEngine);
    const runLocalWhisper = async () => {
      const workMd = path.join(p.workDir, `${p.stem}_原文.md`);
      ctx.update?.({ stage: '本地 Whisper 语音转写中', progressDetail: `模型 ${task.config?.whisperModel || 'small'}` });
      await (options.transcribeWithWhisper || transcribeWithWhisper)({
        mediaPath: media,
        outputMdPath: workMd,
        stem: p.stem,
        model: task.config?.whisperModel || 'small',
        device: task.config?.whisperDevice || 'auto',
        language: task.config?.whisperLanguage || 'auto',
        pythonPath: task.config?.whisperPythonPath || '',
        runProcess: (command, args, extra) => execute(task, ctx, command, args, extra),
        log: msg => ctx.log?.(msg, 'info'),
        onProgress: pct => ctx.update?.({ stageProgress: pct, progressDetail: `本地 Whisper 转写 ${pct}%` }),
      });
      if (!verifyTranscriptProof(workMd, { stem: p.stem, mediaPath: media })) {
        throw new Error('本地 Whisper 原文来源校验未通过。');
      }
      const final = atomicCopy(workMd, path.join(p.outputDir, `${p.title}_原文.md`));
      atomicCopy(proofPath(workMd), proofPath(final));
      await ctx.publishOutput?.(final);
      return { originalPath: final, guidePath: null };
    };
    if (engine === 'whisper') {
      return runLocalWhisper();
    }
    const runSingleQianwen = async ({ targetMedia, targetStem, targetWorkDir, stagePrefix = '', publishToOutput = true }) => {
      fs.mkdirSync(targetWorkDir, { recursive: true });
      atomicCopy(targetMedia, path.join(targetWorkDir, targetStem + path.extname(targetMedia)));
      const env = { ...envFor(task, targetWorkDir), QW_DEEPSEEK_ENABLED: '0' };
      const published = new Map();
      const incomplete = new Set();
      async function publishSection(section) {
        if (incomplete.has(section)) return;
        if (published.has(section)) return;
        const source = path.join(targetWorkDir, `${targetStem}_${section}.md`);
        if (!completeFile(source)) return;
        if (!verifyTranscriptProof(source, { stem: targetStem, mediaPath: targetMedia })) return;
        const key = section === '原文' ? 'originalPath' : 'guidePath';
        if (key === 'guidePath' && published.has('导读')) return;
        if (publishToOutput) {
          const final = atomicCopy(source, path.join(p.outputDir, `${p.title}_${section === '导图' ? '导读' : section}.md`));
          atomicCopy(proofPath(source), proofPath(final));
          published.set(section, final);
          await ctx.publishOutput?.(final);
        } else {
          published.set(section, source);
        }
      }
      await withBrowser(task, ctx, 'transcribe', env, async processEnv => execute(task, ctx, options.nodePath || process.execPath, [path.join(rootDir, 'qianwen-audioread-auto.js'), '--yes'], {
        stageKey: 'transcribe',
        env: processEnv,
        timeoutMs: options.transcribeTimeoutMs || (waitMinutes(task.config?.transcriptionWaitMinutes ?? process.env.QW_TRANSCRIPTION_WAIT_MINUTES) + 20) * 60 * 1000,
        onLine: async line => {
          const waiting = String(line).match(/TRANSCRIPTION_WAIT elapsedSeconds=(\d+) budgetMinutes=(\d+) state=(.*?) task=/);
          if (waiting) ctx.update?.({ stage: `${stagePrefix}等待千问转写：${waiting[3]}（已等待 ${Math.floor(Number(waiting[1]) / 60)} 分钟 / 最长 ${waiting[2]} 分钟）` });
          if (/\[PARTIAL\]/.test(line)) {
            for (const section of ['原文', '导读', '导图']) if (line.includes(`${targetStem}_${section}.`)) {
              incomplete.add(section);
              const source = path.join(targetWorkDir, `${targetStem}_${section}.md`);
              if (completeFile(source)) fs.renameSync(source, `${source}.${Date.now()}.incomplete`);
            }
            return;
          }
          if (/\bDONE |DOM_PRIMARY_OK|DOM_SOURCE_VERIFIED|DOM_FALLBACK_OK|DOM_FALLBACK_SAVED|DOM_EXPORT_OK|DOCX_CONVERTED_TO_MD/.test(line)) {
            for (const section of ['原文', '导读', '导图']) if (line.includes(`${targetStem}_${section}.`)) await publishSection(section);
          }
        }
      }));
      if (incomplete.has('原文')) {
        throw new Error('DOM 转写原文不完整 (partial)，未发布，请重试转写。');
      }
      for (const section of ['原文', '导读', '导图']) await publishSection(section);
      const originalPath = published.get('原文');
      if (!originalPath) {
        throw new Error('没有生成此任务来源已核验的完整原文 Markdown；拒绝发送未确认来源的旧内容。');
      }
      return { originalPath, guidePath: published.get('导读') || published.get('导图') || null };
    };

    const runSegmentedQianwen = async (plan, durationSeconds) => {
      const segRootDir = path.join(p.workDir, 'segments');
      ctx.log?.(`检测到超长音频（约 ${formatDurationZh(durationSeconds)}），自动按 ${plan.length} 段拆分转写并合并为完整逐字稿。`, 'info');
      ctx.update?.({ stage: `超长音频拆分中（共 ${plan.length} 段）`, progressDetail: `总时长约 ${formatDurationZh(durationSeconds)}` });
      const splitter = options.splitAudioIntoSegments || splitAudioIntoSegments;
      const segFiles = await splitter(media, segRootDir, plan, {
        runProcess: (command, args, extra) => execute(task, ctx, command, args, extra),
        ffmpegPath: options.ffmpegPath || 'ffmpeg',
        stem: p.stem,
        log: msg => ctx.log?.(msg, 'info')
      });
      const completedSegments = [];
      for (const seg of segFiles) {
        ctx.signal?.throwIfAborted();
        const tag = String(seg.index).padStart(2, '0');
        const segWorkDir = path.join(segRootDir, `seg${tag}`);
        const cachedMd = path.join(segWorkDir, `${seg.segStem}_原文.md`);
        if (completeFile(cachedMd) && verifyTranscriptProof(cachedMd, { stem: seg.segStem, mediaPath: seg.filePath })) {
          ctx.log?.(`复用已完成第 ${seg.index}/${segFiles.length} 段逐字稿（${formatHms(seg.startSec)} – ${formatHms(seg.endSec)}）`, 'info');
          completedSegments.push({ ...seg, transcriptPath: cachedMd });
          continue;
        }
        ctx.update?.({
          stage: `分段转写中（第 ${seg.index}/${segFiles.length} 段）`,
          progressDetail: `时间段 ${formatHms(seg.startSec)} – ${formatHms(seg.endSec)}`
        });
        const segRes = await runSingleQianwen({
          targetMedia: seg.filePath,
          targetStem: seg.segStem,
          targetWorkDir: segWorkDir,
          stagePrefix: `[第 ${seg.index}/${segFiles.length} 段] `,
          publishToOutput: false
        });
        completedSegments.push({ ...seg, transcriptPath: segRes.originalPath });
      }
      const mergedWorkMd = path.join(p.workDir, `${p.stem}_原文.md`);
      mergeSegmentTranscripts({
        segments: completedSegments,
        outputMdPath: mergedWorkMd,
        title: p.title,
        stem: p.stem,
        mediaPath: media,
        totalDurationSeconds: durationSeconds
      });
      if (!verifyTranscriptProof(mergedWorkMd, { stem: p.stem, mediaPath: media })) {
        throw new Error('分段合并后的原文来源校验未通过。');
      }
      const final = atomicCopy(mergedWorkMd, path.join(p.outputDir, `${p.title}_原文.md`));
      atomicCopy(proofPath(mergedWorkMd), proofPath(final));
      await ctx.publishOutput?.(final);
      for (const seg of segFiles) {
        try { fs.rmSync(seg.filePath, { force: true }); } catch {}
      }
      ctx.log?.(`超长音频 ${segFiles.length} 段转写已全部完成并合并为完整逐字稿。`, 'info');
      return { originalPath: final, guidePath: null };
    };

    const prober = options.probeAudioDuration || probeAudioDurationSeconds;
    const durationSeconds = task.mode === 'video' ? null : await prober(media, {
      runProcess: (command, args, extra) => execute(task, ctx, command, args, extra),
      ffprobePath: options.ffprobePath || 'ffprobe',
      ffmpegPath: options.ffmpegPath || 'ffmpeg'
    });
    const splitThreshold = Number(task.config?.audioSplitThresholdSeconds) || DEFAULT_SPLIT_THRESHOLD_SECONDS;
    const splitSegmentSec = Number(task.config?.audioSplitSegmentSeconds) || DEFAULT_SEGMENT_SECONDS;
    const initialPlan = computeAudioSegmentPlan(durationSeconds, {
      thresholdSeconds: splitThreshold,
      segmentSeconds: splitSegmentSec
    });
    if (initialPlan) {
      try {
        return await runSegmentedQianwen(initialPlan, durationSeconds);
      } catch (segErr) {
        if (engine === 'auto' && !ctx.signal?.aborted) {
          ctx.log?.(`千问分段转写失败（${String(segErr?.message || segErr).slice(0, 140)}），自动切换本地 faster-whisper 兜底转写...`, 'info');
          return runLocalWhisper();
        }
        throw segErr;
      }
    }

    try {
      return await runSingleQianwen({ targetMedia: media, targetStem: p.stem, targetWorkDir: p.workDir, publishToOutput: true });
    } catch (qwErr) {
      if (!ctx.signal?.aborted && isLongAudioTimeoutError(qwErr) && Number.isFinite(durationSeconds) && durationSeconds >= FALLBACK_SPLIT_THRESHOLD_SECONDS) {
        const fallbackPlan = computeAudioSegmentPlan(durationSeconds, { segmentSeconds: splitSegmentSec, forceSplit: true });
        if (fallbackPlan) {
          ctx.log?.(`千问单文件转写超时（时长约 ${formatDurationZh(durationSeconds)}），自动降级为 ${fallbackPlan.length} 段拆分重试...`, 'info');
          try {
            return await runSegmentedQianwen(fallbackPlan, durationSeconds);
          } catch (fallbackErr) {
            if (engine === 'auto' && !ctx.signal?.aborted) {
              ctx.log?.(`千问分段兜底失败（${String(fallbackErr?.message || fallbackErr).slice(0, 140)}），自动切换本地 faster-whisper 兜底转写...`, 'info');
              return runLocalWhisper();
            }
            throw fallbackErr;
          }
        }
      }
      if (engine === 'auto' && !ctx.signal?.aborted) {
        ctx.log?.(`千问转写失败（${String(qwErr?.message || qwErr).slice(0, 140)}），自动切换本地 faster-whisper 兜底转写...`, 'info');
        return runLocalWhisper();
      }
      throw qwErr;
    }
  }
  async function ai(task,ctx) {
    const p=prepare(task);
    if(isVideoTask(task)){
      let media=task.artifacts?.mediaPath||(task.kind==='file'?task.input:null);
      if(!media||!completeFile(media))throw Error('视频 AI 缺少完整视频文件；已有文件保留。');
      const aiDir=path.join(p.workDir,'ai');fs.mkdirSync(aiDir,{recursive:true});
      const runVideo=(cmd,args,extra)=>execute(task,ctx,cmd,args,extra);
      if(!/\.(mp4|webm)$/i.test(media)){
        ctx.update?.({progressDetail:'准备 Gemini 兼容 MP4 完整副本，原保存格式不变'});
        const compatible=path.join(aiDir,p.stem+'_input.mp4');
        await convertVideo(media,compatible,{videoFormat:'mp4'},runVideo,{...options,onProgress:n=>ctx.update?.({progressDetail:'Gemini 兼容视频准备 '+n.toFixed(1)+'%'})});media=compatible;
      }else await probeVideo(media,runVideo,options);

      const env={...envFor(task,p.workDir),QW_AI_PROVIDER:'gemini',QW_AI_OUTPUT_DIR:aiDir,QW_VIDEO_ANALYSIS_PROMPT:task.config?.videoAnalysisPrompt||'',QW_VIDEO_ANALYSIS:'1'};
      await withBrowser(task,ctx,'gemini',env,e=>execute(task,ctx,options.nodePath||process.execPath,[path.join(rootDir,'gemini-article.cjs'),media],{stageKey:'ai',env:e,timeoutMs:options.aiTimeoutMs||65*60*1000}));
      const file=path.join(aiDir,path.basename(media,path.extname(media))+'_视频分析.html');
      if(!completeHtml(file))throw Error('视频 AI 未生成完整 HTML，未发布残缺报告；视频保留。');
      ctx.signal?.throwIfAborted();const htmlPath=atomicCopy(file,path.join(p.outputDir,p.title+'_视频分析.html'));await ctx.publishOutput?.(htmlPath);return{htmlPath};
    }
    let originalPath=task.artifacts?.originalPath;
    if(!originalPath && task.kind==='markdown') {originalPath=atomicCopy(task.input,path.join(p.outputDir,`${p.title}_原文.md`));await ctx.publishOutput?.(originalPath);}
    if(!originalPath || !completeFile(originalPath))throw new Error('AI 缺少已完成的原文 Markdown。');
    if(task.kind!=='markdown'&&!verifyTranscriptProof(originalPath,{stem:p.stem,mediaPath:task.artifacts?.mediaPath||task.input}))throw new Error('AI 原文来源 proof 未通过核验，请先重试转写；拒绝用旧原文生成新任务文章。');
    const aiDir=path.join(p.workDir,'ai');fs.mkdirSync(aiDir,{recursive:true});
    const env={...envFor(task,p.workDir),QW_AI_OUTPUT_DIR:aiDir,QW_DEEPSEEK_ENABLED:'1'};
    const runAi=processEnv=>execute(task,ctx,options.nodePath || process.execPath,[path.join(rootDir,'qianwen-audioread-auto.js'),'--yes','--deepseek-md',originalPath],{stageKey:'ai',env:processEnv,timeoutMs:options.aiTimeoutMs || 50*60*1000});
    if(env.QW_AI_PROVIDER==='gemini')await withBrowser(task,ctx,'gemini',env,processEnv=>execute(task,ctx,options.nodePath||process.execPath,[path.join(rootDir,'gemini-article.cjs'),originalPath],{stageKey:'ai',env:processEnv,timeoutMs:options.aiTimeoutMs||65*60*1000}));
    else if(env.QW_AI_PROVIDER==='api')await runAi(env);else await withBrowser(task,ctx,'ai',env,runAi);
    const sourceStem=path.basename(originalPath,path.extname(originalPath)).replace(/_(原文|导读|导图|导览)$/,'');
    const source=path.join(aiDir,`${sourceStem}_深度文章.html`);
    if(!completeHtml(source))throw new Error('AI 没有生成完整闭合的 HTML 文档；原文保留。');
    const htmlPath=atomicCopy(source,path.join(p.outputDir,`${p.title}_深度文章.html`));await ctx.publishOutput?.(htmlPath);
    return {htmlPath,...(task.kind==='markdown'?{originalPath}:{})};
  }
  async function close(){closed=true;for(const controller of active)controller.abort();await pool.close();}
  async function releaseBrowsers(){await pool.releaseIdle();}
  return {metadata,download,transcribe,ai,releaseBrowsers,close};
}
module.exports={createAdapters,runProcess,checkDiskSpace};

