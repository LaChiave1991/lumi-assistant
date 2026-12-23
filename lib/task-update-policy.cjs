'use strict';
function compactSnapshot(snapshot={}){
 const compact=task=>{
  if(!task)return null;
  const {logs,...summary}=task;
  return {...summary,logCount:Math.max(Number(task.logCount)||0,Array.isArray(logs)?logs.length:0)};
 };
 const tasks=(snapshot.tasks||[]).map(compact),byId=new Map(tasks.map(t=>[t.id||t.taskId,t]));
 const item=t=>t?(byId.get(t.id||t.taskId)||compact(t)):null;
 return {...snapshot,tasks,active:(snapshot.active||[]).map(item),current:item(snapshot.current),history:(snapshot.history||[]).map(item)};
}
function createUpdateCoalescer(send,{delayMs=200}={}){
 let timer=null,latest,closed=false;
 function tick(){timer=null;if(closed)return;if(latest){const value=latest;latest=undefined;send(value);timer=setTimeout(tick,delayMs);timer.unref?.();}}
 return{push(value){if(closed)return;if(timer){latest=value;return;}send(value);timer=setTimeout(tick,delayMs);timer.unref?.();},close(){closed=true;clearTimeout(timer);timer=null;latest=undefined;}};
}
module.exports={compactSnapshot,createUpdateCoalescer};
