'use strict';
const crypto=require('node:crypto');
const cache=new Map();
function isFsBlog(value){try{return /^(?:www\.)?fs\.blog$/i.test(new URL(value).hostname);}catch{return false;}}
function decode(value){return String(value||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&#(x[0-9a-f]+|\d+);/ig,(_,n)=>{const code=n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n);return code>0&&code<=0x10ffff?String.fromCodePoint(code):'';}).replace(/&(amp|lt|gt|quot|apos|nbsp|rsquo|lsquo|ndash|mdash);/g,(_,n)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',rsquo:'’',lsquo:'‘',ndash:'–',mdash:'—'}[n]));}
const plain=value=>decode(String(value||'').replace(/<[^>]*>/g,'')).trim();
function attribute(tag,name){const m=String(tag).match(new RegExp('(?:^|\\s)'+name+'\\s*=\\s*(["\'])([\\s\\S]*?)\\1','i'));return m?decode(m[2]):'';}
function tagValue(xml,name){return decode(String(xml).match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'\\s*>','i'))?.[1]||'').trim();}
function httpUrl(value,base){const u=new URL(value,base);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)throw Error('播客来源 URL 无效');return u.href;}
function canonical(value){try{const u=new URL(value);return u.hostname.replace(/^www\./,'').toLowerCase()+decodeURIComponent(u.pathname).replace(/\/+$/,'');}catch{return '';}}
function normalized(value){return plain(value).replace(/\[The Knowledge Project[^\]]*\]/ig,'').replace(/^\s*#\s*\d+\s*[:–—-]?\s*/,'').replace(/\[Outliers\]/ig,'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/&/g,'and').replace(/[^\p{L}\p{N}]/gu,'');}
function duration(value){const text=plain(value);if(/^\d+(?:\.\d+)?$/.test(text))return Number(text);if(/^\d+(?::\d{1,2}){1,2}$/.test(text))return text.split(':').reduce((a,v)=>a*60+Number(v),0);return 0;}
async function documentText(url,options={}){
 options.signal?.throwIfAborted();
 if(options.fetchText)return options.fetchText(url,{signal:options.signal});
 for(let attempt=0;attempt<3;attempt++){
  const deadline=AbortSignal.timeout(options.timeoutMs||45000),signal=options.signal?AbortSignal.any([options.signal,deadline]):deadline;
  try{
   const r=await (options.fetchResponse||fetch)(url,{signal,headers:{'User-Agent':'Mozilla/5.0','Accept':'text/html,application/rss+xml,application/xml;q=0.9'}});
   if(!r.ok){await r.body?.cancel().catch(()=>{});throw Object.assign(Error(`播客页面/RSS HTTP ${r.status}`),{retryable:r.status===429||r.status>=500});}
   const chunks=[];let size=0;for await(const chunk of r.body){size+=chunk.length;if(size>16*1024*1024)throw Error('播客页面/RSS 超过 16 MiB 限制');chunks.push(Buffer.from(chunk));}
   return Buffer.concat(chunks).toString('utf8');
  }catch(error){options.signal?.throwIfAborted();if(attempt===2||(!error.retryable&&!error.cause?.code&&!/timeout|fetch failed/i.test(error.message)))throw error;await new Promise(r=>setTimeout(r,300*(attempt+1)));}
 }
}
function pageIdentity(html,url){
 const title=[...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)].map(m=>plain(m[1])).find(Boolean);
 if(!title)throw Error('fs.blog 页面缺少原标题，未选择音频。');
 const episodeNumber=Number(title.match(/(?:Ep\.?\s*#?|Episode\s*#?|#)\s*(\d+)/i)?.[1]||html.match(/\bdata-track\s*=\s*["'](\d+)["']/i)?.[1])||null;
 const tags=[...html.matchAll(/<(?:a|link)\b[^>]*>/gi)].map(m=>m[0]);
 const rssUrls=[...new Set(tags.filter(tag=>{
  const href=attribute(tag,'href');
  return /^https?:\/\//i.test(href)&&(/\/(?:rss|feed)\/?(?:\?|$)|\.(?:xml|rss)(?:\?|$)/i.test(href)||/application\/(?:rss|atom)\+xml/i.test(attribute(tag,'type')));
 }).map(tag=>attribute(tag,'href')))];
 rssUrls.sort((a,b)=>Number(/anchor\.fm|feeds\.|podcast/i.test(b))-Number(/anchor\.fm|feeds\.|podcast/i.test(a)));
 if(!rssUrls.length)throw Error('fs.blog 页面未发现官方播客 RSS；不会下载推荐片段或猜测音频地址。');
 return{title,episodeNumber,url,rssUrls:rssUrls.slice(0,3)};
}
function parseFeed(xml){
 if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('RSS XML 含 DOCTYPE/外部实体声明，停止解析。');
 if(!/<rss\b/i.test(xml))throw Error('来源不是播客 RSS。');
 return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi)].map(m=>{
  const text=m[1],enclosure=text.match(/<enclosure\b[^>]*>/i)?.[0]||'',title=plain(tagValue(text,'title'));
  return{title,link:plain(tagValue(text,'link')),guid:plain(tagValue(text,'guid')),episodeNumber:Number(tagValue(text,'itunes:episode')||title.match(/^\s*#\s*(\d+)/)?.[1])||null,episodeType:plain(tagValue(text,'itunes:episodeType')).toLowerCase(),duration:duration(tagValue(text,'itunes:duration')),mediaUrl:attribute(enclosure,'url'),bytes:Number(attribute(enclosure,'length'))||0,type:attribute(enclosure,'type')};
 });
}
function matchEpisode(page,items){
 let matches=items.filter(i=>i.link&&canonical(i.link)===canonical(page.url));
 if(!matches.length)matches=items.filter(i=>normalized(i.title)===normalized(page.title)&&(!page.episodeNumber||i.episodeNumber===page.episodeNumber));
 if(matches.length!==1)throw Error(matches.length?'播客 RSS 匹配到多个候选，无法唯一确认整集，未下载。':'官方 RSS 中未匹配到此页面整集，未下载推荐或试听内容。');
 const item=matches[0];
 if(item.episodeType==='trailer')throw Error('RSS 项是预告，不作为完整节目下载。');
 if(!item.mediaUrl||(!/^audio\//i.test(item.type)&&!/\.(mp3|m4a|aac|ogg)(?:\?|$)/i.test(item.mediaUrl)))throw Error('RSS 未提供可确认的完整音频 enclosure。');
 return item;
}
function mediaRoutes(value){
 const original=httpUrl(value);const u=new URL(original);
 if(/^(?:pdst\.fm|pscrb\.fm)$/i.test(u.hostname)){
  const m=u.pathname.match(/\/(traffic\.megaphone\.fm\/[^?#]+)$/i);
  if(m)return{mediaUrl:'https://'+m[1]+u.search,backupUrls:[original]};
 }
 return{mediaUrl:original,backupUrls:[]};
}
async function resolveFsBlog(url,options={}){
 if(!isFsBlog(url))throw Error('不是 fs.blog 网站链接。');
 const page=pageIdentity(await documentText(url,options),url);let last;
 for(const rssUrl of page.rssUrls){
  try{
   const cached=!options.fetchText&&!options.fetchResponse&&cache.get(rssUrl);
   const xml=cached&&cached.expires>Date.now()?cached.xml:await documentText(httpUrl(rssUrl),options);
   const item=matchEpisode(page,parseFeed(xml));
   if(!options.fetchText&&!options.fetchResponse){if(cache.size>=4)cache.delete(cache.keys().next().value);cache.set(rssUrl,{xml,expires:Date.now()+5*60000});}
   const {safeTitle}=require('./source-metadata.cjs');const id=item.guid||item.mediaUrl;
   return{title:page.title,sourceInfo:{platform:'fsblog',rawTitle:page.title,safeTitle:safeTitle(page.title),url,rssUrl,rssTitle:item.title,guid:item.guid,episodeNumber:item.episodeNumber||page.episodeNumber,expectedDurationSeconds:item.duration,enclosureBytes:item.bytes,enclosureType:item.type,enclosureUrl:item.mediaUrl,...mediaRoutes(item.mediaUrl),internalStem:'fsblog_'+crypto.createHash('sha256').update(id).digest('hex').slice(0,16)}};
  }catch(error){options.signal?.throwIfAborted();last=error;}
 }
 throw last||Error('未解析到官方完整音频。');
}
module.exports={isFsBlog,resolveFsBlog,pageIdentity,parseFeed,matchEpisode,mediaRoutes,duration};
