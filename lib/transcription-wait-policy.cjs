'use strict';
function waitMinutes(value) {const n=Number(value);return Number.isFinite(n)&&n>=5&&n<=180?Math.ceil(n):60;}
function recordState(text) {
 const lines=String(text||'').split(/\r?\n/).slice(1,5).map(s=>s.trim());
 const failed=lines.find(s=>/^(解析|转写|处理|上传)失败(?:$|[：:，,。 ])/.test(s));
 if(failed)return{kind:'failed',label:failed};
 const pending=lines.find(s=>/^(解析中|转写中|处理中|上传中|排队中|等待转写|生成中|正在转写)(?:\s+\d+(?:\.\d+)?%)?$/.test(s));
 if(pending){const percent=lines[lines.indexOf(pending)+1];return{kind:'pending',label:pending+(/^\d+(?:\.\d+)?%$/.test(percent||'')?' '+percent:'')};}
 const duration=String(text||'').split(/\r?\n/).map(s=>s.trim()).find(s=>/^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(s)&&/[1-9]/.test(s));
 return duration?{kind:'ready',label:'转写完成，等待导出'}:{kind:'unknown',label:'等待可导出状态'};
}
module.exports={waitMinutes,recordState};
