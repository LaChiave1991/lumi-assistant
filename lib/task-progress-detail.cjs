'use strict';
function size(bytes){return (Number(bytes)/1048576).toFixed(1)+' MiB';}
function parseProgressLine(stage,line){
 const text=String(line);let m;
 if(stage==='download'){
  if(text.includes('PODCAST_STAGE'))return{progressDetail:text.slice(text.indexOf('PODCAST_STAGE')+13).trim()};
  m=text.match(/DOWNLOAD_PROGRESS\s+(\d+(?:\.\d+)?)%/);const raw=text.match(/\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(?:~\s*)?(\d+(?:\.\d+)?)\s*(KiB|MiB|GiB|B)/i);
  if(m||raw){const n=Math.max(0,Math.min(100,Number((m||raw)[1])));let detail=`下载 ${n.toFixed(1)}%`;
   const bytes=text.match(/receivedBytes=(\d+) totalBytes=(\d+)/);const part=text.match(/part=(audio|video)/)?.[1];
   if(bytes&&Number(bytes[2])>0)detail+=` · ${part==='audio'?'音频流':part==='video'?'视频流':'已下载'} ${size(bytes[1])} / ${size(bytes[2])}`;
   else if(raw){const scale={b:1,kib:1024,mib:1048576,gib:1073741824}[raw[3].toLowerCase()];const total=Number(raw[2])*scale;detail+=` · 约 ${size(total*n/100)} / ${size(total)}`;}
   return{stageProgress:n,progressDetail:detail};
  }
  if(/ffmpeg|ExtractAudio|转换.*MP3|转换.*mp3/.test(text))return{progressDetail:'音频下载完成，转换 MP3 中'};
 }
 if(stage==='transcribe'){
  m=text.match(/TRANSCRIPTION_WAIT elapsedSeconds=(\d+) budgetMinutes=(\d+) state=(.*?) task=/);
  if(m)return{progressDetail:`${m[3]} · 已等待 ${Math.floor(Number(m[1])/60)} 分钟 / 最长 ${m[2]} 分钟`};
  if(/INPUT_FILES_SET|File selected/.test(text))return{progressDetail:'文件已选择，等待上传确认'};
  if(/Upload confirmed/.test(text))return{progressDetail:'已确认上传，等待千问云端解析'};
  if(/Skip upload/.test(text))return{progressDetail:'复用本任务已有云端记录，不重复上传'};
  if(/EXPORT_SECTION|Export attempt|TRANSCRIPTION_READY_DOM|DOM_PRIMARY go/.test(text))return{progressDetail:'转写已就绪，正在导出原文'};
  if(/DOM_FALLBACK expand|poll_render_ready|rolling harvest/.test(text))return{progressDetail:'核验来源后读取完整转写原文'};
  if(/DOM_SOURCE_VERIFIED|DONE .*_原文/.test(text))return{progressDetail:'原文已保存并核验来源'};
 }
 if(stage==='ai'){
  if(/GEMINI_STAGE/.test(text))return{progressDetail:text.slice(text.indexOf('GEMINI_STAGE')+13).trim()};
  if(/thinking|思考|深度思考/i.test(text))return{progressDetail:'AI 正在思考和组织全文'};
  if(/DEEPSEEK|AI_|HTML|html|生成/.test(text))return{progressDetail:'AI 正在生成或校验完整文章'};
 }
 return null;
}
function formatTaskProgress(task){if(task.progressDetail)return task.progressDetail;if(task.stageKey==='download'&&Number.isFinite(task.stageProgress))return `下载 ${task.stageProgress.toFixed(1)}%`;return task.stage||'等待任务开始';}
module.exports={parseProgressLine,formatTaskProgress};
