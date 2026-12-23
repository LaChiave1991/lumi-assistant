const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {matchesRecordTitle,writeTranscriptProof,verifyTranscriptProof}=require('../lib/transcript-provenance.cjs');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-proof-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const stem='task_281930d5e39440a5',mediaPath=path.join(dir,stem+'.mp3'),originalPath=path.join(dir,stem+'_原文.md');
 fs.writeFileSync(mediaPath,'actual media');fs.writeFileSync(originalPath,'# '+stem+'\n完整正确原文');return{stem,mediaPath,originalPath,recordTitle:stem,method:'native-export'};}
test('record identity requires the complete task ID rather than a common prefix',()=>{
 assert.equal(matchesRecordTitle('task_281930d5e39440a5','task_281930d5e39440a5'),true);
 assert.equal(matchesRecordTitle('task_281930d5e3944999','task_281930d5e39440a5'),false);
 assert.equal(matchesRecordTitle('task_281930d5e39440a5_extra','task_281930d5e39440a5'),false);
});
test('missing proof is not a valid completed transcript',t=>{const f=fixture(t);assert.equal(verifyTranscriptProof(f.originalPath,f),false);});
test('proof binds record, current media and actual document bytes',t=>{const f=fixture(t);writeTranscriptProof(f.originalPath,f);assert.equal(verifyTranscriptProof(f.originalPath,f),true);
 fs.writeFileSync(f.originalPath,'old task content');assert.equal(verifyTranscriptProof(f.originalPath,f),false);
});
test('changed media and copied proof from another task cannot validate a cached original',t=>{const f=fixture(t);writeTranscriptProof(f.originalPath,f);
 assert.equal(verifyTranscriptProof(f.originalPath,{...f,stem:'task_c8002bb706dd4e5c'}),false);fs.writeFileSync(f.mediaPath,'different media');assert.equal(verifyTranscriptProof(f.originalPath,f),false);
});
test('an export header explicitly naming a different task cannot be certified',t=>{const f=fixture(t);fs.writeFileSync(f.originalPath,'task_c8002bb706dd4e5c_原文\n旧内容');assert.throws(()=>writeTranscriptProof(f.originalPath,f),/identity|来源|记录/i);});
