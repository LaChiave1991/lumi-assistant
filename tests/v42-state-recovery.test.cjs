const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {readQueueState,writeQueueState}=require('../lib/queue-state-store.cjs');
test('atomic queue writes create a validated backup without dropping data',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v42-state-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'queue.json');const state={version:2,tasks:[{id:'one',status:'failed',completedStages:['metadata'],outputs:[],logs:[]}]};writeQueueState(file,state);assert.deepEqual(readQueueState(file).state,state);assert.deepEqual(JSON.parse(fs.readFileSync(file+'.bak','utf8')),state);
});
test('corrupt main state falls back to backup and preserves the damaged file',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v42-state-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'queue.json');const state={version:2,tasks:[{id:'one',status:'failed'}]};writeQueueState(file,state);fs.writeFileSync(file,'BROKEN STATE');const recovered=readQueueState(file);assert.deepEqual(recovered.state,state);assert.match(recovered.notice,/备份/);assert.ok(fs.existsSync(recovered.preservedPath));assert.equal(fs.readFileSync(recovered.preservedPath,'utf8'),'BROKEN STATE');
});
test('without a valid backup, invalid state fails clearly instead of erasing history',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-v42-state-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'queue.json');fs.writeFileSync(file,'BROKEN');assert.throws(()=>readQueueState(file),/损坏.*未删除/);assert.equal(fs.readFileSync(file,'utf8'),'BROKEN');
});
