'use strict';
const fs=require('node:fs'),{randomUUID}=require('node:crypto');
function validate(state){
 if(Array.isArray(state?.tasks)&&state.tasks.some(t=>t?.deletedAt!==undefined&&(typeof t.deletedAt!=='string'||!['success','failed','stopped'].includes(t.status)||!Number.isFinite(Date.parse(t.deletedAt)))))throw Error('Invalid deleted task state');
 if(!state||!Array.isArray(state.tasks)||state.tasks.some(t=>!t||typeof t.id!=='string'||!['queued','running','success','failed','stopped'].includes(t.status)||['completedStages','outputs','logs'].some(k=>t[k]!==undefined&&!Array.isArray(t[k]))))throw Error('Invalid queue state');
 if(state.receipts!==undefined){const seen=new Set(),ids=new Set(state.tasks.map(t=>t.id));if(!Array.isArray(state.receipts))throw Error('Invalid receipts');for(const r of state.receipts){if(!r||typeof r.requestId!=='string'||!r.requestId||seen.has(r.requestId)||!Array.isArray(r.taskIds)||!r.taskIds.length||r.taskIds.some(id=>!ids.has(id))||!/^[a-f0-9]{64}$/.test(r.fingerprint||''))throw Error('Invalid receipts');seen.add(r.requestId);}}
 return state;
}
function parse(file){return validate(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')));}
function readQueueState(file){
 if(!fs.existsSync(file)&&!fs.existsSync(file+'.bak'))return{state:{version:2,tasks:[]}};
 try{return{state:parse(file)};}catch{}
 let state;try{state=parse(file+'.bak');}catch{throw Error('任务队列记录损坏，未删除任何历史文件：'+file+'。没有可验证的备份，请从备份恢复后再启动。');}
 let preservedPath;
 if(fs.existsSync(file)){preservedPath=file+'.corrupt-'+randomUUID();fs.copyFileSync(file,preservedPath);}
 return{state,preservedPath,notice:'任务队列主记录无法读取，已使用验证通过的备份恢复；损坏原件已保留。'};
}
function atomicWrite(file,text){
 const temp=file+'.tmp',fd=fs.openSync(temp,'w');try{fs.writeFileSync(fd,text,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 for(let attempt=0;;attempt++)try{fs.renameSync(temp,file);break;}catch(error){if(attempt>=3||!['EPERM','EBUSY','EACCES'].includes(error.code))throw error;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);}
}
function writeQueueState(file,state){
 validate(state);const text=JSON.stringify(state,null,2);atomicWrite(file,text);
 try{atomicWrite(file+'.bak',text);return{backupOk:true};}catch(error){return{backupOk:false,notice:'任务记录已保存，但备份写入失败：'+String(error.code||'IO error')+'。请检查磁盘空间与文件占用。'};}
}
module.exports={readQueueState,writeQueueState};
