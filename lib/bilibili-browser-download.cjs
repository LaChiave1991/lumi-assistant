'use strict';
const fs=require('node:fs');
const path=require('node:path');

async function downloadBiliAudio(url,downloadDir,output,run,options={}) {
  const parsed=new URL(url),match=parsed.pathname.match(/^\/video\/(BV[A-Za-z0-9]{10})(?:\/|$)/);
  if(!/(^|\.)bilibili\.com$/i.test(parsed.hostname)||!match)throw Error('该 B 站链接无法使用浏览器备用下载。');
  const work=fs.mkdtempSync(path.join(downloadDir,'bili-browser-'));
  const config=path.join(work,'config','yt-dlp'),media=path.join(work,'media');
  fs.mkdirSync(config,{recursive:true});fs.mkdirSync(media);
  fs.writeFileSync(path.join(config,'config'),'--http-chunk-size 10M\n--socket-timeout 30\n--retries 5\n--no-update\n','utf8');
  const main=options.opencliMain||path.join(process.env.APPDATA||'','npm','node_modules','@jackwener','opencli','dist','src','main.js');
  const args=[main,'bilibili','download',match[1],'--quality','480p','--output',media,'-f','json'];
  const part=parsed.searchParams.get('p');if(part)args.push('--page',part);
  await run(options.nodePath||process.execPath,args,{env:{...process.env,XDG_CONFIG_HOME:path.join(work,'config'),OPENCLI_BROWSER_COMMAND_TIMEOUT:'3500'},timeoutMs:60*60*1000});
  const files=fs.readdirSync(media,{withFileTypes:true}).filter(e=>e.isFile()&&/\.mp4$/i.test(e.name)).map(e=>path.join(media,e.name));
  if(files.length!==1||fs.statSync(files[0]).size===0)throw Error('浏览器备用下载未生成完整视频，未将封面当作成功。');
  const probe=await run(options.ffprobePath||'ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type','-of','json',files[0]],{captureStdout:true,logStdout:false});
  let info;try{info=JSON.parse(probe.stdout);}catch{throw Error('浏览器备用下载的媒体校验失败。');}
  if(!(Number(info.format?.duration)>0)||!info.streams?.some(s=>s.codec_type==='audio')||!info.streams?.some(s=>s.codec_type==='video'))throw Error('浏览器备用下载的媒体不包含完整音视频。');
  const audio=path.join(work,'audio.mp3');
  await run(options.ffmpegPath||'ffmpeg',['-v','error','-i',files[0],'-map','0:a:0','-vn','-c:a','libmp3lame','-q:a','0','-n',audio],{});
  if(!fs.existsSync(audio)||!fs.statSync(audio).size)throw Error('浏览器备用下载未生成音频。');
  fs.copyFileSync(audio,output,fs.constants.COPYFILE_EXCL);
}
module.exports={downloadBiliAudio};
