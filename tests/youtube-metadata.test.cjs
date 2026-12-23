const test=require('node:test');
const assert=require('node:assert/strict');
const {resolveSource}=require('../lib/source-metadata.cjs');
const {runProcess}=require('../lib/task-adapters.cjs');

test('metadata requests compact JSON fields and captures without dumping stdout into logs',async()=>{
 let received;
 const result=await resolveSource('https://www.youtube.com/watch?v=PoDop1H64-s',{runProcess:async(command,args,options)=>{
  received={args,options};return{stdout:JSON.stringify({title:'作者的 “原标题”\n第二行',id:'PoDop1H64-s',extractor_key:'Youtube',uploader:'作者'})};
 }});
 assert.equal(result.title,'作者的 “原标题”\n第二行');assert.equal(result.sourceInfo.author,'作者');
 assert.ok(received.args.includes('--print'));assert.ok(!received.args.includes('--dump-single-json'));
 const template=received.args[received.args.indexOf('--print')+1];assert.match(template,/title/);assert.ok(!template.includes('automatic_captions'));
 assert.equal(received.options.captureStdout,true);assert.equal(received.options.logStdout,false);assert.equal(received.options.maxStdoutBytes,256*1024);
});

test('structured stdout preserves complete JSON above the old four-megabyte tail limit',async()=>{
 let logs=0;
 const result=await runProcess(process.execPath,['-e','process.stdout.write(JSON.stringify({title:"author",extra:"x".repeat(6*1024*1024)}))'],{captureStdout:true,maxStdoutBytes:7*1024*1024,logStdout:false,onLine:()=>logs++});
 assert.equal(JSON.parse(result.stdout).title,'author');assert.equal(logs,0);
});

test('structured stdout overflow fails explicitly instead of returning broken JSON',async()=>{
 await assert.rejects(runProcess(process.execPath,['-e','process.stdout.write("x".repeat(512*1024))'],{captureStdout:true,maxStdoutBytes:256*1024,logStdout:false}),/stdout.*limit|结构化.*超限/i);
});

test('suppressing metadata stdout still reports stderr diagnostics',async()=>{
 const logs=[];const result=await runProcess(process.execPath,['-e','process.stdout.write("{\\"title\\":\\"author\\"}");process.stderr.write("diagnostic\\n")'],{captureStdout:true,logStdout:false,onLine:line=>logs.push(line)});
 assert.equal(JSON.parse(result.stdout).title,'author');assert.deepEqual(logs,['diagnostic']);
});
