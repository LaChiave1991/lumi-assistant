const fs=require('node:fs'),path=require('node:path');
const {videoOptions}=require('./video-policy.cjs');
function rate(value){const [n,d=1]=String(value||'').split('/').map(Number);return d&&Number.isFinite(n/d)?n/d:0;}
async function probeVideo(file,run,{ffprobePath='ffprobe'}={}){
 const {stdout}=await run(ffprobePath,['-v','error','-show_streams','-show_format','-of','json',file],{timeoutMs:60000});
 let info;try{info=JSON.parse(stdout);}catch{throw Error('视频信息无法解析，未发布或上传。');}
 const video=info.streams?.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic),audio=info.streams?.find(s=>s.codec_type==='audio');
 const duration=Number(info.format?.duration||video?.duration);
 if(!video||!Number.isFinite(duration)||duration<=0||!(video.width>0&&video.height>0))throw Error('文件没有有效视频轨或完整时长，未发布或上传。');
 return{duration,width:video.width,height:video.height,fps:rate(video.avg_frame_rate)||rate(video.r_frame_rate),codec:video.codec_name,audio:audio?.codec_name};
}
async function convertVideo(source,target,config,run,{ffmpegPath='ffmpeg',ffprobePath='ffprobe',onProgress=()=>{}}={}){
 const o=videoOptions(config),before=await probeVideo(source,run,{ffprobePath});
 if(o.fps&&!before.fps)throw Error('源视频帧率未知，不能确认帧率设置，未发布视频。');
 const compatible=o.format==='mkv'||(o.format==='mp4'?before.codec==='h264'&&(!before.audio||before.audio==='aac'):['vp8','vp9','av1'].includes(before.codec)&&(!before.audio||['opus','vorbis'].includes(before.audio)));
 const encode=!!o.bitrate||(o.height&&before.height>o.height)||(o.fps&&before.fps>o.fps)||!compatible;
 const args=['-hide_banner','-nostdin','-y','-v','error','-xerror','-i',source,'-map','0:v:0','-map','0:a:0?'];
 if(encode){
  args.push('-c:v',o.format==='webm'?'libvpx-vp9':'libx264');
  if(o.format==='webm')args.push('-deadline','good','-cpu-used','4');else args.push('-preset','fast','-pix_fmt','yuv420p');
  const filters=['scale=-2:trunc(min(ih\\,'+(o.height||before.height)+')/2)*2'];
  if(o.fps)filters.push('fps='+Math.min(o.fps,before.fps));args.push('-vf',filters.join(','));
  if(o.bitrate)args.push('-b:v',o.bitrate+'M','-maxrate',o.bitrate+'M','-bufsize',(o.bitrate*2)+'M');
  else args.push('-crf',o.format==='webm'?'32':'20',...(o.format==='webm'?['-b:v','0']:[]));
  args.push('-c:a',o.format==='webm'?'libopus':'aac','-b:a','128k');
 }else args.push('-c','copy');
 if(o.format==='mp4')args.push('-movflags','+faststart');
 args.push('-progress','pipe:1','-nostats',target);
 await run(ffmpegPath,args,{timeoutMs:4*60*60*1000,onLine:line=>{const m=line.match(/^out_time_us=(\d+)/);if(m)onProgress(Math.min(99,Number(m[1])/1000000/before.duration*100),encode);}});
 const after=await probeVideo(target,run,{ffprobePath});
 if(Math.abs(after.duration-before.duration)>Math.max(1,before.duration*.01)||(o.height&&after.height>o.height)||(o.fps&&after.fps>o.fps+.05))throw Error('视频输出时长、分辨率或帧率未通过核验，未发布文件。');
 onProgress(100,encode);return after;
}
async function downloadVideo(url,dir,stem,config,run,options={}){
 const o=videoOptions(config),rawDir=path.join(dir,'video-source');fs.mkdirSync(rawDir,{recursive:true});
 const filter=(o.height?'[height<='+o.height+']':'')+(o.fps?'[fps<='+o.fps+']':'');
 const args=['--no-playlist','--socket-timeout','30','--retries','3','--fragment-retries','3','--abort-on-unavailable-fragments','--newline','--no-overwrites','-f',filter?'bv*'+filter+'+ba/b'+filter+'/bv*+ba/b':'bv*+ba/b','--merge-output-format','mkv','--print','after_move:filepath','--no-simulate','-o',path.join(rawDir,stem+'.%(ext)s'),'--',url];
 const result=await run(options.ytDlpPath||'yt-dlp',args,{stageKey:'download',timeoutMs:60*60*1000});
 const candidates=String(result.stdout||'').split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&path.isAbsolute(s)&&path.dirname(path.resolve(s))===path.resolve(rawDir)&&path.basename(s).startsWith(stem+'.')&&/\.(mp4|mkv|webm|mov|m4v)$/i.test(s)&&fs.existsSync(s));
 const sources=[...new Set(candidates)];if(sources.length!==1)throw Error('下载未确认本任务唯一完整视频文件，未发布。');
 const target=path.join(dir,stem+'.converted.part.'+o.format);await convertVideo(sources[0],target,config,run,options);return target;
}
module.exports={probeVideo,convertVideo,downloadVideo};
