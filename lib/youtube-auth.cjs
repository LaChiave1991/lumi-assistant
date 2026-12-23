'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

async function withYouTubeCookies(args,configDir,run) {
  let url;
  try { url=new URL(args.at(-1)); } catch { return run(args); }
  if(!['http:','https:'].includes(url.protocol)||!/(^|\.)youtube\.com$|^youtu\.be$/i.test(url.hostname))return run(args);
  args=['--js-runtimes','node:'+process.execPath,...args];
  const dir=configDir||process.env.LUMI_V3_CONFIG_DIR||process.env.LUMI_V2_CONFIG_DIR||path.join(process.env.APPDATA||os.homedir(),'QianwenWebViewV2');
  let data;
  try { data=fs.readFileSync(path.join(dir,'youtube.cookies.txt'),'utf8'); }
  catch(error) { if(error.code==='ENOENT')return run(args); throw Error('YouTube 登录文件不可读，请检查文件权限。'); }
  const rows=data.replace(/^\uFEFF/,'').split(/\r?\n/).filter(line=>line.trim()&&(!line.startsWith('#')||line.startsWith('#HttpOnly_')));
  if(!/^\uFEFF?# (?:Netscape )?HTTP Cookie File\r?\n/.test(data)||!rows.length||rows.some(line=>{
    const fields=line.replace(/^#HttpOnly_/,'').split('\t');
    return fields.length!==7||!/(^|\.)youtube\.com$/i.test(fields[0]);
  }))throw Error('YouTube 登录文件格式不正确：请提供仅包含 YouTube 域名的 Netscape Cookie 文件。');
  // yt-dlp may save its jar on exit; concurrent jobs must not rewrite the source.
  const temp=fs.mkdtempSync(path.join(dir,'.youtube-run-'));
  const file=path.join(temp,'cookies.txt');
  try {
    fs.writeFileSync(file,data.replace(/^\uFEFF/,''),{mode:0o600,flag:'wx'});
    return await run(['--cookies',file,...args]);
  } finally {
    try { fs.rmSync(file,{force:true}); } finally { fs.rmdirSync(temp); }
  }
}
module.exports={withYouTubeCookies};
