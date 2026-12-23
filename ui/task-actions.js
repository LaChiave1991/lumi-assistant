(() => {
 'use strict';const $=s=>document.querySelector(s),dialog=$('#taskActionDialog');let selected=null,busy=false,returnFocus=null;
 function close(){dialog.close();selected=null;if(returnFocus?.isConnected)returnFocus.focus();else $('#taskSearch')?.focus();}
 function open(kind,id,trigger){
  const task=latestTasks.tasks.find(t=>taskKey(t)===id);if(!task)return;
  selected={kind,id};returnFocus=trigger.closest('.task-more')?.querySelector('summary')||trigger;
  $('#taskActionTitle').textContent=kind==='delete'?'删除任务记录？':'重新执行 AI？';
  $('#taskActionSubject').textContent=taskView.taskTitle(task);
  $('#taskActionHint').textContent=kind==='delete'?'仅从任务中心移除这条记录。已生成的音频、原文和文章文件全部保留，不会删除磁盘文件。':'使用本任务已有原文或视频，以及当前对应 AI 提示词创建新任务，生成到新的输出目录。不重新下载或转写，旧任务和旧文章全部保留。';
  $('#taskActionConfirm').textContent=kind==='delete'?'删除记录':'创建 AI 新任务';$('#taskActionError').hidden=true;
  for(const node of document.querySelectorAll('.task-more[open]'))node.open=false;
  dialog.showModal();$('#taskActionCancel').focus();
 }
 document.addEventListener('click',event=>{
  const remove=event.target.closest('.task-delete'),rerun=event.target.closest('.task-rerun-ai');
  const button=remove||rerun;if(button&&!button.disabled)open(remove?'delete':'rerun-ai',button.dataset.task,button);
  else if(!event.target.closest('.task-more'))for(const node of document.querySelectorAll('.task-more[open]'))node.open=false;
 });
 $('#taskActionCancel').addEventListener('click',()=>{if(!busy)close();});
 dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();else selected=null;});
 $('#taskActionConfirm').addEventListener('click',async()=>{
  if(busy||!selected)return;busy=true;const action=selected;
  $('#taskActionConfirm').disabled=true;$('#taskActionCancel').disabled=true;$('#taskActionConfirm').setAttribute('aria-busy','true');
  try{
   if(action.kind==='delete'){
    await api().deleteTask({taskId:action.id});
    await refreshTasks();
    taskLogs.delete(action.id);loadedTaskLogs.delete(action.id);taskLogVersions.delete(action.id);
    window.LumiUX?.showSubmission('任务记录已删除，磁盘文件全部保留。',false);close();
   }else{
    const result=await runTask(()=>api().rerunAi({taskId:action.id,config:collectConfig(),requestId:currentSubmissionRequestId}),{taskId:action.id,source:'rerun-ai'});
    if(result){window.LumiUX?.showSubmission('已创建 AI 新任务，原任务和旧文件全部保留。',false);close();}
    else if(window.LumiSubmission?.pending()){close();}
    else{$('#taskActionError').textContent='未创建 AI 任务，请检查可用原文、视频或设置；原任务和文件未改动。';$('#taskActionError').hidden=false;}
   }
  }catch(error){$('#taskActionError').textContent=error?.message||String(error);$('#taskActionError').hidden=false;}
  finally{busy=false;$('#taskActionConfirm').disabled=false;$('#taskActionCancel').disabled=false;$('#taskActionConfirm').setAttribute('aria-busy','false');}
 });
})();
