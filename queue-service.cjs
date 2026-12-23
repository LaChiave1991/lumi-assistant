const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const readline=require('node:readline');
const {TaskQueue}=require('./lib/task-queue.cjs');
const {normalizeProgressInterval}=require('./lib/feishu-progress-policy.cjs');

function splitLinks(input) {
  const text=String(input||'');
  const urls=(text.match(/https?:\/\/[^\s<>"'，；]+/gi)||[]).map(s=>s.replace(/[.,;\])}。。，；]+$/g,''));
  if(!urls.length && /^BV[0-9a-zA-Z]{10}$/.test(text.trim())) urls.push(`https://www.bilibili.com/video/${text.trim()}/`);
  if(!urls.length)throw Error('请输入有效链接，可每行一个或一次粘贴多个链接。');
  return [...new Set(urls)];
}
function createService(queue,rootDir,feishu,monitor,music,biliAuth,neteaseClient,extra={}) {
  const getConfig=typeof extra.configProvider==='function'?extra.configProvider:()=>({});
  const stateDir=extra.stateDir||queue?.stateDir||path.join(rootDir,'.state');
  const archiveMetaFile=path.join(stateDir,'archive-meta.json');
  const applyTpl=(cfg,tplId)=>tplId?require('./lib/prompt-templates.cjs').applyPromptTemplateToConfig(cfg,tplId):cfg;
  return async (channel,payload={})=> {
    const config=applyTpl(payload.config||{},payload.promptTemplateId);
    // All enqueue/persist operations are synchronous. A query after the native send barrier cannot overtake one.
    if(channel==='task:request-status'){const receipt=queue.getReceipt(payload.requestId);return receipt.status==='unknown'?{...receipt,status:'not-accepted',definitive:true}:receipt;}
    if(channel==='task:diagnostics'){const {buildDiagnostics}=require('./lib/reliability-policy.cjs');const snapshot=feishu?.numberSnapshot?feishu.numberSnapshot(queue.snapshot()):queue.snapshot();return buildDiagnostics(snapshot,'2.2');}
    if(channel==='prompt:templates'){const {listPromptTemplates}=require('./lib/prompt-templates.cjs');return{templates:listPromptTemplates(getConfig())};}
    if(channel==='system:probe-whisper'){const {probeWhisperRuntime}=require('./lib/whisper-transcribe.cjs');return probeWhisperRuntime({pythonPath:payload.pythonPath||getConfig().whisperPythonPath||''});}
    if(channel==='system:update-ytdlp'){const {updateYtDlp}=require('./lib/ytdlp-updater.cjs');return updateYtDlp({ytDlpPath:payload.ytDlpPath||'yt-dlp'});}
    if(channel==='archive:list'){const {listArchiveItems}=require('./lib/archive-index.cjs');const snap=feishu?.numberSnapshot?feishu.numberSnapshot(queue.snapshot()):queue.snapshot();return listArchiveItems(snap.tasks||[],{metaFile:archiveMetaFile,query:payload.query,author:payload.author,tag:payload.tag,starredOnly:Boolean(payload.starredOnly),limit:payload.limit});}
    if(channel==='archive:read'){const {readArchiveDocument}=require('./lib/archive-index.cjs');const snap=queue.snapshot();return readArchiveDocument(snap.tasks||[],payload.taskId,{kind:payload.kind});}
    if(channel==='archive:meta'){const {updateArchiveMeta}=require('./lib/archive-index.cjs');return updateArchiveMeta(archiveMetaFile,payload.taskId,payload);}
    if(channel==='archive:synthesize'){
      const {buildSynthesisMarkdown}=require('./lib/archive-index.cjs');
      const baseCfg={...getConfig(),...(payload.config||{})};
      const synthDir=path.join(path.resolve(baseCfg.outputDir||rootDir),'Lumi专题综述');
      const built=buildSynthesisMarkdown(queue.snapshot().tasks||[],payload.taskIds,{outputDir:synthDir,title:payload.title});
      const synthCfg=applyTpl(baseCfg,payload.promptTemplateId);
      const enqueued=queue.enqueue([{input:built.filePath,kind:'markdown',type:'summarize-markdown'}],synthCfg,payload.requestId);
      return {...built,...enqueued};
    }
    if(channel==='music:list')return music?music.status():{musicDir:'',tracks:[],playlists:[],counts:{total:0,ready:0,active:0,failed:0}};
    if(channel==='music:add'){if(!music)throw Error('音乐模式服务未启用。');return music.addLinksAsync(payload.input,{hints:payload.hints||{},playlistId:payload.playlistId||''});}
    if(channel==='music:remove'){if(!music)throw Error('音乐模式服务未启用。');return music.remove(payload.trackId,{deleteFile:Boolean(payload.deleteFile)});}
    if(channel==='music:batch-remove'){if(!music)throw Error('音乐模式服务未启用。');return music.batchRemoveTracks(payload.trackIds,{deleteFile:Boolean(payload.deleteFile)});}
    if(channel==='music:retry'){if(!music)throw Error('音乐模式服务未启用。');return music.retry(payload.trackId);}
    if(channel==='music:reorder'){if(!music)throw Error('音乐模式服务未启用。');return music.reorder(payload.trackId,payload.direction,{playlistId:payload.playlistId||''});}
    if(channel==='music:rename'){if(!music)throw Error('音乐模式服务未启用。');return music.rename(payload.trackId,payload.title);}
    if(channel==='music:playlist-create'){if(!music)throw Error('音乐模式服务未启用。');return music.createPlaylist(payload.name);}
    if(channel==='music:playlist-rename'){if(!music)throw Error('音乐模式服务未启用。');return music.renamePlaylist(payload.playlistId,payload.name);}
    if(channel==='music:playlist-delete'){if(!music)throw Error('音乐模式服务未启用。');return music.deletePlaylist(payload.playlistId);}
    if(channel==='music:playlist-add-track'){if(!music)throw Error('音乐模式服务未启用。');return music.addTrackToPlaylist(payload.playlistId,payload.trackId);}
    if(channel==='music:playlist-remove-track'){if(!music)throw Error('音乐模式服务未启用。');return music.removeTrackFromPlaylist(payload.playlistId,payload.trackId);}
    if(channel==='music:track-set-playlists'){if(!music)throw Error('音乐模式服务未启用。');return music.setTrackPlaylists(payload.trackId,payload.playlistIds);}
    if(channel==='music:batch-playlist-add'){if(!music)throw Error('音乐模式服务未启用。');return music.batchAddTracksToPlaylist(payload.playlistId,payload.trackIds);}
    if(channel==='music:batch-playlist-remove'){if(!music)throw Error('音乐模式服务未启用。');return music.batchRemoveTracksFromPlaylist(payload.playlistId,payload.trackIds);}
    if(channel==='music:bili-auth-status'){return biliAuth?await biliAuth.refreshUserInfo():{loggedIn:false,uname:'',mid:'',vipLabel:'',updatedAt:''};}
    if(channel==='music:bili-qr-create'){if(!biliAuth)throw Error('B 站登录服务未启用。');return biliAuth.createLoginQr();}
    if(channel==='music:bili-qr-poll'){if(!biliAuth)throw Error('B 站登录服务未启用。');return biliAuth.pollLoginQr(payload.qrcodeKey);}
    if(channel==='music:bili-logout'){if(!biliAuth)throw Error('B 站登录服务未启用。');return biliAuth.logout();}
    if(channel==='music:search'){if(!biliAuth)throw Error('B 站搜歌服务未启用。');return biliAuth.searchVideos(payload.keyword,{page:payload.page,order:payload.order,pageSize:payload.pageSize});}
    if(channel==='music:netease-search'){if(!neteaseClient)throw Error('网易云搜歌服务未启用。');return neteaseClient.searchSongs(payload.keyword,{page:payload.page,pageSize:payload.pageSize});}
    if(channel==='music:netease-auth-status'){return neteaseClient?neteaseClient.status():{configured:false,hasMusicU:false,updatedAt:''};}
    if(channel==='music:netease-set-cookie'){if(!neteaseClient)throw Error('网易云服务未启用。');return neteaseClient.setCookie(payload.cookie);}
    if(channel==='music:netease-logout'){if(!neteaseClient)throw Error('网易云服务未启用。');return neteaseClient.logout();}
    if(channel==='task:monitor-status')return monitor?monitor.status():{enabled:false,intervalMinutes:20,urls:[],checking:false,lastSummary:'监控服务未启用',targets:[]};
    if(channel==='task:monitor-check')return monitor?monitor.checkNow({trigger:'manual'}):{enabled:false,intervalMinutes:20,urls:[],checking:false,lastSummary:'监控服务未启用',targets:[]};
    if(channel==='task:monitor-videos'){if(!monitor)throw Error('监控服务未启用。');return monitor.loadCreatorVideos(payload.url,{limit:payload.limit});}
    if(channel==='task:monitor-configure')return monitor?monitor.configure():{enabled:false,intervalMinutes:20,urls:[],checking:false,lastSummary:'监控服务未启用',targets:[]};
    if(channel==='task:monitor-recommendations'){const {getRecommendations}=require('./lib/creator-discovery.cjs');return getRecommendations({platform:payload.platform,category:payload.category,query:payload.query,watchedUrls:monitor?.status?.().urls||[]});}
    if(channel==='task:monitor-discover-search'){const {discoverCreators}=require('./lib/creator-discovery.cjs');return discoverCreators(payload.keyword,{platform:payload.platform,biliAuth,watchedUrls:monitor?.status?.().urls||[],page:payload.page});}
    if(channel==='task:monitor-resolve-creator'){const {resolveCreatorInput}=require('./lib/creator-discovery.cjs');return resolveCreatorInput(payload.input);}
    if(channel.startsWith('feishu:')) {
      if(!feishu)throw Error('飞书控制器不可用。');
      if(channel==='feishu:status')return feishu.status();
      if(channel==='feishu:start')return feishu.start();
      if(channel==='feishu:stop')return feishu.stop();
      if(channel==='feishu:configure'){monitor?.configure();return feishu.configure();}
    }
    if(channel==='task:logs')return queue.getTaskLogs(payload.taskId,{limit:payload.limit,full:Boolean(payload.full)});
    if(channel==='task:delete')return queue.remove(payload.taskId);
    if(channel==='task:rerun-ai')return queue.rerunAi(payload.taskId,{config,requestId:payload.requestId});
    if(channel==='tasks:get')return require('./lib/task-update-policy.cjs').compactSnapshot(feishu?.numberSnapshot?feishu.numberSnapshot(queue.snapshot()):queue.snapshot());
    if(channel==='queue:release-browsers') {
      if(queue.snapshot().active.length)throw Error('请先等待或停止活动任务，再切换登录会话。');
      await queue.adapters.releaseBrowsers?.();return {released:true};
    }
    if(channel==='task:stop')return queue.cancel(payload.taskId);
    if(['task:resume','task:retry-export','task:retry-ai'].includes(channel))return queue.retry(payload.taskId,{config:payload.config,stage:channel==='task:retry-ai'?'ai':channel==='task:retry-export'?'transcribe':undefined});
    if(['task:download','task:download-transcribe','task:download-transcribe-ai'].includes(channel)) {
      if(payload.videoAnalysis&&(payload.mode!=='video'||channel!=='task:download-transcribe-ai'))throw Error('视频直接分析需要视频模式和 AI 操作。');
      return queue.enqueue(splitLinks(payload.input).map(input=>({input,kind:'url',type:payload.videoAnalysis?'download-video-ai':channel.slice(5),mode:payload.mode||'audio'})),config,payload.requestId);
    }
    if(channel==='task:transcribe-files')return queue.enqueue((payload.files||[]).map(input=>({input,kind:'file',type:payload.videoAnalysis?'video-ai':payload.aiSummary?'transcribe-ai':'transcribe',mode:payload.videoAnalysis?'video':'audio'})),config,payload.requestId);
    if(channel==='task:summarize-markdown')return queue.enqueue((payload.files||[]).map(input=>({input,kind:'markdown',type:'summarize-markdown'})),config,payload.requestId);
    if(channel==='task:transcribe-dir') {
      const dir=path.resolve(config.outputDir||rootDir);
      const files=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/\.(mp3|wav|m4a|wma|aac|ogg|amr|flac|aiff|mp4|wmv|m4v|flv|rmvb|dat|mov|mkv|webm|avi|mpeg|3gp)$/i.test(e.name)).map(e=>path.join(dir,e.name));
      return queue.enqueue(files.map(input=>({input,kind:'file',type:'transcribe'})),config,payload.requestId);
    }
    throw Error(`Unknown queue channel: ${channel}`);
  };
}
function wireQueueEvents(queue,send) {
  const {compactSnapshot,createUpdateCoalescer}=require('./lib/task-update-policy.cjs');
  const updates=createUpdateCoalescer(data=>send({event:'tasks-update',data:compactSnapshot(data)}));
  const update=data=>updates.push(data),log=data=>send({event:'task-log',data});
  queue.on('update',update);queue.on('log',log);
  return{close(){queue.off('update',update);queue.off('log',log);updates.close();}};
}
async function main() {
  const rootDir=__dirname;
  const appData=process.env.APPDATA||path.join(os.homedir(),'AppData','Roaming');
  const configDir=process.env.LUMI_V3_CONFIG_DIR||process.env.LUMI_V2_CONFIG_DIR||path.join(appData,'QianwenWebViewV2');
  const configFile=path.join(configDir,'config.json');
  const {readJson,objectState}=require('./lib/json-state-store.cjs');
  const configProvider=()=>readJson(configFile,objectState,{}).state;
  configProvider(); // Validate before restoring or starting any queued work.
  const {createAdapters}=require('./lib/task-adapters.cjs');
  const adapters=createAdapters({rootDir});
  const stateDir=process.env.LUMI_V3_STATE_DIR||path.join(configDir,'.lumi-state-v3');
  const queue=new TaskQueue({rootDir,stateDir,adapters,configProvider});
  const {TaskNumberRegistry}=require('./lib/task-number-registry.cjs');
  const numbers=new TaskNumberRegistry(path.join(stateDir,'task-numbers.json'));
  const send=value=>{if(value.event==='tasks-update')value={...value,data:numbers.decorate(value.data)};process.stdout.write(JSON.stringify(value)+'\n');};
  console.log=(...args)=>process.stderr.write(args.join(' ')+'\n');
  const events=wireQueueEvents(queue,send);
  if(queue.recoveryNotice)send({event:'task-log',data:{type:'info',message:queue.recoveryNotice,time:new Date().toISOString()}});
  let bridge,controllerError='';
  const feishu={
    numberSnapshot:snapshot=>numbers.decorate(snapshot),
    status:()=>bridge?.status()||{enabled:false,connection:controllerError?'error':'stopped',lastError:controllerError,intervalSeconds:normalizeProgressInterval(configProvider().feishuProgressIntervalSeconds)},
    start:async()=>{
      if(!bridge){
        const {createFeishuCli}=require('./lib/feishu-cli.cjs');const {FeishuBridge}=require('./lib/feishu-bridge.cjs');
        bridge=new FeishuBridge({queue,cli:createFeishuCli({stateDir:path.join(stateDir,'feishu')}),stateDir:path.join(stateDir,'feishu'),getConfig:configProvider,numbers});
        bridge.on('state',data=>send({event:'feishu-state',data}));
        bridge.on('diagnostic',message=>send({event:'task-log',data:{type:'error',message:'飞书：'+message}}));
      }
      bridge.start().catch(error=>{controllerError=error.message;send({event:'feishu-state',data:feishu.status()});});
      return bridge.status();
    },
    stop:async()=>bridge?.stop()||feishu.status(),
    trackAutoTasks:async payload=>bridge?bridge.trackAutoTasks(payload):null,
    configure:async()=>{
      bridge?.configure();
      return configProvider().feishuEnabled===false?feishu.stop():feishu.start();
    }
  };
  const {WebMonitor}=require('./lib/web-monitor.cjs');
  const monitor=new WebMonitor({
    queue,
    stateDir:path.join(stateDir,'monitor'),
    getConfig:configProvider,
    onNewTasks:async payload=>feishu.trackAutoTasks(payload),
    log:(message,type='info')=>send({event:'task-log',data:{type,message,time:new Date().toISOString()}})
  });
  monitor.on('state',data=>send({event:'monitor-state',data}));
  const {BilibiliAuthSearch}=require('./lib/bilibili-auth-search.cjs');
  const biliAuth=new BilibiliAuthSearch({stateDir:path.join(stateDir,'music')});
  const {NeteaseMusicClient}=require('./lib/netease-music.cjs');
  const neteaseClient=new NeteaseMusicClient({stateDir:path.join(stateDir,'music')});
  const {MusicLibrary}=require('./lib/music-library.cjs');
  const music=new MusicLibrary({
    rootDir,
    stateDir:path.join(stateDir,'music'),
    getConfig:configProvider,
    biliAuth,
    neteaseClient,
    log:(message,type='info')=>send({event:'task-log',data:{type,message,time:new Date().toISOString()}})
  });
  music.on('state',data=>send({event:'music-state',data}));
  const handle=createService(queue,rootDir,feishu,monitor,music,biliAuth,neteaseClient,{configProvider,stateDir});
  const initializeFeishu=()=>feishu.configure().catch(error=>{controllerError=error.message;send({event:'feishu-state',data:feishu.status()});});
  const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  let closing=false;
  const close=async()=>{if(closing)return;closing=true;music.close();monitor.stop();events.close();await feishu.stop();await queue.close();rl.close();};
  rl.on('line',line=>{Promise.resolve().then(async()=>{
    let request;try {request=JSON.parse(line);if(request.channel==='queue:shutdown'){await close();send({id:request.id,ok:true,result:null});return;}
      const result=await handle(request.channel,request.payload||{});send({id:request.id,ok:true,result});
    } catch(error){send({id:request?.id||0,ok:false,error:String(error.message||error)});}
  });});
  rl.on('close',()=>close().catch(e=>process.stderr.write(e.message+'\n')));
  process.on('SIGTERM',()=>close().catch(()=>{}));
  initializeFeishu();
  monitor.start();
  music.start();
}
if(require.main===module)main().catch(e=>{process.stderr.write(e.stack+'\n');process.exitCode=1;});
module.exports={splitLinks,createService,wireQueueEvents};
