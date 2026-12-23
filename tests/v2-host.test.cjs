const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const source=()=>fs.readFileSync(path.join(__dirname,'../host/Program.cs'),'utf8');
test('host routes multi task requests before legacy exclusive execution',()=>{
 const code=source();assert.match(code,/QueueBridge\.Handles\(channel\)/);
 assert.match(code,/queueBridge\.InvokeAsync\(channel, payload\)/);
});
test('bridge forwards per-task cancellation and exposes retryTask',()=>{
 const code=source();assert.match(code,/stopTask: payload => invoke\('task:stop', payload\)/);
 assert.match(code,/retryTask: payload => invoke\('task:resume', payload\)/);
});
test('host preserves nested and null configuration values',()=>{const code=source();assert.match(code,/JsonValueKind\.Null => null!/);assert.match(code,/_ => pair\.Value\.Clone\(\)/);});
test('open output uses actual queue root rather than an obsolete output subfolder',()=>{const code=source();const body=code.slice(code.indexOf('private void OpenOutput'),code.indexOf('private void OpenPath'));assert.doesNotMatch(body,/Path\.Combine\(path, "output"\)/);});
