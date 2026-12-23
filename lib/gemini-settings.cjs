'use strict';
const {thinkingLevelsFor,resolveGeminiModel,assertThinkingSupported}=require('./gemini-models.cjs');
const THINKING_LEVELS=['minimal','low','medium','high'];
function normalizeThinkingLevel(value='high'){
 const level=String(value??'high').trim().toLowerCase();
 if(!THINKING_LEVELS.includes(level))throw Error('Gemini Thinking Level 仅支持 Minimal / Low / Medium / High。');
 return level[0].toUpperCase()+level.slice(1);
}
function normalizeGeminiSelection(modelValue,thinkingValue,{missingModelUsesLegacy=true}={}){
 const model=resolveGeminiModel(modelValue,{missingUsesLegacy:missingModelUsesLegacy});
 const level=normalizeThinkingLevel(thinkingValue);
 assertThinkingSupported(model,level.toLowerCase());
 return {model,thinkingLevel:level};
}
async function visible(locator){try{return await locator.isVisible();}catch{return false;}}
async function waitForSettings(page,{signal,timeoutMs=120000,clock=Date.now,delay=ms=>page.waitForTimeout(ms),log=()=>{},checkError}={}){
 const start=clock();let opened=false,lastOpen=-Infinity,lastLog=-Infinity,state='尚未读取控件';
 while(clock()-start<timeoutMs){
  signal?.throwIfAborted();
  const css=page.locator('ms-model-selector button');
  const semantic=page.getByRole('button',{name:/\bgemini-[a-z0-9.-]+\b/i});
  const level=page.getByRole('combobox',{name:'Thinking Level',exact:true});
  const model=await visible(css)?css:await visible(semantic)?semantic:null;
  const levelReady=await visible(level);
  state='模型控件'+(model?'已出现':'未出现')+'，Thinking Level '+(levelReady?'已出现':'未出现');
  if(model&&levelReady){
   try{return{model:await model.innerText({timeout:2000}),level:await level.innerText({timeout:2000}),modelControl:model,levelControl:level};}
   catch{state='控件正在重新渲染';}
  }
  // Explicit panel toggle only; never click the account/general Settings menu.
  if(!opened||clock()-lastOpen>=10000){
   const opener=page.getByRole('button',{name:/^(?:Open|Show|Expand|Toggle) (?:run|model) settings(?: panel)?$|^(?:打开|展开)(?:运行设置|模型设置)(?:面板)?$/i});
   const panelOpen=opened&&await visible(page.getByRole('button',{name:'Close run settings panel',exact:true}));
   if(!panelOpen&&await visible(opener)){
    let clicked=false;
    try{await opener.click({timeout:3000});clicked=true;}
    catch{
     try{
      if(typeof opener.dispatchEvent==='function'){await opener.dispatchEvent('click');clicked=true;}
      else if(typeof opener.evaluate==='function'){await opener.evaluate(el=>el.click());clicked=true;}
     }catch{}
    }
    if(clicked){opened=true;lastOpen=clock();log('GEMINI_STAGE 已展开运行设置面板');}
    else{state+='，面板开关暂不可点击';}
   }
  }
  if(clock()-lastLog>=10000){lastLog=clock();await checkError?.();log('GEMINI_STAGE 等待运行设置就绪：'+state+'（'+Math.floor((clock()-start)/1000)+' / '+Math.ceil(timeoutMs/1000)+' 秒）');}
  await delay(500);
 }
 signal?.throwIfAborted();
 throw Error('Gemini 运行设置未就绪（已等待 '+Math.ceil(timeoutMs/1000)+' 秒；'+state+'）。请在软件的 Gemini 登录窗口确认页面可用并展开 Run settings；未提交原文，可只重试 AI。');
}
module.exports={waitForSettings,normalizeThinkingLevel,normalizeGeminiSelection,THINKING_LEVELS,thinkingLevelsFor};
