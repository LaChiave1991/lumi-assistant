(function(root,factory){const value=factory();if(typeof module==='object'&&module.exports)module.exports=value;else root.LumiInteraction=value;})(typeof window!=='undefined'?window:globalThis,()=>{
 function filterTasks(tasks,filter='all',query=''){const q=String(query).trim().toLocaleLowerCase();return tasks.filter(t=>(filter==='all'||(filter==='active'?['queued','running','pending'].includes(t.status):t.status===filter))&&(!q||String(t.title||'').toLocaleLowerCase().includes(q)||String(t.author||t.sourceInfo?.author||'').toLocaleLowerCase().includes(q)||String(t.taskNumber||'')===q));}
 function recoveryHint(task){const labels={metadata:'原标题',download:'下载',transcribe:'转写',ai:'AI 文章'};const done=(task.completedStages||[]).map(s=>labels[s]).filter(Boolean);return done.length?`保留已完成阶段：${done.join('、')}；继续未完成步骤。重试时会检查已有产物。`:'从未完成步骤继续，已有文件保留。';}
 function createActionGate(){const pending=new Set();return{has:key=>pending.has(key),async run(key,fn){if(pending.has(key))return null;pending.add(key);try{return await fn();}finally{pending.delete(key);}}};}
 return{filterTasks,recoveryHint,createActionGate};
});
