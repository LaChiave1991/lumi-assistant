const test=require('node:test');const assert=require('node:assert/strict');
const {splitLinks,createService}=require('../queue-service.cjs');
test('multi URLs ignore user prefixes and never accept them as author titles',()=>{
 assert.deepEqual(splitLinks('自写标题 https://www.bilibili.com/video/BV1aThi6AEAC/\nhttps://example.test/video'),['https://www.bilibili.com/video/BV1aThi6AEAC/','https://example.test/video']);
});
test('service log events use the existing native bridge task-log channel',()=>{
 const {EventEmitter}=require('node:events');const {wireQueueEvents}=require('../queue-service.cjs');const queue=new EventEmitter(),messages=[];
 wireQueueEvents(queue,message=>messages.push(message));queue.emit('log',{taskId:'one',message:'progress'});assert.equal(messages[0].event,'task-log');
});
test('task cancellation forwards exact task ID and queue submit returns acknowledgments',async()=>{
 let cancelled;const queue={cancel:id=>{cancelled=id;return{};},enqueue:items=>({taskIds:items.map(i=>i.input)})};
 const handle=createService(queue,__dirname);await handle('task:stop',{taskId:'selected-only'});assert.equal(cancelled,'selected-only');
 const ack=await handle('task:download-transcribe',{input:'https://a.test/\nhttps://b.test/',config:{}});assert.equal(ack.taskIds.length,2);
});
