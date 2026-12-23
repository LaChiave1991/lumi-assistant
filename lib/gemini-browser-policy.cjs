'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const definitions=require('../assets/gemini-browsers.json');
function resolveGeminiBrowser(selection,{env=process.env,home=os.homedir(),exists=fs.existsSync}={}){
 const id=selection||'chrome';
 if(!Object.hasOwn(definitions,id))throw Error('未知 Gemini 浏览器：'+id+'。请选择 Chrome 或 Edge Dev。');
 const definition=definitions[id];
 const values={ProgramFiles:'C:\\Program Files','ProgramFiles(x86)':'C:\\Program Files (x86)',LOCALAPPDATA:path.win32.join(home,'AppData','Local'),...env};
 const executablePath=definition.candidates.map(template=>template.replace(/%([^%]+)%/g,(_,key)=>values[key]||'%'+key+'%')).find(exists);
 if(!executablePath)throw Error('未找到 '+definition.label+'。请安装该浏览器或在设置中选择其他浏览器；未自动切换浏览器。');
 return{id,label:definition.label,executablePath,profile:path.join(home,'.openclaw',definition.profileName)};
}
module.exports={resolveGeminiBrowser};
