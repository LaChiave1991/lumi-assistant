const test=require('node:test'),assert=require('node:assert/strict');
const {resolveSource}=require('../lib/source-metadata.cjs');
const info={title:'作者原标题：不是 AI 标题',owner:{name:'作者'},pages:[{page:1,cid:11},{page:2,cid:22}]};
const json=async()=>({code:0,data:info});
function response(status,location){return{status,ok:status>=200&&status<300,headers:{get:()=>location},body:{cancel:async()=>{}}};}
const noYtdlp=async()=>{throw Error('yt-dlp must not handle Bili short-link metadata');};
test('B23 expands into native Bilibili metadata without requiring video formats',async()=>{
 const r=await resolveSource('https://b23.tv/short',{fetchResponse:async()=>response(302,'https://www.bilibili.com/video/BV19FWw6WEMg?p=2&share_session_id=private'),fetchJson:json,runProcess:noYtdlp});
 assert.equal(r.title,info.title);assert.equal(r.sourceInfo.platform,'bilibili');assert.equal(r.sourceInfo.cid,22);assert.equal(r.sourceInfo.internalStem,'BV19FWw6WEMg_p2');assert.ok(!r.sourceInfo.url.includes('share_session_id'));
});
test('B23 relative redirect chains work and an explicit requested part is preserved',async()=>{
 let count=0;const r=await resolveSource('https://b23.tv/short?p=2',{fetchResponse:async()=>response(302,++count===1?'/next':'https://www.bilibili.com/video/BV19FWw6WEMg?p=1'),fetchJson:json,runProcess:noYtdlp});
 assert.equal(count,2);assert.equal(r.sourceInfo.part,2);
});
test('short-link redirect loops fail with bounded attempts',async()=>{
 let count=0;await assert.rejects(resolveSource('https://b23.tv/loop',{fetchResponse:async()=>{count++;return response(302,'/loop');},runProcess:noYtdlp}),/跳转.*上限|redirect/i);assert.ok(count<=5);
});
test('short-link destinations outside Bilibili are rejected before being requested',async()=>{
 let count=0;await assert.rejects(resolveSource('https://b23.tv/short',{fetchResponse:async()=>{count++;return response(302,'https://example.com/video/BV19FWw6WEMg');},runProcess:noYtdlp}),/B站|Bilibili|目标/i);assert.equal(count,1);
});
test('temporary metadata connection errors retry then preserve exact title',async()=>{
 let count=0;const r=await resolveSource('BV19FWw6WEMg',{retrySleep:async()=>{},fetchJson:async()=>{if(++count<3)throw Object.assign(Error('connection reset'),{code:'ECONNRESET'});return json();}});assert.equal(count,3);assert.equal(r.title,info.title);
});
test('permanent Bilibili metadata errors do not retry or fall back to an old title',async()=>{
 let count=0;await assert.rejects(resolveSource('BV19FWw6WEMg',{retrySleep:async()=>{},fetchJson:async()=>{count++;return{code:-404,message:'视频不存在'};}}),/不存在/);assert.equal(count,1);
});
test('transient retries stop after three attempts',async()=>{
 let count=0;await assert.rejects(resolveSource('BV19FWw6WEMg',{retrySleep:async()=>{},fetchJson:async()=>{count++;throw Object.assign(Error('connection reset'),{code:'ECONNRESET'});}}),/connection reset/);assert.equal(count,3);
});
test('aborting during retry does not schedule more requests',async()=>{
 const controller=new AbortController();let count=0;await assert.rejects(resolveSource('BV19FWw6WEMg',{signal:controller.signal,retrySleep:async()=>controller.abort(),fetchJson:async()=>{count++;throw Object.assign(Error('connection reset'),{code:'ECONNRESET'});}}),/abort/i);assert.equal(count,1);
});
test('short links cannot silently replace an invalid requested part with part one',async()=>{
 await assert.rejects(resolveSource('https://b23.tv/short?p=99',{fetchResponse:async()=>response(302,'https://www.bilibili.com/video/BV19FWw6WEMg'),fetchJson:json,runProcess:noYtdlp}),/不存在/);
});

test('temporary HTTP 503 on a short link retries without invoking yt-dlp',async()=>{
 let count=0;const r=await resolveSource('https://b23.tv/short',{retrySleep:async()=>{},fetchResponse:async()=>++count===1?response(503):response(302,'https://www.bilibili.com/video/BV19FWw6WEMg'),fetchJson:json,runProcess:noYtdlp});assert.equal(count,2);assert.equal(r.title,info.title);
});
test('metadata HTTP 429 retries with a hard cap and cancels failed response bodies',async()=>{
 let count=0,cancelled=0;await assert.rejects(resolveSource('BV19FWw6WEMg',{retrySleep:async()=>{},fetchResponse:async()=>{count++;return{status:429,ok:false,body:{cancel:async()=>cancelled++}};}}),/429/);assert.equal(count,3);assert.equal(cancelled,3);
});
test('non-redirect short links fail once with an actionable error',async()=>{
 let count=0;await assert.rejects(resolveSource('https://b23.tv/broken',{fetchResponse:async()=>{count++;return response(200);},runProcess:noYtdlp}),/完整视频链接/);assert.equal(count,1);
});
test('a requested cid on short input is preserved and resolves the matching part',async()=>{
 const r=await resolveSource('https://b23.tv/short?cid=22',{fetchResponse:async()=>response(302,'https://www.bilibili.com/video/BV19FWw6WEMg?p=1'),fetchJson:json,runProcess:noYtdlp});assert.equal(r.sourceInfo.cid,22);assert.equal(r.sourceInfo.part,2);assert.match(r.sourceInfo.url,/p=2/);
});
