'use strict';
const simple={'帮助':'help','示例指令':'examples','任务列表':'list','查看进度':'progress','全部停止':'stopAll','重试上一个任务':'retryLatest','模板列表':'templates'};
function parseCommand(text){text=String(text||'').trim();if(simple[text])return{kind:simple[text]};const tplM=text.match(/^(?:换模板|重做AI|重做)\s+([1-9][0-9]{0,5})(?:\s+(.+))?$/);if(tplM)return{kind:'rerunTemplate',number:tplM[1],templateQuery:String(tplM[2]||'').trim()};const m=text.match(/^(停止任务|重试任务|获取结果)(?:\s+([1-9][0-9]{0,5}))?$/);if(m&&m[2])return{kind:{'停止任务':'stop','重试任务':'retry','获取结果':'results'}[m[1]],number:m[2]};if(/^(停止任务|重试任务|获取结果|换模板|重做AI|重做)(?:\s|$)/.test(text))return{kind:'invalid'};return null;}
const examplesText=[
 'Lumi V5.0 · 全部飞书指令示例',
 '【查询，不会创建任务】\n帮助\n示例指令\n任务列表\n查看进度',
 '【单任务操作】先发送“任务列表”查编号，将下列 12 替换成实际编号。\n停止任务 12：停止这个活动任务，保留文件。\n重试任务 12：仅指定失败任务，从未完成部分继续。\n获取结果 12：发送已就绪文档，不重新生成。\n换模板 12 学习：基于已有原文，切换模板重做 AI（支持：默认 / 学习 / 研报 / 速览，发“模板列表”看全部）。',
 '【全局操作】\n全部停止：停止所有排队和运行任务（包括界面添加的），保留文件。\n重试上一个任务：继续最近一次失败任务，保留已完成阶段。',
 '【新建任务】直接发送网站链接，自动下载 → 转写 → AI 文章。\n单条示例：https://www.youtube.com/watch?v=PoDop1H64-s\n批量示例（多条链接，每行一条）：\nhttps://fs.blog/knowledge-project-podcast/sendhil-mullainathan/\nhttps://fs.blog/knowledge-project-podcast/ryan-serhant/',
 '以上链接仅作格式示例；发送后会真实创建任务。编号为 1–999999 的纯数字，最多 6 位，不带前导零。\n命令整条发送给机器人，仅限本人私聊。进度按设置间隔同步，文档完成即发送。'
].join('\n\n');
const helpText=examplesText;
function recent(tasks){return tasks.map((task,index)=>({task,index,time:Date.parse(task.finishedAt||task.updatedAt||task.createdAt)||0})).sort((a,b)=>b.time-a.time||b.index-a.index).map(x=>x.task);}
module.exports={parseCommand,helpText,examplesText,recent};
