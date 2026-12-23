(() => {
 'use strict';const $=s=>document.querySelector(s);let baseline=new Map(),target=null,returnFocus=null,saving=false,disabledState=new Map();
 const controls=()=>[...document.querySelectorAll('#settings input,#settings select,#settings textarea')];
 const value=e=>e.type==='checkbox'?e.checked:e.value;
 function dirty(){return controls().some(e=>baseline.get(e.id)!==value(e));}
 function markDirty(){const node=$('#settingsDirty');const changed=dirty();node.textContent=changed?'有未保存修改':'已保存';node.classList.toggle('dirty',changed);return changed;}
 function saved(){baseline=new Map(controls().map(e=>[e.id,value(e)]));markDirty();}
 function patchSaved(id){const e=$(id);if(e)baseline.set(e.id,value(e));markDirty();}
 function setSaving(flag){saving=flag;if(flag){disabledState=new Map([...document.querySelectorAll('#settings input,#settings select,#settings textarea,#settings button')].map(e=>[e,e.disabled]));for(const e of disabledState.keys())e.disabled=true;}else{for(const [e,disabled]of disabledState)e.disabled=disabled;disabledState.clear();}for(const id of ['#saveSettings','#leaveSave','#leaveKeep']){const e=$(id);e.disabled=flag;e.setAttribute('aria-busy',String(flag));}$('#saveSettings').textContent=flag?'正在保存…':'保存';}
 function closeDialog(){const d=$('#leaveSettingsDialog');if(d.open)d.close();returnFocus?.focus();}
 function confirmLeave(id){if(id==='settings'||document.body.dataset.page!=='settings'||!dirty())return false;target=id;returnFocus=document.activeElement;$('#leaveError').hidden=true;if(!$('#leaveSettingsDialog').open)$('#leaveSettingsDialog').showModal();return true;}
 $('#leaveStay').addEventListener('click',()=>{if(saving)return;target=null;closeDialog();});
 $('#leaveKeep').addEventListener('click',()=>{if(saving)return;const id=target;target=null;closeDialog();activePanel(id,true);});
 $('#leaveSave').addEventListener('click',async()=>{if(saving)return;const result=await saveCurrentSettings();if(result){const id=target;target=null;closeDialog();activePanel(id,true);}else{$('#leaveError').textContent='保存失败，请检查设置或稍后重试。草稿仍保留。';$('#leaveError').hidden=false;}});
 $('#leaveSettingsDialog').addEventListener('cancel',event=>{if(saving){event.preventDefault();return;}target=null;});
 $('#settings').addEventListener('input',markDirty);$('#settings').addEventListener('change',markDirty);
 const tabs=[...document.querySelectorAll('[data-source]')];
 function source(name,focus=false){for(const tab of tabs){const active=tab.dataset.source===name;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;$('#source-'+tab.dataset.source).hidden=!active;if(active&&focus)tab.focus();}}
 for(const tab of tabs){tab.addEventListener('click',()=>source(tab.dataset.source));tab.addEventListener('keydown',e=>{let n=tabs.indexOf(tab);if(e.key==='ArrowRight')n=(n+1)%tabs.length;else if(e.key==='ArrowLeft')n=(n+tabs.length-1)%tabs.length;else if(e.key==='Home')n=0;else if(e.key==='End')n=tabs.length-1;else return;e.preventDefault();source(tabs[n].dataset.source,true);});}
 let taskSearchTimer=null;
 $('#taskSearch').addEventListener('input',()=>{clearTimeout(taskSearchTimer);taskSearchTimer=setTimeout(()=>renderTasks(latestTasks),110);});$('#taskFilter').addEventListener('change',()=>renderTasks(latestTasks));
 // Backdrop click closes non-blocking dialogs smoothly
 document.addEventListener('click',event=>{const dlg=event.target;if(dlg?.tagName==='DIALOG'&&dlg.open){if(dlg.id==='leaveSettingsDialog'&&saving)return;const r=dlg.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom){if(dlg.id==='leaveSettingsDialog')target=null;dlg.close();}}});
 // Global desktop keyboard shortcuts: Ctrl+1..5 switch views, Ctrl+K focuses search
 document.addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey){
   const keyMap={'1':'create','2':'tasks','3':'monitor','4':'music','5':'settings'};
   if(keyMap[event.key]&&typeof activePanel==='function'){event.preventDefault();activePanel(keyMap[event.key]);return;}
   if(event.key.toLowerCase()==='k'){
    const page=document.body.dataset.page||'';
    const searchMap={tasks:'#taskSearch',monitor:'#monitorVideoSearch',music:'#musicSearch'};
    const el=searchMap[page]?$(searchMap[page]):null;
    if(el){event.preventDefault();el.focus();el.select?.();}
   }
  }
 });
 function filter(tasks){return window.LumiInteraction.filterTasks(tasks,$('#taskFilter').value,$('#taskSearch').value);}
 function showSubmission(text,error=false){for(const id of ['#submissionStatus','#taskSubmissionStatus']){const e=$(id);e.textContent=text;e.hidden=false;e.classList.toggle('error',error);}}
 function submissionBusy(flag){for(const id of ['downloadOnly','downloadAndTranscribe','downloadTranscribeAi','transcribeFiles','transcribeFilesAi','analyzeVideoFiles','summarizeMarkdown']){const b=$('#'+id);b.disabled=flag;b.setAttribute('aria-busy',String(flag));}}
 function retryBusy(id,flag){for(const b of document.querySelectorAll('.retry-task,.retry-ai,.retry-export')){if(b.dataset.task!==id)continue;b.disabled=flag;b.setAttribute('aria-busy',String(flag));if(b.classList.contains('retry-task'))b.textContent=flag?'正在提交重试…':'继续未完成步骤';}}
 window.LumiUX={retryBusy,saved,patchSaved,markDirty,dirty,confirmLeave,setSaving,filter,showSubmission,submissionBusy,source};
})();
