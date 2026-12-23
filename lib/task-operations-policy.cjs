'use strict';
const fs=require('node:fs');
const {isVideoTask}=require('./video-policy.cjs');
const {hashFile,proofPath,proofIdentity,verifyTranscriptProof}=require('./transcript-provenance.cjs');
function originalPathFor(task){
 if(task.artifacts?.originalPath)return task.artifacts.originalPath;
 if(task.kind==='markdown')return task.input;
 const originals=(task.outputs||[]).filter(p=>typeof p==='string'&&/_原文\.md$/i.test(p));
 return originals.length===1?originals[0]:null;
}
function canRerunAi(task){return !task.deletedAt&&['success','failed','stopped'].includes(task.status)&&!!(isVideoTask(task)?task.artifacts?.mediaPath||(task.kind==='file'?task.input:null):originalPathFor(task));}
function verifiedOriginal(task){
 const file=originalPathFor(task);
 if(!file||!fs.existsSync(file)||!fs.statSync(file).isFile()||!fs.statSync(file).size)throw Error('该任务没有可用原文，不能只重新执行 AI。请先完成原文转写，或选择已有 MD 新建 AI 任务。');
 const hash=hashFile(file);
 if(task.kind!=='markdown'){
  const stem=task.sourceInfo?.internalStem||'task_'+String(task.id).replace(/[^A-Za-z0-9_-]/g,'_');let proof;
  try{proof=JSON.parse(fs.readFileSync(proofPath(file),'utf8'));}catch{}
  if(!proofIdentity(proof,stem)||!['native-export','dom-record'].includes(proof.method)||proof.documentHash!==hash)throw Error('原文来源或内容校验失败，未重新执行 AI。可手动选择确认过的 MD 新建 AI 任务。');
  const media=task.artifacts?.mediaPath||(task.kind==='file'?task.input:null);
  if(media&&fs.existsSync(media)&&!verifyTranscriptProof(file,{stem,mediaPath:media}))throw Error('原文与该任务媒体来源不匹配，未重新执行 AI。');
 }
 return{file,hash};
}
module.exports={originalPathFor,canRerunAi,verifiedOriginal};
