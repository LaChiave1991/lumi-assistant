const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');const readline=require('node:readline');
function cliEntry(){const candidates=[process.env.LUMI_LARK_CLI_ENTRY,path.join(process.env.APPDATA||path.join(os.homedir(),'AppData','Roaming'),'npm','node_modules','@larksuite','cli','scripts','run.js')].filter(Boolean);const found=candidates.find(fs.existsSync);if(!found)throw Error('未找到 lark-cli，请安装，或设置 LUMI_LARK_CLI_ENTRY 指向 CLI 的 run.js。');return found;}
function cliError(value,fallback){const detail=value?.error||{};const error=new Error(detail.message||fallback);error.type=detail.type;error.subtype=detail.subtype;error.hint=detail.hint;error.console_url=detail.console_url;return error;}
function createFeishuCli(options={}) {
 const entry=options.entryFile||cliEntry(),profile=options.profile||'',stateDir=path.resolve(options.stateDir||path.join(os.homedir(),'.lumi-feishu-v3'));
 const base=profile?['--profile',profile]:[];const env={...process.env,LARKSUITE_CLI_NO_UPDATE_NOTIFIER:'1',LARKSUITE_CLI_NO_SKILLS_NOTIFIER:'1'};
 const command=options.command||process.execPath;
 async function run(args,extra={}) {
  const config={cwd:extra.cwd||stateDir,shell:false,windowsHide:true,env,...extra};fs.mkdirSync(config.cwd,{recursive:true});
  if(options.run)return options.run([...base,...args],config);
  return new Promise((resolve,reject)=>{
   const child=(options.spawn||spawn)(command,[entry,...base,...args],{...config,stdio:['pipe','pipe','pipe']});let stdout='',stderr='',settled=false;
   const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
   const timer=setTimeout(()=>{child.kill();finish(Error('飞书 CLI 请求超时。'));},options.timeoutMs||30000);child.stdin.on('error',error=>finish(error));child.stdin.end();
   child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',data=>{stdout+=data;if(stdout.length>8*1024*1024){child.kill();finish(Error('飞书 CLI 输出过大。'));}});child.stderr.on('data',data=>{stderr=(stderr+data).slice(-16000);});
   child.once('error',error=>finish(error));child.once('close',code=>{let value;try{value=JSON.parse(stdout.trim().replace(/^\uFEFF/,''));}catch{try{value=JSON.parse(stderr.trim());}catch{}}
     if(code!==0||value?.ok===false)finish(cliError(value,`飞书 CLI 失败（${code}）：${stderr.slice(-600)}`));else if(!value)finish(Error('飞书 CLI 未返回有效 JSON。'));else finish(null,value);
   });
  });
 }
 async function check(){const status=await run(['auth','status','--json','--verify']);const bot=status.identities?.bot,user=status.identities?.user;return{ready:bot?.verified===true&&bot?.available===true,botOpenId:bot?.openId||'',ownerOpenId:user?.openId||'',appName:bot?.appName||'',appId:status.appId||'',profile};}
 function target(args,values){if(values.messageId)args.push('--message-id',values.messageId);else if(values.chatId)args.push('--chat-id',values.chatId);else if(values.userId)args.push('--user-id',values.userId);else throw Error('飞书消息没有收件人。');}
 async function sendText(values){const args=['im',values.messageId?'+messages-reply':'+messages-send','--as','bot'];target(args,values);args.push('--text',String(values.text),'--json');if(values.idempotencyKey)args.push('--idempotency-key',values.idempotencyKey);return run(args);}
 async function sendFile(values){const source=path.resolve(values.filePath);if(!fs.statSync(source).isFile()||fs.statSync(source).size===0)throw Error('文档成品不存在。');
  const uploadRoot=path.join(stateDir,'uploads'),taskId=String(values.taskId||'document').replace(/[^A-Za-z0-9_-]/g,'_');const revision=String(values.idempotencyKey||'current').replace(/[^A-Za-z0-9_-]/g,'_').slice(0,64);const folder=path.join(uploadRoot,taskId,revision);fs.mkdirSync(folder,{recursive:true});
  const dest=path.join(folder,path.basename(source));fs.copyFileSync(source,dest);const relative=path.relative(uploadRoot,dest);if(path.isAbsolute(relative)||relative.startsWith('..'))throw Error('附件路径超出任务上传目录。');
  const args=['im',values.messageId?'+messages-reply':'+messages-send','--as','bot'];target(args,values);args.push('--file',relative,'--json');if(values.idempotencyKey)args.push('--idempotency-key',values.idempotencyKey);return run(args,{cwd:uploadRoot});
 }
 function listen(onEvent,callbacks={}) {
  fs.mkdirSync(stateDir,{recursive:true});
  const child=(options.spawn||spawn)(command,[entry,...base,'event','consume','im.message.receive_v1','--as','bot'],{cwd:stateDir,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let closing=false,isReady=false,exitNotified=false,readyResolve,readyReject,exitResolve;let stderr='';
  const notifyExit=error=>{if(!closing&&!exitNotified){exitNotified=true;callbacks.onExit?.(error);}};
  const ready=new Promise((r,j)=>{readyResolve=r;readyReject=j;}),exited=new Promise(r=>{exitResolve=r;});
  const timeout=setTimeout(()=>{if(!isReady){readyReject(Error('飞书事件监听未在 25 秒内就绪。'));child.stdin.end();}},options.readyTimeoutMs||25000);
  const lines=readline.createInterface({input:child.stdout,crlfDelay:Infinity});lines.on('line',line=>{try{const value=JSON.parse(line);Promise.resolve(onEvent(value)).catch(error=>callbacks.onError?.(error));}catch(error){callbacks.onError?.(error);}});
  child.stderr.setEncoding('utf8');child.stderr.on('data',data=>{stderr=(stderr+data).slice(-16000);if(!isReady&&stderr.includes('[event] ready event_key=im.message.receive_v1')){isReady=true;clearTimeout(timeout);readyResolve();callbacks.onStatus?.('listening');}});
  child.stdin.on('error',error=>{if(!closing)callbacks.onError?.(error);});
  child.once('error',error=>{clearTimeout(timeout);readyReject(error);exitResolve();notifyExit(error);});
  child.once('close',code=>{clearTimeout(timeout);lines.close();exitResolve();if(!isReady)readyReject(Error(`飞书事件监听失败（${code}）：${stderr.slice(-1500)}`));notifyExit(Error(`飞书事件连接已断开（${code}）。`));});
  return{ready,close:async()=>{if(closing)return;closing=true;clearTimeout(timeout);child.stdin.end();let timer;await Promise.race([exited,new Promise(r=>{timer=setTimeout(r,5000);})]);clearTimeout(timer);if(child.exitCode===null)child.kill('SIGTERM');}};
 }
 return{check,sendText,sendFile,listen,entryFile:entry};
}
module.exports={createFeishuCli,cliEntry,cliError};
