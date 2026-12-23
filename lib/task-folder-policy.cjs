'use strict';
const fs=require('node:fs'),path=require('node:path');
const {safeTitle}=require('./source-metadata.cjs');
function formatStartTime(startedAt){
 if(typeof startedAt!=='string'||!startedAt.trim()||Number.isNaN(new Date(startedAt).getTime()))throw Error('任务开始时间无效，未创建成品目录。');
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(startedAt)).map(p=>[p.type,p.value]));
 return `${parts.year}-${parts.month}-${parts.day}_${parts.hour}-${parts.minute}-${parts.second}`;
}
function folderName(title,startedAt,outputRoot){
 const root=path.resolve(outputRoot),time=formatStartTime(startedAt);
 // Leave room for collision suffixes and existing work/file path protections.
 const budget=Math.min(80,180-root.length-1-time.length-1-6);
 if(budget<2)throw Error('Windows 输出目录路径过长，请选择更短的输出目录。');
 if(typeof title!=='string'||!title.trim())throw Error('未获取作者原标题，未创建成品目录。');
 const name=safeTitle(title.trim(),budget);
 if(!name)throw Error('原标题无法作为目录名，请选择更短的输出目录。');
 return name+'_'+time;
}
function allocateTaskFolder(outputRoot,title,startedAt){
 const root=path.resolve(outputRoot),base=folderName(title,startedAt,root);fs.mkdirSync(root,{recursive:true});
 for(let n=1;n<=10000;n++){
  const target=path.join(root,base+(n===1?'':'_'+n));
  if(path.dirname(target)!==root)throw Error('拒绝创建输出根目录之外的任务目录。');
  try{fs.mkdirSync(target);return target;}catch(error){if(error.code!=='EEXIST')throw error;}
 }
 throw Error('同名任务目录过多，请更换输出目录后再试。');
}
module.exports={formatStartTime,folderName,allocateTaskFolder};
