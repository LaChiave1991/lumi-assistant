const {formatTaskProgress}=require('./task-progress-detail.cjs');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');const {EventEmitter}=require('node:events');
const {fileReady}=require('./task-queue.cjs');
const {normalizeProgressInterval}=require('./feishu-progress-policy.cjs');
const {TaskNumberRegistry}=require('./task-number-registry.cjs');
const {parseCommand,helpText,examplesText,recent}=require('./feishu-command-policy.cjs');
const {readJson,writeJson,objectState}=require('./json-state-store.cjs');
function journalState(value){
 objectState(value);
 for(const key of ['groups','commands']){
  if(value[key]!==undefined&&!Array.isArray(value[key]))throw Error('Invalid Feishu journal');
  const seen=new Set();
  for(const r of value[key]||[]){
   if(!r||typeof r.messageId!=='string'||!r.messageId||seen.has(r.messageId)||typeof r.chatId!=='string'||typeof r.senderId!=='string')throw Error('Invalid Feishu journal');
   if(key==='groups'&&['taskIds','terminalSent','sentFiles'].some(k=>!Array.isArray(r[k])||r[k].some(v=>typeof v!=='string')))throw Error('Invalid Feishu groups');
   if(key==='commands'&&(!['processing','completed'].includes(r.phase)||typeof r.text!=='string'||(r.files!==undefined&&(!Array.isArray(r.files)||r.files.some(f=>!f||typeof f.file!=='string'||typeof f.taskId!=='string'||typeof f.token!=='string')))))throw Error('Invalid Feishu commands');
   seen.add(r.messageId);
  }
 }
 return value;
}
const {safeDiagnostic}=require('./error-summary.cjs');
const key=value=>crypto.createHash('sha256').update(value).digest('hex').slice(0,32);
function documents(task){return (task.outputs||[]).filter(file=>{
 if(!/\.(md|html|docx|pdf)$/i.test(file)||!fileReady(file))return false;
 const relative=path.relative(task.outputDir||'',file);return !relative.startsWith('..')&&!path.isAbsolute(relative);
});}
function fileToken(group,task,file){return key(group.messageId+':file:'+task.id+':'+file+':'+crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));}
function links(text){return [...new Set((String(text).match(/https?:\/\/[^\s<>"'，；]+/gi)||[]).map(s=>s.replace(/[.,;\])}。。，；]+$/g,'')))];}
class FeishuBridge extends EventEmitter {
 constructor({queue,cli,stateDir,getConfig=()=>({}),timers=globalThis,numbers}) {
  super();this.queue=queue;this.cli=cli;this.stateDir=path.resolve(stateDir);this.getConfig=getConfig;this.timers=timers;this.groups=new Map();this.commands=new Map();this.inflight=new Set();this.retryAt=new Map();this.pendingAutoTracks=[];this.enabled=false;this.generation=0;this.connection='stopped';this.lastError='';
  fs.mkdirSync(this.stateDir,{recursive:true});this.numbers=numbers||new TaskNumberRegistry(path.join(this.stateDir,'task-numbers.json'));this.stateFile=path.join(this.stateDir,'feishu.json');
  const recovered=readJson(this.stateFile,journalState,{groups:[],commands:[]});this.recoveryNotice=recovered.notice;const saved=recovered.state;for(const group of saved.groups||[])this.groups.set(group.messageId,group);for(const command of saved.commands||[]){if(command.phase==='processing')command.phase='completed';this.commands.set(command.messageId,command);}
  this.onUpdate=()=>{this._refresh().catch(error=>this._error(error));};this.onArtifact=()=>{this._refresh().catch(error=>this._error(error));};
  this.intervalSeconds=normalizeProgressInterval(this.getConfig().feishuProgressIntervalSeconds);
 }
 status(){return{enabled:this.enabled,connection:this.connection,lastError:this.lastError,appName:this.identity?.appName||'',ownerOpenId:this.identity?.ownerOpenId||'',allowedSenders:this.allowed||[],intervalSeconds:this.intervalSeconds,activeMessages:[...this.groups.values()].filter(g=>!g.finalSent).length};}
 _resetProgressTimer(){
  if(this.interval!==undefined)this.timers.clearInterval(this.interval);
  this.intervalSeconds=normalizeProgressInterval(this.getConfig().feishuProgressIntervalSeconds);
  this.interval=this.timers.setInterval(()=>this.tick().catch(error=>this._error(error)),this.intervalSeconds*1000);
 }
 configure(){
  const next=normalizeProgressInterval(this.getConfig().feishuProgressIntervalSeconds);
  if(next!==this.intervalSeconds){
   this.intervalSeconds=next;
   if(this.enabled&&this.interval!==undefined)this._resetProgressTimer();
  }
  return this._state();
 }
 _state(){const result=this.status();this.emit('state',result);return result;}
 _save(){const saved=writeJson(this.stateFile,{groups:[...this.groups.values()],commands:[...this.commands.values()]},journalState);if(saved.notice)this._error(Error(saved.notice));}
 _error(error){this.lastError=String(error.message||error).slice(0,1800);this.emit('diagnostic',this.lastError);this._state();}
 async start(){if(this.recoveryNotice){this.emit('diagnostic',this.recoveryNotice);this.recoveryNotice='';}if(this.enabled)return this.configure();this.configure();this.enabled=true;this.generation++;const generation=this.generation;this.connection='connecting';this._state();
  try{this.identity=await this.cli.check();if(!this.enabled||generation!==this.generation)return this.status();if(!this.identity.ready)throw Error('CLI bot 身份不可用，请检查已有机器人配置。');
   const c=this.getConfig();const explicit=Array.isArray(c.feishuAllowedSenders)?c.feishuAllowedSenders:String(c.feishuAllowedSenders||'').split(/[\s,，;；]+/).filter(Boolean);
   this.allowed=explicit.length?explicit:[this.identity.ownerOpenId].filter(Boolean);if(!this.allowed.length)throw Error('无法确定本人 open_id，请检查当前 lark-cli 的用户登录配置。');
   this.queue.on('update',this.onUpdate);this.queue.on('artifact',this.onArtifact);await this._connect(generation);
   if(!this.enabled||generation!==this.generation)return this.status();
   this._resetProgressTimer();await this._flushPendingAutoTracks();await this._refresh();return this._state();
  }catch(error){if(generation!==this.generation)return this.status();this.enabled=false;this.connection='error';this.queue.off('update',this.onUpdate);this.queue.off('artifact',this.onArtifact);this._error(error);throw error;}
 }
 async _connect(generation){if(!this.enabled||generation!==this.generation)return;
  this.consumer=this.cli.listen(event=>this.receive(event),{onError:e=>this._error(e),onExit:e=>{if(!this.enabled||generation!==this.generation)return;this.connection='reconnecting';this._error(e);this.reconnects=(this.reconnects||0)+1;this.retryTimer=this.timers.setTimeout(()=>this._connect(generation).catch(error=>this._error(error)),Math.min(30000,2000*this.reconnects));}});
  await this.consumer.ready;if(this.enabled&&generation===this.generation){this.connection='listening';this.reconnects=0;this.lastError='';this._state();}
 }
 async receive(event){if(!this.enabled||!event||event.sender_id===this.identity?.botOpenId||!this.allowed.includes(event.sender_id))return;
  if(event.chat_type!=='p2p'||!['text','post'].includes(event.message_type))return;
  const messageId=event.message_id||event.id;if(!/^om_/.test(messageId||'')||!/^oc_/.test(event.chat_id||''))return;
  if(this.commands.has(messageId)){await this._replyCommand(this.commands.get(messageId));return;}
  if(this.groups.has(messageId))return;
  let commandText=String(event.content||'').trim();try{const parsed=JSON.parse(commandText);if(typeof parsed.text==='string')commandText=parsed.text.trim();}catch{}
  if(parseCommand(commandText)){if(event.sender_id!==this.identity?.ownerOpenId)return;await this._command(event,messageId,commandText);return;}
  const inputs=links(event.content);if(!inputs.length)return;
  const accepted=this.queue.enqueue(inputs.map(input=>({input,kind:'url',type:'download-transcribe-ai',mode:'audio'})),this.getConfig());
  const group={messageId,chatId:event.chat_id,senderId:event.sender_id,taskIds:accepted.taskIds,appId:this.identity.appId||'',createdAt:Date.now(),seq:0,ackSent:false,terminalSent:[],sentFiles:[],finalSent:false};
  this.groups.set(messageId,group);this._save();
  this.numbers.ensure(this.queue.snapshot().tasks||[]);
  group.ackSent=await this._sendText(group,`Lumi V2.2 已接收 ${accepted.taskIds.length} 个链接（编号 ${accepted.taskIds.map(id=>this.numbers.number(id)).join('、')}），自动开始下载、转写和 AI 总结。每 ${this.intervalSeconds} 秒向本聊天同步进度；文档完成即发送。`,'ack');
  this._save();await this._refresh();
 }
 async _flushPendingAutoTracks(){
  if(!this.enabled||!this.identity?.ownerOpenId||!this.pendingAutoTracks.length)return;
  const queued=this.pendingAutoTracks.splice(0,this.pendingAutoTracks.length);
  for(const payload of queued){
   try{await this.trackAutoTasks(payload);}catch(error){this._error(error);}
  }
 }
 async trackAutoTasks({targetUrl='',author='',items=[],taskIds=[],taskType='download-transcribe-ai',isFeedOnly=false}={}){
  if(isFeedOnly&&Array.isArray(items)&&items.length){
   if(!this.enabled||!this.identity?.ownerOpenId){
    if(this.pendingAutoTracks.length<50)this.pendingAutoTracks.push({targetUrl,author,items:[...items],taskIds:[],taskType:'feed-only',isFeedOnly:true});
    return {queued:true,taskIds:[],isFeedOnly:true};
   }
   const senderId=this.identity.ownerOpenId;
   const existingGroup=[...this.groups.values()].reverse().find(g=>g.senderId===senderId&&/^oc_/.test(g.chatId||''));
   const chatId=existingGroup?.chatId||'';
   const messageId='feed_'+crypto.randomUUID().replace(/-/g,'').slice(0,16);
   const sourceLabel=author?`${author}（${targetUrl}）`:targetUrl;
   const lines=items.slice(0,5).map(i=>`· ${i.title||i.url}${i.url?`\n  ${i.url}`:''}`).join('\n');
   const text=`Lumi V2.2 动态监控发现 ${items.length} 条新更新\n来源：${sourceLabel}${lines?`\n${lines}`:''}`;
   const sent=await this._sendText({messageId,chatId,senderId},text,'feed-ack');
   return {messageId,taskIds:[],isFeedOnly:true,sent};
  }
  if(!Array.isArray(taskIds)||!taskIds.length)return null;
  if(!this.enabled||!this.identity?.ownerOpenId){
   if(this.pendingAutoTracks.length<50)this.pendingAutoTracks.push({targetUrl,author,items:[...items],taskIds:[...taskIds],taskType});
   return {queued:true,taskIds:[...taskIds]};
  }
  const senderId=this.identity.ownerOpenId;
  const existingGroup=[...this.groups.values()].reverse().find(g=>g.senderId===senderId&&/^oc_/.test(g.chatId||''));
  const chatId=existingGroup?.chatId||'';
  const messageId='auto_'+crypto.randomUUID().replace(/-/g,'').slice(0,16);
  const group={messageId,chatId,senderId,taskIds:[...taskIds],appId:this.identity.appId||'',createdAt:Date.now(),seq:0,ackSent:false,terminalSent:[],sentFiles:[],finalSent:false};
  this.groups.set(messageId,group);this._save();
  this.numbers.ensure(this.queue.snapshot().tasks||[]);
  const titles=items.map(i=>i.title||i.url).filter(Boolean).slice(0,5).join('\n· ');
  const modeText=taskType==='download-transcribe'?'下载与转写':'下载、转写和 AI 深度总结';
  const sourceLabel=author?`${author}（${targetUrl}）`:targetUrl;
  const intro=`Lumi V2.2 博主监控发现 ${taskIds.length} 条新视频（编号 ${taskIds.map(id=>this.numbers.number(id)).join('、')}）\n博主：${sourceLabel}${titles?`\n内容：\n· ${titles}`:''}\n已自动开始${modeText}，文档完成即发送至本账号。`;
  group.ackSent=await this._sendText(group,intro,'ack');
  this._save();await this._refresh();
  return{messageId,taskIds:[...taskIds]};
 }
 async _replyCommand(command){
  if(command.phase==='processing'||!this.allowed.includes(command.senderId)||(command.appId&&command.appId!==this.identity?.appId))return;
  const token='command:'+command.messageId;if(this.inflight.has(token))return;this.inflight.add(token);
  try{
   if(!command.ackSent){command.ackSent=await this._sendText(command,command.text,'command-result');this._save();}
   if(!command.ackSent)return;
   command.sentFiles ||= [];
   for(const item of command.files||[]){
    if(command.sentFiles.includes(item.token)||(this.retryAt.get(item.token)||0)>Date.now())continue;
    const task=(this.queue.snapshot().tasks||[]).find(t=>t.id===item.taskId);
    if(!task||!documents(task).includes(item.file)){command.sentFiles.push(item.token);await this._sendText(command,'部分结果文件已移除或不再就绪，请在任务中心检查。','missing:'+item.token);this._save();continue;}
    try{await this.cli.sendFile({chatId:command.chatId,messageId:command.messageId,filePath:item.file,taskId:item.taskId,idempotencyKey:item.token});command.sentFiles.push(item.token);this.retryAt.delete(item.token);this._save();}catch(error){this.retryAt.set(item.token,Date.now()+10000);this._error(error);}
   }
  }finally{this.inflight.delete(token);}
 }
 async _command(event,messageId,text){
  const command={messageId,chatId:event.chat_id,senderId:event.sender_id,appId:this.identity?.appId||'',ackSent:false,phase:'processing',text:'命令已接收，但执行结果尚未确认。请查看任务中心。'};
  this.commands.set(messageId,command);this._save();
  try{
   const parsed=parseCommand(text),tasks=this.queue.snapshot().tasks||[];this.numbers.ensure(tasks);
   const brief=t=>`编号 ${this.numbers.number(t.id)} · ${String(t.title||'正在获取作者原标题').slice(0,240)}\n${({running:'运行中',queued:'排队中',success:'已完成',failed:'失败',stopped:'已停止'})[t.status]||t.status} · ${formatTaskProgress(t).slice(0,600)}`;
   if(parsed.kind==='help')command.text=helpText;
   else if(parsed.kind==='examples')command.text=examplesText;
   else if(parsed.kind==='invalid')command.text='指令格式不正确。编号须为 1–999999 的纯数字，最多 6 位，不带前导零。示例：停止任务 12。发送“任务列表”查询编号。';
   else if(parsed.kind==='list'||parsed.kind==='progress'){
    const selected=parsed.kind==='list'?recent(tasks):tasks.filter(t=>['queued','running'].includes(t.status));
    const rows=[];let bytes=0;for(const task of selected.slice(0,20)){const row=brief(task);const size=Buffer.byteLength(row,'utf8');if(rows.length&&bytes+size>12000)break;rows.push(row);bytes+=size;}
    command.text=selected.length?`${parsed.kind==='list'?'最近任务':'当前进度'}（${rows.length}/${selected.length}）\n${rows.join('\n\n')}${selected.length>rows.length?'\n其余任务请在软件任务中心查看。':''}`:parsed.kind==='list'?'当前没有任务。发送链接即可开始。':'当前没有排队或运行任务。发送“任务列表”查看已结束任务。';
   }else if(parsed.kind==='stopAll'){
    const selected=tasks.filter(t=>['queued','running'].includes(t.status));const result=this.queue.cancel();command.taskIds=result.taskIds;
    command.text=selected.length?`已请求停止全部 ${selected.length} 个排队或运行中的任务。正在运行的任务会完成取消收尾；已生成文件保留。`:'当前没有排队或运行中的任务，无需停止。';
   }else if(parsed.kind==='templates'){
    const {listPromptTemplates}=require('./prompt-templates.cjs');
    const list=listPromptTemplates(this.getConfig());
    command.text='Lumi V2.2 · 可用 AI 提示词模板：\n'+list.map((t,i)=>`${i+1}. ${t.name}（关键词：${(t.aliases||[]).slice(0,3).join('/')||t.id}）— ${t.description||'自定义模板'}`).join('\n')+'\n\n用法示例：换模板 12 学习';
   }else if(parsed.kind==='rerunTemplate'){
    const {resolvePromptTemplate,applyPromptTemplateToConfig}=require('./prompt-templates.cjs');
    const task=tasks.find(t=>t.id===this.numbers.resolve(parsed.number));
    if(!task)command.text='未找到该任务编号。请发送“任务列表”查询；未执行重做。';
    else{
     const cfg=this.getConfig();
     const tpl=parsed.templateQuery?resolvePromptTemplate(parsed.templateQuery,cfg):resolvePromptTemplate('default-article',cfg);
     if(parsed.templateQuery&&!tpl){command.text=`未匹配到模板“${parsed.templateQuery}”。发送“模板列表”查看可用模板名称。`;}
     else{
      const nextCfg=tpl?applyPromptTemplateToConfig(cfg,tpl.id):cfg;
      const result=this.queue.rerunAi(task.id,{config:nextCfg});
      command.taskIds=result.taskIds;
      this.numbers.ensure(this.queue.snapshot().tasks||[]);
      command.text=`已基于原任务 ${this.numbers.number(task.id)} 创建 AI 重做任务（新编号：${result.taskIds.map(id=>this.numbers.number(id)).join('、')}）\n使用模板：${tpl?tpl.name:'当前默认模板'}\n复用已核验原文，不重新下载或转写，生成完成后自动发送。`;
      this.groups.set(messageId,{messageId,chatId:command.chatId,senderId:command.senderId,appId:command.appId,taskIds:result.taskIds,createdAt:Date.now(),seq:0,ackSent:true,terminalSent:[],sentFiles:[],finalSent:false});
     }
    }
   }else{
    const task=parsed.kind==='retryLatest'?recent(tasks.filter(t=>t.status==='failed'))[0]:tasks.find(t=>t.id===this.numbers.resolve(parsed.number));
    if(!task)command.text=parsed.kind==='retryLatest'?'当前没有失败任务可重试；已成功或已停止的任务不会自动重做。':'未找到该任务编号。请发送“任务列表”查询；未执行任何任务操作。';
    else if(parsed.kind==='stop'){
     if(!['queued','running'].includes(task.status))command.text=`编号 ${this.numbers.number(task.id)} 已结束，无需停止。`;
     else{const result=this.queue.cancel(task.id);command.taskIds=result.taskIds;command.text=`已请求停止任务 ${this.numbers.number(task.id)}：${String(task.title||'正在获取原标题').slice(0,240)}。已生成文件保留；运行任务正在取消收尾。`;}
    }else if(parsed.kind==='results'){
     const files=documents(task);command.files=files.map(file=>({file,taskId:task.id,token:fileToken(command,task,file)}));
     command.text=files.length?`任务 ${this.numbers.number(task.id)} 已有 ${files.length} 份就绪文档，将逐份发送。未完成部分不会重新生成；网络失败会自动补发附件。`:`任务 ${this.numbers.number(task.id)} 尚无就绪文档。${formatTaskProgress(task)}；未触发重新生成。`;
    }else if(task.status!=='failed')command.text=`任务 ${this.numbers.number(task.id)} 不是失败状态，不会重复提交。请用“任务列表”检查状态。`;
    else{
     const result=this.queue.retry(task.id,{config:this.getConfig()});command.taskIds=result.taskIds;
     command.text=`已重试${parsed.kind==='retryLatest'?'最近失败':''}任务：${String(task.title||'原标题待获取').slice(0,240)}\n任务编号：${this.numbers.number(task.id)}\n保留已完成阶段，从未完成部分继续；重试时检查已有文件。`;
     this.groups.set(messageId,{messageId,chatId:command.chatId,senderId:command.senderId,appId:command.appId,taskIds:result.taskIds,createdAt:Date.now(),seq:0,ackSent:true,terminalSent:[],sentFiles:[],finalSent:false});
    }
   }
  }catch(error){command.text='命令未执行成功：'+safeDiagnostic(error)+'。请稍后重新发送命令或查看任务中心。';}
  command.phase='completed';this._save();await this._replyCommand(command);await this._refresh();
 }
 _deliveryTarget(group){
  if(/^om_/.test(group.messageId||''))return{chatId:group.chatId,messageId:group.messageId};
  if(/^oc_/.test(group.chatId||''))return{chatId:group.chatId};
  return{userId:group.senderId};
 }
 async _sendText(group,text,kind){const token=key(group.messageId+':'+kind);if((this.retryAt.get(token)||0)>Date.now())return false;try{await this.cli.sendText({...this._deliveryTarget(group),text,idempotencyKey:key(group.messageId+':'+kind)});this.retryAt.delete(token);return true;}catch(error){this.retryAt.set(token,Date.now()+10000);this._error(error);return false;}}
 async _refresh(){if(!this.enabled)return;const tasks=this.queue.snapshot().tasks||[];this.numbers.ensure(tasks);
  for(const command of this.commands.values())await this._replyCommand(command);
  for(const group of this.groups.values()){
   if(!this.allowed.includes(group.senderId)||(group.appId&&group.appId!==this.identity.appId))continue;
   if(!group.ackSent){this.numbers.ensure(this.queue.snapshot().tasks||[]);
  group.ackSent=await this._sendText(group,`Lumi V2.2 已接收 ${group.taskIds.length} 个链接，自动下载、转写和 AI 总结；文档完成即发送。`,'ack');}
   const selected=tasks.filter(t=>group.taskIds.includes(t.id));
   for(const task of selected){
    group.revisions ||= {};
    if(!['success','failed','stopped'].includes(task.status)&&group.terminalSent.includes(task.id)){
     group.terminalSent=group.terminalSent.filter(id=>id!==task.id);group.revisions[task.id]=(group.revisions[task.id]||0)+1;
    }
    for(const file of documents(task)){
     const token=fileToken(group,task,file);if(group.sentFiles.includes(token)||this.inflight.has(token)||(this.retryAt.get(token)||0)>Date.now())continue;
     this.inflight.add(token);try{await this.cli.sendFile({...this._deliveryTarget(group),filePath:file,taskId:task.id,idempotencyKey:token});group.sentFiles.push(token);this.retryAt.delete(token);this._save();}catch(error){this.retryAt.set(token,Date.now()+10000);this._error(error);}finally{this.inflight.delete(token);}
    }
    if(['success','failed','stopped'].includes(task.status)&&!group.terminalSent.includes(task.id)){
      const terminalKind='terminal:'+task.id+':'+(group.revisions[task.id]||0);
      const token=key(group.messageId+':'+terminalKind);if(this.inflight.has(token))continue;this.inflight.add(token);
      try{const title=String(task.title||'原标题获取失败').slice(0,300);
        let digestBlock='';
        if(task.status==='success'){
          const htmlFile=documents(task).find(f=>/\.html?$/i.test(f));
          const digest=htmlFile?require('./archive-index.cjs').extractHtmlDigest(htmlFile,{maxHighlights:4}):null;
          if(digest&&(digest.lead||digest.highlights?.length)){
            const parts=[];
            if(digest.lead)parts.push(`核心速览：${digest.lead}`);
            if(digest.highlights?.length)parts.push('要点脉络：\n'+digest.highlights.map((h,i)=>`${i+1}. ${h}`).join('\n'));
            digestBlock='\n\n'+parts.join('\n');
          }
        }
        const num=this.numbers.number(task.id);
        const text=task.status==='success'?`任务完成：${title}\n任务编号：${num}\n${require('./video-policy.cjs').isVideoTask(task)?'视频分析 HTML 已就绪；跳过千问，没有转写原文。':'原文、导读及完整 HTML 按产出逐份发送。'}音视频保存在本机。${digestBlock}\n\n提示：回复「换模板 ${num} 学习」或「换模板 ${num} 研报」可用其他风格一键重做。`:`任务${task.status==='failed'?'失败':'已停止'}：${title}\n任务编号：${num}\n原因：${safeDiagnostic(task.error||task.stage)}\n已生成的文档保留，可在软件中单独重试。`;
        if(await this._sendText(group,text,terminalKind)){group.terminalSent.push(task.id);this._save();}
      }finally{this.inflight.delete(token);}
    }
   }
   group.finalSent=group.ackSent&&selected.length===group.taskIds.length&&selected.every(t=>group.terminalSent.includes(t.id)&&documents(t).every(file=>group.sentFiles.includes(fileToken(group,t,file))));
  }
  this._save();this._state();
 }
 async tick(){if(!this.enabled)return;this._refresh().catch(error=>this._error(error));const tasks=this.queue.snapshot().tasks||[];
  for(const group of this.groups.values()){
   if(!this.allowed.includes(group.senderId)||(group.appId&&group.appId!==this.identity.appId))continue;const selected=tasks.filter(t=>group.taskIds.includes(t.id));if(!selected.some(t=>!['success','failed','stopped'].includes(t.status)))continue;
   const pendingKey='progress:'+group.messageId;if(this.inflight.has(pendingKey))continue;this.inflight.add(pendingKey);
   try{group.seq++;this._save();const total=selected.length,done=selected.filter(t=>t.status==='success').length,failed=selected.filter(t=>t.status==='failed').length;
    const pending=selected.filter(t=>!['success','failed','stopped'].includes(t.status)),lines=[];let bytes=0;
    for(const t of pending.slice(0,20)){const row=`编号 ${this.numbers.number(t.id)} · ${String(t.title||'正在获取作者原标题').slice(0,180)}\n阶段：${String(t.stage||'等待').slice(0,120)}\n具体进度：${formatTaskProgress(t).slice(0,600)}；成品：${documents(t).length} 份`;const size=Buffer.byteLength(row,'utf8');if(lines.length&&bytes+size>12000)break;lines.push(row);bytes+=size;}
    await this._sendText(group,`Lumi V2.2 · ${this.intervalSeconds} 秒进度同步\n已完成 ${done}/${total}，失败 ${failed}，其余处理中\n${lines.join('\n')}${pending.length>lines.length?'\n其余任务请发送“查看进度”或在任务中心查看。':''}\n已运行 ${Math.floor((Date.now()-group.createdAt)/1000)} 秒`,'progress:'+group.seq);
   }finally{this.inflight.delete(pendingKey);}
  }
 }
 async stop(){if(!this.enabled&&!this.consumer)return this.status();this.enabled=false;this.generation++;if(this.interval!==undefined)this.timers.clearInterval(this.interval);this.interval=undefined;if(this.retryTimer)this.timers.clearTimeout(this.retryTimer);this.queue.off('update',this.onUpdate);this.queue.off('artifact',this.onArtifact);const consumer=this.consumer;this.consumer=null;await consumer?.close();this.connection='stopped';return this._state();}
}
module.exports={FeishuBridge,links};
