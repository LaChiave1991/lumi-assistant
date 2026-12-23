const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const {allocateTaskFolder}=require('./task-folder-policy.cjs');
const {readQueueState,writeQueueState}=require('./queue-state-store.cjs');
const {INLINE_LOG_TAIL_LIMIT,appendTaskLog,prepareTasksForPersistence,readTaskLogs}=require('./task-log-store.cjs');

const {classifyError,canAutoRetry}=require('./reliability-policy.cjs');
const {canRerunAi,verifiedOriginal}=require('./task-operations-policy.cjs');
const {isVideoTask,isVideoFile,videoOptions}=require('./video-policy.cjs');
const {normalizeThinkingLevel}=require('./gemini-settings.cjs');
const {resolveGeminiModel}=require('./gemini-models.cjs');
const LABELS = {metadata:'获取作者原标题',download:'下载',transcribe:'转写与导出',ai:'AI 全文生成'};
const TERMINAL = new Set(['success','failed','stopped']);
function stages(task) {
  if (task.type === 'summarize-markdown') return ['metadata','ai'];
  const list=['metadata'];
  if (task.kind === 'url') list.push('download');
  if (task.type !== 'download'&&!isVideoTask(task)) list.push('transcribe');
  if (task.type.endsWith('-ai')) list.push('ai');
  return list;
}
function identity(input, kind, type, mode) {
  let value=String(input).trim();
  if (kind==='url') {
    const bv=value.match(/BV[0-9a-zA-Z]{10}/)?.[0];
    try { const url=new URL(value);
      if (bv) value=url.searchParams.get('cid')?`${bv}:cid${url.searchParams.get('cid')}`:`${bv}:p${url.searchParams.get('p') || 1}`;
      else { for (const key of [...url.searchParams.keys()]) if (/^(utm_|spm|from|share_)/i.test(key)) url.searchParams.delete(key); value=url.href; }
    } catch { if(bv)value=`${bv}:p1`; }
  } else value=path.resolve(value).toLowerCase();
  return `${kind}|${type}|${mode}|${value}`;
}
function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!value || typeof value!=='object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key])=>!/(?:api.?key|token|password|secret|authorization)/i.test(key)).map(([k,v])=>[k,withoutSecrets(v)]));
}
function hydrateSecrets(saved,current) {
  const merged={...saved};
  const endpoint=c=>String(c.aiApiBaseUrl||'').trim().replace(/\/+$/,'');
  if((saved.aiProvider||'deepseek')===(current.aiProvider||'deepseek')&&endpoint(saved)===endpoint(current)&&current.aiApiKey!==undefined) merged.aiApiKey=current.aiApiKey;
  return merged;
}
function resolveHintedAuthor(item, config = {}) {
  if (typeof item?.author === 'string' && item.author.trim()) return item.author.trim();
  const hints = config?.monitorAuthorHints && typeof config.monitorAuthorHints === 'object' ? config.monitorAuthorHints : null;
  if (!hints) return '';
  const raw = String(item?.input || '').trim();
  const bv = raw.match(/\b(BV[0-9A-Za-z]{10})\b/)?.[1];
  const eid = raw.match(/\/episode\/([A-Za-z0-9]{16,32})/i)?.[1];
  const found = hints[raw] || (bv && hints[bv]) || (eid && hints[eid]) || '';
  return typeof found === 'string' ? found.trim() : '';
}
function fileReady(file) {
  try { if (!file || /\.(part|tmp)$/i.test(file) || !fs.statSync(file).isFile() || fs.statSync(file).size===0) return false;
    if (/\.html?$/i.test(file)) { const text=fs.readFileSync(file,'utf8'); return /<html\b/i.test(text)&&/<\/body\s*>/i.test(text)&&/<\/html\s*>\s*$/i.test(text); }
    return true;
  } catch { return false; }
}
class TaskQueue extends EventEmitter {
  constructor({stateDir,rootDir,adapters,configProvider=()=>({}),autoRetryDelaysMs=[5000,15000,30000],maxAutoRetries=3}) {
    super();this.rootDir=path.resolve(rootDir);this.stateDir=path.resolve(stateDir);this.adapters=adapters;this.configProvider=configProvider;
    this.autoRetryDelaysMs=Array.isArray(autoRetryDelaysMs)&&autoRetryDelaysMs.length?autoRetryDelaysMs:[5000,15000,30000];
    this.maxAutoRetries=Number.isInteger(maxAutoRetries)&&maxAutoRetries>=0?maxAutoRetries:3;
    this.tasks=[];this.receipts=new Map();this.active=new Map();this.retryTimers=new Map();this.counts={metadata:0,download:0,transcribe:0,ai:0};this.closed=false;this.idle=[];
    fs.mkdirSync(this.stateDir,{recursive:true});this.stateFile=path.join(this.stateDir,'queue.json');this.logsDir=path.join(this.stateDir,'logs');
    let restoreChanged=false;
    if(fs.existsSync(this.stateFile)||fs.existsSync(this.stateFile+'.bak')) {
      const recovered=readQueueState(this.stateFile),state=recovered.state;this.recoveryNotice=recovered.notice;restoreChanged=Boolean(recovered.notice);
      if(!Array.isArray(state.tasks))throw Error('Invalid queue state; existing file was preserved.');
      this.tasks=state.tasks;this.receipts=new Map((state.receipts||[]).map(r=>[r.requestId,r]));
      for(const task of this.tasks) {
        if(task.deletedAt)continue; // Tombstones cannot regain checkpoints or restart work.
        task.config=hydrateSecrets(task.config||{},configProvider());task.outputs=(task.outputs||[]).filter(fileReady);task.completedStages ||= [];
        const checkpoints={download:task.artifacts?.mediaPath,transcribe:task.artifacts?.originalPath,ai:task.artifacts?.htmlPath};
        for(const stage of ['download','transcribe','ai']) if(task.completedStages.includes(stage)&&!fileReady(checkpoints[stage])) {
          const order=stages(task);task.completedStages=task.completedStages.filter(s=>order.indexOf(s)<order.indexOf(stage));
          if(task.status==='success')task.status='queued';break;
        }
        const interruptedAi=task.stageKey==='ai'&&!task.completedStages.includes('ai')&&(task.status==='running'||(task.status==='queued'&&task.stage==='等待恢复'));
        if(interruptedAi){task.status='failed';task.stage='AI 生成中断，等待手动重试';task.error='AI 阶段被中断，未确认网页提交结果。原文与已完成阶段保留，请手动重试；不会自动重复提交。';task.finishedAt=new Date().toISOString();restoreChanged=true;}
        else if(task.status==='running')task.status='queued';
      }
    }
    if(restoreChanged)this._persist();
    setImmediate(()=>this._pump());
  }
  getReceipt(requestId){const receipt=this.receipts.get(requestId);return receipt?{status:'accepted',taskIds:[...receipt.taskIds],requestId}:{status:'unknown',requestId};}
  getTaskLogs(taskId,options={}){const task=this.tasks.find(t=>t.id===taskId&&!t.deletedAt);if(!task)throw Error('未找到任务日志，请刷新任务列表。');const limit=options?.full?2000:(Number(options?.limit)||120);return{taskId,logs:readTaskLogs(this.logsDir,taskId,{limit,fallbackLogs:task.logs}),totalCount:Math.max(Number(task.logCount)||0,Array.isArray(task.logs)?task.logs.length:0)};}
  enqueue(inputs, config={}, requestId) {
    if(requestId!==undefined&&!/^[A-Za-z0-9_-]{1,80}$/.test(requestId))throw Error('[LUMI-REQUEST-ID] 请求编号无效。');
    if(!Array.isArray(inputs)||!inputs.length||inputs.some(t=>!t||typeof t.input!=='string'||!t.input.trim()))throw Error('任务输入无效，没有可加入队列的输入。');
    const fingerprint=crypto.createHash('sha256').update(JSON.stringify({inputs,config:withoutSecrets(config)})).digest('hex');
    if(requestId&&this.receipts.has(requestId)){const saved=this.receipts.get(requestId);if(saved.fingerprint!==fingerprint)throw Error('[LUMI-REQUEST-CONFLICT] 相同请求编号不能用于不同内容。');return{taskIds:[...saved.taskIds],requestId};}
    if(this.closed)throw Error('Queue is closed.');
    if(!Array.isArray(inputs)||!inputs.length)throw Error('没有可加入队列的输入。');
    const taskIds=[],priorLength=this.tasks.length;
    try{
    for(const item of inputs) {
      if(!item.input || typeof item.input!=='string')throw Error('任务输入无效。');
      const kind=item.kind||'url',type=item.type||'download-transcribe-ai',mode=item.mode||'audio';
      if(isVideoTask({type})&&(mode!=='video'||!['url','file'].includes(kind)))throw Error('视频直接分析仅支持视频链接或本地视频。');
      if(isVideoTask({type})&&kind==='file'&&!isVideoFile(item.input))throw Error('请选择本地视频文件，不能把音频或原文当作视频分析。');
      const videoKey=mode==='video'?'|video:'+JSON.stringify(videoOptions(config))+(isVideoTask({type})?'|prompt:'+crypto.createHash('sha256').update(config.videoAnalysisPrompt||'').digest('hex'):''):'';
      const rerunKey=item.rerunOf?'|rerun:'+item.rerunOf+':'+crypto.createHash('sha256').update(JSON.stringify({config:withoutSecrets(config),originalHash:item.originalHash})).digest('hex'):'';
      const thinkingKey=(isVideoTask({type})||config.aiProvider==='gemini')&&(type.endsWith('-ai')||type==='summarize-markdown')?'|thinking:'+normalizeThinkingLevel(config.geminiThinkingLevel)+'|model:'+resolveGeminiModel(config.geminiModel):'';
      const key=identity(item.input,kind,type,mode)+videoKey+thinkingKey+rerunKey;
      // Duplicate delivery joins only an in-flight job. A fresh user request
      // after completion must not silently replay historical, potentially stale files.
      const existing=this.tasks.find(t=>t.key===key&&!TERMINAL.has(t.status));
      if(existing){taskIds.push(existing.id);continue;}
      const id=crypto.randomUUID().replace(/-/g,'').slice(0,16);
      const outputRoot=path.resolve(config.outputDir||this.rootDir);
      const outputDir=path.join(this.stateDir,'pending',id),workDir=path.join(outputDir,'.work');
      fs.mkdirSync(workDir,{recursive:true});
      const hintedAuthor=resolveHintedAuthor(item,config);
      const task={id,key,input:item.input,source:item.input,kind,type,mode,title:'',author:hintedAuthor,config:{...config},outputRoot,folderNaming:'title-start-v1',folderReady:false,outputDir,workDir,artifacts:{},outputs:[],
        completedStages:[],status:'queued',stage:'等待获取原标题',stageKey:'metadata',progress:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),logs:[]};
      if(kind==='markdown')task.artifacts.originalPath=path.resolve(item.input);
      if(item.rerunOf){
        const {hashFile}=require('./transcript-provenance.cjs');
        const snapshot=path.join(workDir,isVideoTask(task)?'rerun-video'+path.extname(item.input):'rerun-original.md');fs.copyFileSync(item.input,snapshot);
        if(hashFile(snapshot)!==item.originalHash)throw Error('原文在创建快照时发生变化，未创建 AI 任务，请重新操作。');
        task.rerunOf=item.rerunOf;task.rerunTitle=item.rerunTitle;task.rerunOriginalHash=item.originalHash;
        task.input=snapshot;task.source=item.source||item.input;if(isVideoTask(task))task.artifacts.mediaPath=snapshot;else task.artifacts.originalPath=snapshot;
      }
      this.tasks.push(task);taskIds.push(id);
    }
    if(requestId)this.receipts.set(requestId,{requestId,fingerprint,taskIds:[...taskIds],createdAt:new Date().toISOString()});
    try{this._persist();}catch(error){this.tasks.length=priorLength;if(requestId)this.receipts.delete(requestId);throw error;}
    }catch(error){this.tasks.length=priorLength;if(requestId)this.receipts.delete(requestId);throw error;}
    try{this.emit('update',this.snapshot());}finally{setImmediate(()=>this._pump());}return{taskIds};
  }
  snapshot() {
    const tasks=this.tasks.filter(t=>!t.deletedAt).map(t=>({id:t.id,title:t.title,author:t.author||t.sourceInfo?.author||'',source:t.source,type:t.type,mode:t.mode,kind:t.kind,status:t.status,stage:t.stage,stageKey:t.stageKey,rerunOf:t.rerunOf,canRerunAi:canRerunAi(t),
      progress:t.progress,stageProgress:t.stageProgress,progressDetail:t.progressDetail,error:t.error||'',errorCode:t.error?classifyError(t.error).code:'',nextAction:t.error?classifyError(t.error).nextAction:'',outputs:[...t.outputs],outputDir:t.outputDir,createdAt:t.createdAt,startedAt:t.startedAt,updatedAt:t.updatedAt,finishedAt:t.finishedAt,
      logCount:Math.max(Number(t.logCount)||0,Array.isArray(t.logs)?t.logs.length:0),logs:t.logs.slice(-100),completedStages:[...t.completedStages]}));
    const active=tasks.filter(t=>!TERMINAL.has(t.status));
    return{tasks,active,current:active.find(t=>t.status==='running')||active[0]||null,history:tasks.filter(t=>TERMINAL.has(t.status))};
  }
  _persist(){const compactTasks=prepareTasksForPersistence(this.logsDir,withoutSecrets(this.tasks));const saved=writeQueueState(this.stateFile,{version:2,tasks:compactTasks,receipts:[...this.receipts.values()]});if(saved.notice&&this.persistenceWarning!==saved.notice){this.persistenceWarning=saved.notice;this.emit('log',{type:'error',message:saved.notice,time:new Date().toISOString()});}}
  _finalizeOutputDir(task,title){
    // Historical tasks have no marker and must retain all of their old paths.
    if(task.folderNaming!=='title-start-v1'||task.folderReady)return task.outputDir;
    if(task.outputs.length)throw Error('任务已有已发布文件，拒绝切换成品目录。');
    const previous=task.outputDir;
    const outputDir=allocateTaskFolder(task.outputRoot,title,task.startedAt),workDir=path.join(outputDir,'.work');
    fs.mkdirSync(workDir);
    task.outputDir=outputDir;task.workDir=workDir;task.folderReady=true;task.title=title;task.updatedAt=new Date().toISOString();
    // Persist the destination before any adapter writes metadata or results.
    this._change();
    const expected=path.join(this.stateDir,'pending',task.id);
    if(/^[a-f0-9]{16}$/.test(task.id)&&path.resolve(previous)===path.resolve(expected)){
      // Non-recursive cleanup only: unexpected files are preserved, never moved.
      try{fs.rmdirSync(path.join(expected,'.work'));}catch{}
      try{fs.rmdirSync(expected);}catch{}
    }
    return outputDir;
  }
  _change(){this._persist();this.emit('update',this.snapshot());}
  _limit(stage,task) {
    if(stage==='metadata')return 4;
    if(stage==='download')return Math.max(1,Math.min(4,Number(task.config.downloadConcurrency)||2));
    if(stage==='ai' && !isVideoTask(task)&&task.config.aiProvider==='api')return Math.max(1,Math.min(3,Number(task.config.aiConcurrency)||1));
    return 1;
  }
  _clearRetryTimer(taskId){const timer=this.retryTimers.get(taskId);if(timer){clearTimeout(timer);this.retryTimers.delete(taskId);}}
  _pump() {
    try{
    if(this.closed){this._checkIdle();return;}
    for(const task of this.tasks) {
      try{
      if(task.deletedAt||task.status!=='queued'||this.active.has(task.id)||this.retryTimers.has(task.id))continue;
      const order=stages(task),stage=order.find(s=>!task.completedStages.includes(s));
      if(!stage){task.status='success';task.stage='完成';task.progress=100;task.finishedAt=new Date().toISOString();this._change();continue;}
      if(this.counts[stage]>=this._limit(stage,task))continue;
      this._start(task,stage,order);
      }catch(error){
        task.status='failed';
        task.error=String(error?.message||error||'任务调度失败');
        task.stage=task.stage&&!/^等待/.test(task.stage)?task.stage:'任务失败';
        task.finishedAt=new Date().toISOString();
        task.updatedAt=new Date().toISOString();
        try{this._change();}catch{}
      }
    }
    this._checkIdle();
    }catch(error){
      try{this.emit('log',{type:'error',message:'任务调度失败：'+String(error?.message||error),time:new Date().toISOString()});}catch{}
      try{this._checkIdle();}catch{}
    }
  }
  _start(task,stage,order) {
    try{
    if(task.folderNaming==='title-start-v1'&&!task.startedAt)task.startedAt=new Date().toISOString();
    const controller=new AbortController();this.counts[stage]++;task.status='running';task.stageKey=stage;task.stage=stage==='ai'&&isVideoTask(task)?'Gemini 视频分析':task.rerunOf&&stage==='metadata'?'准备素材快照':LABELS[stage];task.stageProgress=null;task.progressDetail='';
    task.progress=Math.round(order.indexOf(stage)/order.length*100);this.active.set(task.id,{controller,stage});this._change();
    const ctx={signal:controller.signal,
      finalizeOutputDir:stage==='metadata'?title=>{controller.signal.throwIfAborted();return this._finalizeOutputDir(task,title);}:undefined,
      log:(message,type='info')=>{let text=String(message);for(const value of [task.config.aiApiKey])if(value)text=text.split(value).join('[redacted]');
        const entry={taskId:task.id,message:text,type,time:new Date().toISOString()};task.logs.push(entry);task.logCount=(Number(task.logCount)||0)+1;appendTaskLog(this.logsDir,task.id,entry);if(task.logs.length>INLINE_LOG_TAIL_LIMIT)task.logs.shift();this.emit('log',entry);},
      update:fields=>{if(controller.signal.aborted)return;for(const key of ['title','author','sourceInfo','stage','progress','stageProgress','progressDetail'])if(fields[key]!==undefined)task[key]=fields[key];if(!task.author&&fields.sourceInfo?.author)task.author=String(fields.sourceInfo.author).trim();task.updatedAt=new Date().toISOString();this._change();},
      publishOutput:file=>{
        if(controller.signal.aborted)return;
        const target=path.resolve(file),relative=path.relative(task.outputDir,target);
        if(relative.startsWith('..')||path.isAbsolute(relative)||!fileReady(target))throw Error('拒绝发布临时、不完整或不属于本任务的文件。');
        if(!task.outputs.includes(target)){task.outputs.push(target);task.updatedAt=new Date().toISOString();this._change();this.emit('artifact',{taskId:task.id,file:target});}
      }};
    const promise=Promise.resolve().then(()=>this.adapters[stage](task,ctx)).then(result=>{
      if(controller.signal.aborted)throw Error('任务已取消。');
      if(stage==='metadata') {
        if(typeof result?.title!=='string'||!result.title.trim())throw Error('未获取到作者原标题，请重试；不会使用 AI 标题或编号代替。');
        task.title=result.title;task.sourceInfo=result.sourceInfo||{};
        const resolvedAuthor=String(result.sourceInfo?.author||result.author||'').trim();
        if(resolvedAuthor)task.author=resolvedAuthor;
        this._finalizeOutputDir(task,result.title);
      } else Object.assign(task.artifacts,result||{});
      if(task.autoRetryCounts)delete task.autoRetryCounts[stage];
      task.completedStages.push(stage);task.status='queued';task.error='';task.stage=`等待${LABELS[order.find(s=>!task.completedStages.includes(s))]||'完成'}`;
    }).catch(error=>{
      const interruptedAi=controller.signal.aborted&&this.closed&&stage==='ai';
      const text=String(error?.message||error||'').trim();
      const cancelOnly=controller.signal.aborted&&(!text||/^(任务已取消。|任务已取消 \(aborted\)|aborted|This operation was aborted|The operation was aborted\.?)$/i.test(text));
      const retryCount=task.autoRetryCounts?.[stage]||0;
      const shouldAutoRetry=!interruptedAi&&!cancelOnly&&!controller.signal.aborted&&!this.closed&&canAutoRetry(error,stage)&&retryCount<this.maxAutoRetries;
      if(shouldAutoRetry){
        task.autoRetryCounts=task.autoRetryCounts||{};
        task.autoRetryCounts[stage]=retryCount+1;
        const delayMs=this.autoRetryDelaysMs[Math.min(retryCount,this.autoRetryDelaysMs.length-1)];
        const classified=classifyError(error,{stage});
        task.status='queued';
        task.error='';
        task.finishedAt=null;
        task.stage=`自动重试中（第 ${retryCount+1}/${this.maxAutoRetries} 次）`;
        task.progressDetail=`${classified.code}，${Math.max(1,Math.round(delayMs/1000))} 秒后自动重试`;
        const entry={taskId:task.id,message:`[${classified.code}] ${LABELS[stage]}遇到瞬态错误（${text}），将在 ${Math.max(1,Math.round(delayMs/1000))} 秒后自动重试（第 ${retryCount+1}/${this.maxAutoRetries} 次）。`,type:'info',time:new Date().toISOString()};
        task.logs.push(entry);task.logCount=(Number(task.logCount)||0)+1;appendTaskLog(this.logsDir,task.id,entry);if(task.logs.length>INLINE_LOG_TAIL_LIMIT)task.logs.shift();this.emit('log',entry);
        this._clearRetryTimer(task.id);
        const timer=setTimeout(()=>{this.retryTimers.delete(task.id);if(!this.closed&&task.status==='queued'&&!task.deletedAt)this._pump();},delayMs);
        this.retryTimers.set(task.id,timer);
        return;
      }
      if(interruptedAi){
        task.status='failed';
        task.error='AI 阶段被中断，未确认网页提交结果。原文与已完成阶段保留，请手动重试；不会自动重复提交。';
        task.stage='AI 生成中断，等待手动重试';
      }else if(!cancelOnly){
        task.status='failed';
        task.error=text||'阶段失败，请查看任务日志后重试。';
        task.stage=`${LABELS[stage]}失败`;
      }else if(this.closed){
        task.status='queued';
        task.error='';
        task.stage='等待恢复';
      }else{
        task.status='stopped';
        task.error='';
        task.stage='已停止';
      }
      task.finishedAt=new Date().toISOString();
      if(task.error){const entry={taskId:task.id,message:task.error,type:'error',time:new Date().toISOString()};task.logs.push(entry);if(task.logs.length>120)task.logs.shift();this.emit('log',entry);}
    })
      .finally(()=>{task.updatedAt=new Date().toISOString();this.counts[stage]--;this.active.delete(task.id);this._change();this._pump();});
    this.active.get(task.id).promise=promise;
    }catch(error){
      if(this.counts[stage])this.counts[stage]--;
      this.active.delete(task.id);
      task.status='failed';
      task.error=String(error?.message||error||'阶段启动失败');
      task.stage=`${LABELS[stage]||'任务'}失败`;
      task.finishedAt=new Date().toISOString();
      task.updatedAt=new Date().toISOString();
      try{this._change();}catch{}
      setImmediate(()=>this._pump());
    }
  }
  cancel(id) {
    const selected=id?this.tasks.filter(t=>t.id===id&&!t.deletedAt):this.tasks.filter(t=>!t.deletedAt&&!TERMINAL.has(t.status));
    for(const task of selected) {
      if(TERMINAL.has(task.status))continue;
      this._clearRetryTimer(task.id);
      const running=this.active.get(task.id);if(running)running.controller.abort();
      else {task.status='stopped';task.stage='已停止';task.finishedAt=new Date().toISOString();}
    }
    this._change();this._pump();return{taskIds:selected.map(t=>t.id)};
  }
  retry(id,{stage,config}={}) {
    const task=this.tasks.find(t=>t.id===id&&!t.deletedAt);if(!task)throw Error('任务不存在或已删除。');
    if(this.active.has(id))throw Error('任务仍在执行或取消收尾，请稍后重试。');
      if(config)task.config={...task.config,...config};else task.config=hydrateSecrets(task.config,this.configProvider());
      if(config&&task.folderNaming==='title-start-v1'&&!task.folderReady&&Object.hasOwn(config,'outputDir'))task.outputRoot=path.resolve(config.outputDir||this.rootDir);
    if(stage){const order=stages(task),index=order.indexOf(stage);if(index<0)throw Error('该任务没有此阶段。');task.completedStages=task.completedStages.filter(s=>order.indexOf(s)<index);}
    this._clearRetryTimer(id);
    task.autoRetryCounts={};
    task.status='queued';task.error='';task.finishedAt=null;task.stageProgress=null;task.progressDetail='';
    {const order=stages(task);const next=order.find(s=>!task.completedStages.includes(s));task.stage=next?`等待${LABELS[next]}`:'等待完成';}
    this._change();setImmediate(()=>this._pump());return{taskIds:[id]};
  }
  remove(id){
    if(this.closed)throw Error('队列已关闭，未删除记录。');
    const task=this.tasks.find(t=>t.id===id);if(!task)throw Error('任务不存在。');
    if(task.deletedAt)return{taskId:id,deleted:true,filesPreserved:true};
    if(!TERMINAL.has(task.status)||this.active.has(id))throw Error('请先停止活动任务，并等待取消收尾完成，再删除记录。');
    task.deletedAt=new Date().toISOString();
    try{this._persist();}catch(error){delete task.deletedAt;throw error;}
    this.emit('update',this.snapshot());return{taskId:id,deleted:true,filesPreserved:true};
  }
  rerunAi(id,{config,requestId}={}){
    const parent=this.tasks.find(t=>t.id===id&&!t.deletedAt);if(!parent)throw Error('原任务不存在或已删除。');
    if(this.active.has(id)||!TERMINAL.has(parent.status))throw Error('请等待原任务结束，或先停止并等待取消收尾，再重新执行 AI。');
    if(!parent.title)throw Error('原任务缺少原标题，不能重新执行 AI。');
    const media=parent.artifacts?.mediaPath||(parent.kind==='file'?parent.input:null);
    if(isVideoTask(parent)&&(!media||!fileReady(media)||!isVideoFile(media)))throw Error('视频文件不存在，不能仅重做视频 AI；旧文章保留。');
    const original=isVideoTask(parent)?{file:media,hash:require('./transcript-provenance.cjs').hashFile(media)}:verifiedOriginal(parent),settings={...parent.config,...this.configProvider(),...config};
    return this.enqueue([{input:original.file,kind:isVideoTask(parent)?'file':'markdown',type:isVideoTask(parent)?'video-ai':'summarize-markdown',mode:isVideoTask(parent)?'video':'audio',rerunOf:id,rerunTitle:parent.title,originalHash:original.hash,source:parent.source||parent.input}],settings,requestId);
  }
  whenIdle(){if(!this.active.size&&!this.retryTimers.size&&!this.tasks.some(t=>t.status==='queued'))return Promise.resolve();return new Promise(r=>this.idle.push(r));}
  _checkIdle(){if(!this.active.size&&!this.retryTimers.size&&(this.closed||!this.tasks.some(t=>t.status==='queued')))for(const r of this.idle.splice(0))r();}
  async close(){if(this.closed)return;this.closed=true;for(const id of [...this.retryTimers.keys()])this._clearRetryTimer(id);for(const active of this.active.values())active.controller.abort();await Promise.allSettled([...this.active.values()].map(a=>a.promise));await this.adapters.close?.();this._checkIdle();}
}
module.exports={TaskQueue,identity,fileReady,stages};
