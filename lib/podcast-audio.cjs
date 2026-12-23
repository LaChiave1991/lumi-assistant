'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {downloadFile}=require('./bilibili-downloader.cjs');
const run=(cmd,args,options={})=>new Promise((resolve,reject)=>execFile(cmd,args,{windowsHide:true,shell:false,encoding:'utf8',timeout:options.timeoutMs||10*60000,maxBuffer:2*1024*1024,signal:options.signal},(error,stdout,stderr)=>error?reject(Error(`音频工具 ${cmd} 失败：${String(stderr||error.message).split('\n')[0].slice(0,350)}`)):resolve({stdout,stderr})));
function assertDuration(actual,expected){
 if(!Number.isFinite(actual)||actual<1)throw Error('未解码出有效音频时长，文件不完整。');
 const tolerance=Math.max(90,Number(expected)*0.05);
 if(expected>0&&(actual<expected*0.9||Math.abs(actual-expected)>tolerance))throw Error(`音频实际解码时长 ${actual.toFixed(1)} 秒，与 RSS 整集 ${expected} 秒明显不符，未发布不完整音频。`);
}
async function verifyAudio(file,info,options={}){
 const execute=options.runProcess||run;
 const probe=await execute(options.ffprobePath||'ffprobe',['-v','error','-select_streams','a:0','-show_entries','stream=codec_name:format=duration,size','-of','json',file],{signal:options.signal});
 let metadata;try{metadata=JSON.parse(probe.stdout);}catch{throw Error('ffprobe 未返回有效音频信息。');}
 if(!metadata.streams?.length)throw Error('下载文件没有音轨，未发布。');
 const decoded=await execute(options.ffmpegPath||'ffmpeg',['-hide_banner','-v','error','-xerror','-nostats','-progress','pipe:1','-i',file,'-map','0:a:0','-vn','-f','null','-'],{signal:options.signal});
 const times=[...String(decoded.stdout).matchAll(/^out_time_us=(\d+)\s*$/gm)].map(m=>Number(m[1])/1000000);
 const decodedSeconds=times.at(-1)||0;assertDuration(decodedSeconds,Number(info.expectedDurationSeconds)||0);
 if(!/^progress=end\s*$/m.test(decoded.stdout))throw Error('未确认音频解码完整结束，未发布。');
 return{decodedSeconds,headerSeconds:Number(metadata.format?.duration)||0,codec:metadata.streams[0].codec_name,bytes:fs.statSync(file).size};
}
async function sha256(file){const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function downloadPodcast(info,target,options={}){
 options.signal?.throwIfAborted();const execute=options.runProcess||run,log=options.log||console.log;
 if(!info?.mediaUrl)throw Error('缺少已匹配的 RSS 音频地址。');
 fs.mkdirSync(path.dirname(target),{recursive:true});
 if(!options.skipToolCheck){await execute(options.ffprobePath||'ffprobe',['-version'],{signal:options.signal});await execute(options.ffmpegPath||'ffmpeg',['-version'],{signal:options.signal});}
 const raw=target+'.source-audio',verify=options.verifyAudio||verifyAudio;let expectedBytes=0,lastLog=-Infinity;
 log('PODCAST_STAGE 正在下载 RSS 整集音频');
 await (options.downloadFile||downloadFile)(info.mediaUrl,raw,{backupUrls:info.backupUrls||[],retries:3,attemptTimeoutMs:10*60000,timeoutMs:45000,headers:{Referer:info.url||'https://fs.blog/',Origin:'https://fs.blog','Accept-Encoding':'identity'},onProgress:({receivedBytes,expectedBytes:total})=>{
  expectedBytes=Number(total)||0;if(Date.now()-lastLog<500&&receivedBytes!==expectedBytes)return;lastLog=Date.now();
  if(expectedBytes>0)log(`DOWNLOAD_PROGRESS ${(receivedBytes/expectedBytes*100).toFixed(1)}% receivedBytes=${receivedBytes} totalBytes=${expectedBytes}`);
  else log(`PODCAST_STAGE 已下载 ${(receivedBytes/1048576).toFixed(1)} MiB，服务器未提供总大小`);
 }});
 options.signal?.throwIfAborted();
 const bytes=fs.statSync(raw).size,required=expectedBytes||Number(info.enclosureBytes)||0;
 if(required>0&&bytes!==required)throw Error(`完整音频字节核验失败：${bytes} / ${required}`);
 log('PODCAST_STAGE 下载流已结束，正在从头到尾解码核验完整音频');
 let report=await verify(raw,info,options),source=raw;
 if(!required&&!Number(info.expectedDurationSeconds))throw Error('无法确认完整音频：官方 RSS 与服务器均缺少可核验的时长或总字节，未发布。');
 if(report.codec!=='mp3'){
  source=target+'.converted.mp3';log('PODCAST_STAGE 原音频格式转换 MP3，随后重新核验');
  await execute(options.ffmpegPath||'ffmpeg',['-y','-v','error','-i',raw,'-map','0:a:0','-vn','-codec:a','libmp3lame','-q:a','2',source],{signal:options.signal});report=await verify(source,info,options);
 }
 options.signal?.throwIfAborted();
 report={...report,sourceBytes:bytes,expectedBytes:required,sha256:await sha256(source),rssExpectedSeconds:info.expectedDurationSeconds||0,verifiedAt:new Date().toISOString()};
 const proof=target+'.integrity.json',temporary=target+'.verified.part';
 fs.writeFileSync(proof+'.part',JSON.stringify(report,null,2),'utf8');fs.renameSync(proof+'.part',proof);
 fs.copyFileSync(source,temporary);fs.renameSync(temporary,target);
 log(`PODCAST_STAGE 完整音频已核验：${report.decodedSeconds.toFixed(1)} 秒，${fs.statSync(target).size} 字节`);
 return{file:target,report};
}
module.exports={verifyAudio,downloadPodcast,assertDuration};
