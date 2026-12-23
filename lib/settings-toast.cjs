(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LumiSettingsToast=api;})(typeof window!=='undefined'?window:globalThis,function(){
 'use strict';
 function createSettingsToast({element,setTimer=setTimeout,clearTimer=clearTimeout}){
  let timer=null;
  return{show(message='设置保存成功'){
   if(!element)return;
   if(timer!==null)clearTimer(timer);
   element.textContent=message;element.hidden=false;
   timer=setTimer(()=>{element.hidden=true;timer=null;},2500);
  }};
 }
 async function saveSettings({save,apply,toast}){
  const saved=await save();apply(saved);toast.show();return saved;
 }
 return{createSettingsToast,saveSettings};
});
