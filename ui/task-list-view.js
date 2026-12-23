(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LumiTaskList=api;})(typeof window!=='undefined'?window:globalThis,function(){
 'use strict';
 function createScheduler(render,{setTimer=setTimeout,delayMs=200}={}){
  let scheduled=false,latest;
  return value=>{latest=value;if(scheduled)return;scheduled=true;setTimer(()=>{scheduled=false;render(latest);},delayMs);};
 }
 function patchNode(old,node){
  if(old.nodeType!==node.nodeType||old.nodeName!==node.nodeName){old.replaceWith(node);return;}
  if(old.nodeType!==1){if(old.nodeValue!==node.nodeValue)old.nodeValue=node.nodeValue;return;}
  // Log contents have their own lazy updater; never clear them on progress events.
  if(old.classList.contains('task-log-list'))return;
  for(const attribute of [...old.attributes])if(!node.hasAttribute(attribute.name)&&!(old.tagName==='DETAILS'&&attribute.name==='open'))old.removeAttribute(attribute.name);
  for(const attribute of [...node.attributes])if(old.getAttribute(attribute.name)!==attribute.value)old.setAttribute(attribute.name,attribute.value);
  const before=[...old.childNodes],after=[...node.childNodes],remaining=new Set(before);
  const key=n=>n.nodeType===1?n.nodeName+'|'+(n.getAttribute('data-path')||n.className||''):n.nodeName;
  for(let i=0;i<after.length;i++){
   const candidate=before.find(n=>remaining.has(n)&&key(n)===key(after[i]));
   const child=candidate||after[i];
   if(candidate){remaining.delete(candidate);patchNode(candidate,after[i]);}
   if(old.childNodes[i]!==child)old.insertBefore(child,old.childNodes[i]||null);
  }
  for(const child of remaining)child.remove();
 }
 function createKeyedList({container,renderCard,keyOf,emptyHtml}){
  const entries=new Map();let renders=0,changed=0;
  function make(html){const t=container.ownerDocument.createElement('template');t.innerHTML=html;return t.content.firstElementChild;}
  return{render(tasks){
   renders++;const wanted=new Set();let position=0;
   if(!tasks.length){if(!container.querySelector('.empty-card'))container.innerHTML=emptyHtml();return;}
   container.querySelector('.empty-card')?.remove();
   for(const task of tasks){const key=keyOf(task);wanted.add(key);const html=renderCard(task);let entry=entries.get(key);
    if(!entry){entry={node:make(html),html};entries.set(key,entry);changed++;}
    else if(entry.html!==html){patchNode(entry.node,make(html));entry.html=html;changed++;}
    if(container.children[position]!==entry.node)container.insertBefore(entry.node,container.children[position]||null);
    position++;
   }
   for(const node of [...container.children])if(!wanted.has(node.dataset.taskId))node.remove();
  },prune(keys){const keep=new Set(keys);for(const [key,entry]of entries)if(!keep.has(key)){entry.node.remove();entries.delete(key);}},stats:()=>({renders,changed,cached:entries.size})};
 }
 return{createScheduler,createKeyedList};
});
