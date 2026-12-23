'use strict';
// Official Gemini API / Google AI Studio model IDs as of 2026-12-02.
// Source: https://ai.google.dev/gemini-api/docs/models and deprecations page.
// Only text/reasoning models suitable for Lumi's AI Studio article/video flow.
const GEMINI_MODELS=[
 {id:'gemini-4-carbon',label:'Gemini 4 Carbon',group:'Gemini 4',thinking:['low','medium','high'],blurb:'当前最强推理，适合复杂长文与多模态分析'},
 {id:'gemini-4-neon',label:'Gemini 4 Neon',group:'Gemini 4',thinking:['low','medium','high'],blurb:'前沿智能，兼顾速度与复杂任务'},
 {id:'gemini-4-hydrogen',label:'Gemini 4 Hydrogen',group:'Gemini 4',thinking:['low','medium','high'],blurb:'日常写作与代理工作流，速度优先'},
 {id:'gemini-4-argon',label:'Gemini 4 Argon',group:'Gemini 4',thinking:['low','medium','high'],blurb:'高效推理，相对 Carbon 更省时省 token'},
 {id:'gemini-3.8-flash',label:'Gemini 3.8 Flash',group:'Gemini 3',thinking:['minimal','low','medium','high'],blurb:'上一代 Flash，适合代理与企业工作流'},
 {id:'gemini-3.6-flash',label:'Gemini 3.6 Flash',group:'Gemini 3',thinking:['minimal','low','medium','high'],blurb:'平衡速度与多模态日常任务'},
 {id:'gemini-3.5-flash-lite',label:'Gemini 3.5 Flash-Lite',group:'Gemini 3',thinking:['minimal','low','medium','high'],blurb:'高吞吐、低成本'},
 {id:'gemini-3.1-pro-preview',label:'Gemini 3.1 Pro（预览）',group:'Gemini 3',thinking:['low','medium','high'],blurb:'复杂推理与知识工作（预览）'},
 {id:'gemini-3.1-flash-lite',label:'Gemini 3.1 Flash-Lite',group:'Gemini 3',thinking:['minimal','low','medium','high'],blurb:'低成本快响应'}
];
const LEGACY_DEFAULT_MODEL='gemini-3.8-flash';
const LATEST_DEFAULT_MODEL='gemini-4-carbon';
const MODEL_IDS=GEMINI_MODELS.map(model=>model.id);

function findGeminiModel(value){
 const id=String(value||'').trim().toLowerCase();
 return GEMINI_MODELS.find(model=>model.id===id)||null;
}

function resolveGeminiModel(value,{missingUsesLegacy=true}={}){
 if(value==null||String(value).trim()==='')return missingUsesLegacy?LEGACY_DEFAULT_MODEL:LATEST_DEFAULT_MODEL;
 const model=findGeminiModel(value);
 if(!model)throw Error('不支持的 Gemini 模型：'+String(value).slice(0,80)+'。请在设置中选择列表内的官方模型。');
 return model.id;
}

function thinkingLevelsFor(modelId){
 return (findGeminiModel(modelId)||findGeminiModel(LEGACY_DEFAULT_MODEL)).thinking.slice();
}

function assertThinkingSupported(modelId,level){
 const allowed=thinkingLevelsFor(modelId);
 if(!allowed.includes(String(level||'').trim().toLowerCase())){
  throw Error((findGeminiModel(modelId)?.label||modelId)+' 不支持 Thinking Level '+String(level)+'。可选：'+allowed.join(' / ')+'。');
 }
}

function modelOptionSelectors(modelId){
 const id=resolveGeminiModel(modelId);
 return [
  `[id="model-carousel-row-models/${id}"]`,
  `[id="model-carousel-row-models/${id}-exp"]`,
  `[id*="model-carousel-row-models/${id}"]`
 ];
}

module.exports={
 GEMINI_MODELS,MODEL_IDS,LEGACY_DEFAULT_MODEL,LATEST_DEFAULT_MODEL,
 findGeminiModel,resolveGeminiModel,thinkingLevelsFor,assertThinkingSupported,modelOptionSelectors
};
