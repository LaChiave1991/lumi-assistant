(() => {
 'use strict';
 const tabs=[...document.querySelectorAll('[data-settings-tab]')];
 function select(name,{focus=false}={}){
  for(const tab of tabs){const active=tab.dataset.settingsTab===name;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;document.getElementById(tab.getAttribute('aria-controls')).hidden=!active;if(active&&focus)tab.focus();}
 }
 function revealField(field){
  if(!field)return;const group=field.closest('.settings-group');
  if(group){if(typeof activePanel==='function')activePanel('settings');select(group.id.replace('settings-',''));}
  field.focus({preventScroll:true});field.scrollIntoView({block:'center',behavior:'auto'});
 }
 function feedback(text,error=false){const box=document.getElementById('settingsFeedback');box.textContent=text||'';box.hidden=!text;box.classList.toggle('error',error);}
 for(const tab of tabs){tab.addEventListener('click',()=>select(tab.dataset.settingsTab));tab.addEventListener('keydown',event=>{
  let index=tabs.indexOf(tab);if(event.key==='ArrowRight')index=(index+1)%tabs.length;else if(event.key==='ArrowLeft')index=(index+tabs.length-1)%tabs.length;else if(event.key==='Home')index=0;else if(event.key==='End')index=tabs.length-1;else return;
  event.preventDefault();select(tabs[index].dataset.settingsTab,{focus:true});
 });}
 window.LumiSettingsUI={select,revealField,feedback};
})();
