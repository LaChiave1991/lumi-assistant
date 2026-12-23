(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.LumiVideo=factory();})(typeof window!=='undefined'?window:globalThis,()=>{
 'use strict';
 const VIDEO_PROMPT='请完整分析所附视频，结合画面、人物动作、屏幕文字和声音，按时间顺序提炼主题、关键观点、证据与结论，标注重要时间点。区分可观察事实与推断；无法辨认的内容请明确说明，不编造。用中文输出结构清晰的完整 HTML5 分析报告，不输出 Markdown 围栏。';
 const isVideoTask=task=>['download-video-ai','video-ai'].includes(task.type);
 const isVideoFile=file=>/\.(mp4|mkv|webm|mov|m4v|avi|wmv|mpeg|mpg|3gp|flv)$/i.test(String(file));
 function videoOptions(c={}){
  const format=c.videoFormat||'mp4',height=Number(c.videoResolution??0),fps=Number(c.videoFps??0),bitrate=Number(c.videoBitrateMbps??0);
  if(!['mp4','mkv','webm'].includes(format)||![0,480,720,1080,1440,2160].includes(height)||![0,24,25,30,50,60].includes(fps)||!Number.isFinite(bitrate)||!(bitrate===0||(bitrate>=0.1&&bitrate<=100)))throw Error('视频设置无效：检查格式、最高分辨率、最高帧率和目标码率（0 自动，0.1–100 Mbps）。');
  return{format,height,fps,bitrate};
 }
 return{VIDEO_PROMPT,isVideoTask,isVideoFile,videoOptions};
});
