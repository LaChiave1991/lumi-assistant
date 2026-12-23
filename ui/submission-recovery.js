(() => {
 'use strict';
 const key='lumi-v47-pending-submission';
 let pending=null,storageBlocked=false,ready=false,phase='idle',timer=null,checking=false,attempt=0;
 try{const raw=JSON.parse(localStorage.getItem(key)||'null');if(raw&&/^[A-Za-z0-9_-]{1,80}$/.test(raw.requestId||'')){pending=raw;phase='recovering';}}catch{}
 const node=id=>document.querySelector(id);
 function show(){node('#submissionRecovery').hidden=!(pending&&phase==='recovering');window.LumiUX?.submissionBusy(!!pending||storageBlocked||!ready);}
 function stopTimer(){clearTimeout(timer);timer=null;}
 function schedule(){stopTimer();if(pending&&ready&&!storageBlocked&&phase==='recovering')timer=setTimeout(()=>{timer=null;void verify();},Math.min(15000,3000*2**Math.min(attempt++,3)));}
 function clear(){stopTimer();pending=null;phase='idle';attempt=0;try{localStorage.removeItem(key);}catch{}show();}
 function begin(){
  if(storageBlocked)throw Error('[LUMI-STATE-CORRUPT] 设置记录需要恢复，未发送任务。');
  if(!ready)throw Error('[LUMI-SERVICE-STARTING] 设置尚未就绪，未发送任务。');
  if(pending)throw Error('[LUMI-REQUEST-UNCERTAIN] 上次提交正在自动核对，请等待；无需手动确认。');
  const requestId=crypto.randomUUID();pending={requestId,createdAt:Date.now()};phase='sending';
  try{localStorage.setItem(key,JSON.stringify(pending));}catch{pending=null;phase='idle';throw Error('[LUMI-REQUEST-STORE] 无法保存提交编号，未发送任务。请检查应用存储。');}
  show();return requestId;
 }
 async function verify(){
  if(!pending||!ready||storageBlocked||checking||phase!=='recovering')return;
  stopTimer();checking=true;const requestId=pending.requestId;
  try{
   const receipt=await api().verifySubmission({requestId});
   if(pending?.requestId!==requestId)return;
   if(receipt?.status==='accepted'){
    clear();window.LumiUX?.showSubmission(`已自动确认接收 ${(receipt.taskIds||[]).length} 个任务。无需重复提交。`,false);
    try{await refreshTasks();}catch{}return;
   }
   if(receipt?.status==='not-accepted'&&receipt.definitive===true){
    clear();window.LumiUX?.showSubmission('上次请求未进入队列，已恢复提交按钮；需要时点击开始。未自动重发。',false);return;
   }
   node('#submissionRecoveryText').textContent='正在后台自动核对提交结果，无需手动确认；不会重复发送任务。';
  }catch{
   if(pending?.requestId!==requestId)return;
   node('#submissionRecoveryText').textContent='任务服务暂不可用，正在自动恢复连接；无需手动确认，未重复发送。';
  }finally{checking=false;show();schedule();}
 }
 function recover(){if(!pending)return;phase='recovering';show();void verify();}
 window.addEventListener('DOMContentLoaded',show);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&phase==='recovering')void verify();});
 window.LumiSubmission={begin,clear,verify,recover,pending:()=>pending,blocked:()=>storageBlocked||!ready,ready:()=>{ready=true;show();if(pending&&phase==='recovering')void verify();},lockStorage:()=>{storageBlocked=true;stopTimer();show();},show};
})();
