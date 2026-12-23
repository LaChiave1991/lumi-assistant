'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
function normalizedTitle(value){return String(value||'').trim().toLowerCase().replace(/\.(mp3|mp4|wav|m4a|flac|webm|mov|mkv)$/i,'').replace(/[\s\\/:*?"<>|.…·•_\-()[\]（）【】《》,，。!！?？:：;；'“”‘’]/g,'');}
function matchesRecordTitle(title,stem){const expected=normalizedTitle(stem);return !!expected&&normalizedTitle(title)===expected;}
function hashFile(file){const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024),fd=fs.openSync(file,'r');
 try{let size;while((size=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,size));return hash.digest('hex');}finally{fs.closeSync(fd);}}
function proofPath(file){return file+'.lumi-source.json';}
function proofIdentity(proof,stem){
 if(!proof||proof.stem!==stem)return false;
 if(proof.version===1)return matchesRecordTitle(proof.recordTitle,stem);
 const alias=proof.recordStem;
 return proof.version===2&&/^[A-Za-z0-9_-]+$/.test(stem)&&typeof alias==='string'&&alias.startsWith(stem+'_upload_')&&/^[a-f0-9]{12}$/.test(alias.slice(stem.length+8))&&matchesRecordTitle(proof.recordTitle,alias);
}
function writeTranscriptProof(originalPath,{stem,recordStem=stem,mediaPath,recordTitle,method,recordUrl=''}){
 const identity={version:recordStem===stem?1:2,stem,recordTitle,...(recordStem!==stem?{recordStem}:{})};
 if(!proofIdentity(identity,stem))throw Error(`记录来源 identity 不匹配：期望 ${stem}，实际 ${recordTitle}`);
 const fd=fs.openSync(originalPath,'r'),prefix=Buffer.alloc(2048);let size;try{size=fs.readSync(fd,prefix,0,prefix.length,0);}finally{fs.closeSync(fd);}
 const header=prefix.subarray(0,size).toString('utf8').split(/\r?\n/).slice(0,4).join('\n');
 const declared=header.match(/(?:^|\n)\s*#{0,6}\s*(task_[a-z0-9]+(?:_[a-z0-9]+)*)/i)?.[1];
 if(declared&&!matchesRecordTitle(declared,recordStem))throw Error(`导出文件来源 identity 不匹配：${declared} != ${recordStem}`);
 const proof={...identity,recordUrl,method,mediaHash:hashFile(mediaPath),documentHash:hashFile(originalPath)};
 const file=proofPath(originalPath),temp=file+'.'+process.pid+'.part';fs.writeFileSync(temp,JSON.stringify(proof,null,2));fs.renameSync(temp,file);return proof;
}
function verifyTranscriptProof(originalPath,{stem,mediaPath}){try{
 const proof=JSON.parse(fs.readFileSync(proofPath(originalPath),'utf8'));
 return proofIdentity(proof,stem)&&['native-export','dom-record','local-whisper','segmented-merge'].includes(proof.method)
  &&proof.documentHash===hashFile(originalPath)&&proof.mediaHash===hashFile(mediaPath);
 }catch{return false;}}
module.exports={matchesRecordTitle,hashFile,proofPath,proofIdentity,writeTranscriptProof,verifyTranscriptProof};
