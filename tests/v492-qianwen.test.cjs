const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{EventEmitter}=require('node:events');
const root=path.resolve(__dirname,'..');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-qw492-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'task_one.mp3');fs.writeFileSync(file,'same media bytes');return{dir,item:{stem:'task_one',filePath:file}};}
test('Qianwen starts a normal headed native browser even for quiet tasks',async()=>{
 const {launchNativeQianwen}=require('../lib/qianwen-native-browser.cjs');let args;const child=new EventEmitter();child.exitCode=null;child.signalCode=null;
 const browser={contexts:()=>[{pages:()=>[],on(){}}],close:async()=>{child.exitCode=0;}};
 const c=await launchNativeQianwen({executablePath:'chrome.exe',profile:'own-profile',port:19492,headless:true,spawn:(_,a)=>{args=a;return child;},checkPort:async()=>{},chromium:{connectOverCDP:async()=>browser}});
 assert.ok(!args.some(a=>/headless|enable-automation|disable-extensions|disable-background-networking/.test(a)));assert.ok(args.includes('--user-data-dir=own-profile'));await c.close();
});
test('chooser starts listening before the upload button click and verifies the chosen file',async t=>{
 const f=fixture(t),{selectUploadFile}=require('../lib/qianwen-upload.cjs'),calls=[];
 const input={evaluate:async()=>[{name:'task_one.mp3',size:16}]};
 const button={count:async()=>1,click:async()=>calls.push('click')};const page={getByRole:()=>button,waitForEvent:async()=>{calls.push('listen');return{setFiles:async file=>{assert.equal(file,f.item.filePath);calls.push('set');},element:()=>input};}};
 await selectUploadFile(page,f.item.filePath);assert.deepEqual(calls,['listen','click','set']);
});
test('a chooser filename/size mismatch stops before confirm',async t=>{
 const f=fixture(t),{selectUploadFile}=require('../lib/qianwen-upload.cjs');const page={getByRole:()=>({count:async()=>1,click:async()=>{}}),waitForEvent:async()=>({setFiles:async()=>{},element:()=>({evaluate:async()=>[{name:'foreign.mp3',size:16}]})})};await assert.rejects(selectUploadFile(page,f.item.filePath),/选择.*核验|文件.*不匹配/);
});
test('only explicit upload failures retry with a new persisted alias, preserving source bytes',async t=>{
 const f=fixture(t),{runUploadWithRecovery}=require('../lib/qianwen-upload.cjs');let n=0;const waits=[],seen=[];
 await runUploadWithRecovery(f.item,{dir:f.dir,delay:async ms=>waits.push(ms),attempt:async item=>{seen.push(item.stem);assert.equal(fs.readFileSync(item.filePath,'utf8'),'same media bytes');if(++n<3)throw Object.assign(Error('上传失败'),{code:'QIANWEN_UPLOAD_FAILED'});}});
 assert.equal(n,3);assert.deepEqual(waits,[10000,30000]);assert.equal(new Set(seen).size,3);assert.equal(f.item.sourceStem,'task_one');assert.match(f.item.stem,/^task_one_upload_[a-f0-9]{12}$/);assert.equal(fs.readFileSync(path.join(f.dir,'task_one.mp3'),'utf8'),'same media bytes');
 const restored={stem:'task_one',filePath:path.join(f.dir,'task_one.mp3')};await runUploadWithRecovery(restored,{dir:f.dir,attempt:async i=>assert.equal(i.stem,f.item.stem)});
});
test('unknown submit status and cloud parsing failure never retry an upload',async t=>{
 const f=fixture(t),{runUploadWithRecovery}=require('../lib/qianwen-upload.cjs');for(const code of ['TRANSCRIPTION_TIMEOUT','TRANSCRIPTION_FAILED','ECONNRESET']){let n=0;await assert.rejects(runUploadWithRecovery({...f.item},{dir:f.dir,attempt:async()=>{n++;throw Object.assign(Error(code),{code});}}),new RegExp(code));assert.equal(n,1);}
});
test('third confirmed failure stops; corrupt or media-mismatched journal never falls back to new upload',async t=>{
 const f=fixture(t),{runUploadWithRecovery}=require('../lib/qianwen-upload.cjs');let n=0;await assert.rejects(runUploadWithRecovery(f.item,{dir:f.dir,delay:async()=>{},attempt:async()=>{n++;throw Object.assign(Error('上传失败'),{code:'QIANWEN_UPLOAD_FAILED'});}}),/上传失败/);assert.equal(n,3);
 fs.writeFileSync(path.join(f.dir,'task_one.mp3'),'changed');await assert.rejects(runUploadWithRecovery({stem:'task_one',filePath:path.join(f.dir,'task_one.mp3')},{dir:f.dir,attempt:async()=>assert.fail('must not upload')}),/媒体|校验/);
 fs.writeFileSync(path.join(f.dir,'qianwen-upload.task_one.json'),'{bad');await assert.rejects(runUploadWithRecovery({stem:'task_one',filePath:path.join(f.dir,'task_one.mp3')},{dir:f.dir,attempt:async()=>assert.fail('must not upload')}),/记录.*损坏|journal/);
});
test('retry-alias provenance binds source identity and media; arbitrary record aliases rejected',t=>{
 const f=fixture(t),{writeTranscriptProof,verifyTranscriptProof}=require('../lib/transcript-provenance.cjs'),doc=path.join(f.dir,'task_one_原文.md'),alias='task_one_upload_abcdef012345';fs.writeFileSync(doc,'# '+alias+'\n完整原文');
 const p=writeTranscriptProof(doc,{stem:'task_one',recordStem:alias,recordTitle:alias,mediaPath:f.item.filePath,method:'native-export'});assert.equal(p.version,2);assert.equal(verifyTranscriptProof(doc,{stem:'task_one',mediaPath:f.item.filePath}),true);
 assert.throws(()=>writeTranscriptProof(doc,{stem:'task_one',recordStem:'foreign',recordTitle:'foreign',mediaPath:f.item.filePath,method:'native-export'}),/identity|来源/);
});
test('upload state is never refreshed, and failed upload has a dedicated recoverable code',async t=>{
 const vm=require('node:vm'),{createRequire}=require('node:module'),f=fixture(t),file=path.join(root,'qianwen-audioread-auto.js');let clock=0;class Clock extends Date{static now(){return clock;}}
 const box=vm.createContext({require:createRequire(file),__dirname:root,process:{env:{QW_TARGET_DIR:f.dir,QW_V2_TASK_MODE:'1'},argv:['node',file],platform:process.platform},console:{log(){}},Buffer,URL,AbortController,setTimeout,clearTimeout,Date:Clock});vm.runInContext(fs.readFileSync(file,'utf8').split('\nmain().catch')[0],box);box.tick=ms=>clock+=ms;
 box.page={reload:async()=>assert.fail('refresh would interrupt upload')};vm.runInContext("sleep=async ms=>tick(ms);saveDebugSnapshot=async()=>{};findRecord=async()=>({text:'task_one\\n上传中'});findExportableRecord=async()=>null;",box);
 await assert.rejects(vm.runInContext("waitForExportableRecord(page,'task_one',140000)",box),e=>e.code==='TRANSCRIPTION_TIMEOUT');
 vm.runInContext("findRecord=async()=>({text:'task_one\\n上传失败'});",box);await assert.rejects(vm.runInContext("waitForExportableRecord(page,'task_one',1000)",box),e=>e.code==='QIANWEN_UPLOAD_FAILED');
});
test('upload network diagnostics never include query signatures, cookies or body',()=>{
 const {attachUploadDiagnostics}=require('../lib/qianwen-upload.cjs'),page=new EventEmitter(),logs=[];const stop=attachUploadDiagnostics(page,s=>logs.push(s));
 const req={url:()=> 'https://bucket.oss-cn-hangzhou.aliyuncs.com/private-name?secret=SIGNED',method:()=> 'PUT',failure:()=>({errorText:'net::ERR_CONNECTION_RESET https://x/?secret=SIGNED'})};
 page.emit('requestfailed',req);page.emit('response',{request:()=>req,status:()=>403});stop();page.emit('requestfailed',req);assert.equal(logs.length,2);assert.match(logs.join(' '),/403|ERR_CONNECTION_RESET/);assert.ok(!/SIGNED|private-name|secret=/.test(logs.join(' ')));
});
const {recordState}=require('../lib/transcription-wait-policy.cjs');
test('upload percentage on the same or following line remains an upload phase',()=>{
 for(const text of ['task_one\n上传中 51%','task_one\n上传中\n51%']){const s=recordState(text);assert.equal(s.kind,'pending');assert.match(s.label,/^上传中.*51%$/);}
});
test('alias source proof remains usable for rerun AI without the old media',t=>{
 const f=fixture(t),{writeTranscriptProof}=require('../lib/transcript-provenance.cjs'),{verifiedOriginal}=require('../lib/task-operations-policy.cjs'),doc=path.join(f.dir,'task_one_原文.md'),alias='task_one_upload_abcdef012345';fs.writeFileSync(doc,'# '+alias+'\n完整原文');writeTranscriptProof(doc,{stem:'task_one',recordStem:alias,recordTitle:alias,mediaPath:f.item.filePath,method:'native-export'});fs.unlinkSync(f.item.filePath);
 assert.equal(verifiedOriginal({id:'one',kind:'url',sourceInfo:{internalStem:'task_one'},artifacts:{originalPath:doc,mediaPath:f.item.filePath}}).file,doc);
});
test('actual engine recovery exports original filenames and binds alias proof to source task',async t=>{
 const vm=require('node:vm'),{createRequire}=require('node:module'),f=fixture(t),file=path.join(root,'qianwen-audioread-auto.js');const {writeTranscriptProof,verifyTranscriptProof}=require('../lib/transcript-provenance.cjs');
 const box=vm.createContext({require:createRequire(file),__dirname:root,process:{env:{QW_TARGET_DIR:f.dir,QW_V2_TASK_MODE:'1'},argv:['node',file],platform:process.platform},console:{log(){}},Buffer,URL,AbortController,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(file,'utf8').split('\nmain().catch')[0],box);
 let selected;box.page={on(){},off(){},waitForTimeout:async()=>{},getByRole:()=>({count:async()=>1,click:async()=>{}}),waitForEvent:async()=>({setFiles:async p=>{selected=p;},element:()=>({evaluate:async()=>[{name:path.basename(selected),size:16}]})})};box.item=f.item;box.context={newCDPSession:async()=>({send:async()=>{},detach:async()=>{}})};
 vm.runInContext("sleep=async()=>{};ensurePageReady=async()=>{};findExportableRecord=async()=>null;findRecord=async(p,s)=>s==='task_one'?{text:'task_one\\n上传失败'}:null;clickConfirm=async()=>{};waitForExportableRecord=async(p,s)=>{if(s==='task_one')throw Object.assign(Error('上传失败'),{code:'QIANWEN_UPLOAD_FAILED'});};",box);
 await vm.runInContext('ensureRecordForFile(page,context,item)',box);assert.match(f.item.stem,/^task_one_upload_/);assert.equal(path.basename(selected),f.item.stem+'.mp3');
 box.saveSection=async(p,c,i,section,filename)=>{if(typeof filename==='function')filename=filename('导读');const out=path.join(f.dir,filename);fs.writeFileSync(out,'# '+i.stem+'\n完整原文内容');writeTranscriptProof(out,{stem:i.sourceStem,recordStem:i.stem,recordTitle:i.stem,mediaPath:i.filePath,method:'native-export'});return out;};
 vm.runInContext('exportSingleSection=saveSection;addDerivedMarkdownFromDocx=()=>{};',box);const out=await vm.runInContext('exportRecord(page,context,item)',box);assert.equal(path.basename(out),'task_one_原文.md');assert.equal(verifyTranscriptProof(out,{stem:'task_one',mediaPath:path.join(f.dir,'task_one.mp3')}),true);
});
test('submission ambiguity is persisted before click and survives restart without a fresh alias',async t=>{
 const f=fixture(t),{runUploadWithRecovery}=require('../lib/qianwen-upload.cjs');await assert.rejects(runUploadWithRecovery(f.item,{dir:f.dir,attempt:async(i,beforeConfirm)=>{beforeConfirm();throw Object.assign(Error('confirmation outcome unknown'),{code:'ECONNRESET'});}}),/outcome unknown/);
 let seen;await runUploadWithRecovery({stem:'task_one',filePath:path.join(f.dir,'task_one.mp3')},{dir:f.dir,attempt:async i=>{seen=i.uploadMayHaveSubmitted;assert.equal(i.stem,'task_one');}});assert.equal(seen,true);
});
test('engine only observes an ambiguous prior confirmation, even when its row is temporarily missing',async t=>{
 const vm=require('node:vm'),{createRequire}=require('node:module'),f=fixture(t),file=path.join(root,'qianwen-audioread-auto.js');const box=vm.createContext({require:createRequire(file),__dirname:root,process:{env:{QW_TARGET_DIR:f.dir,QW_V2_TASK_MODE:'1'},argv:['node',file],platform:process.platform},console:{log(){}},Buffer,URL,AbortController,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(file,'utf8').split('\nmain().catch')[0],box);let observations=0;
 box.page={waitForTimeout:async()=>{},getByRole:()=>assert.fail('must not reopen chooser')};box.context={newCDPSession:async()=>({send:async()=>{}})};box.item={...f.item,uploadMayHaveSubmitted:true};box.observe=async()=>{observations++;};vm.runInContext('ensurePageReady=async()=>{};findExportableRecord=async()=>null;findRecord=async()=>null;waitForExportableRecord=observe;',box);await vm.runInContext('ensureRecordForFileAttempt(page,context,item)',box);assert.equal(observations,1);
});
test('native export failure resets its modal before entering verified DOM fallback',async t=>{
 const vm=require('node:vm'),{createRequire}=require('node:module'),f=fixture(t),file=path.join(root,'qianwen-audioread-auto.js');let modal=true;
 const box=vm.createContext({require:createRequire(file),__dirname:root,process:{env:{QW_TARGET_DIR:f.dir,QW_V2_TASK_MODE:'1',QW_DEEPSEEK_ENABLED:'0'},argv:['node',file],platform:process.platform},console:{log(){}},Buffer,URL,AbortController,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(file,'utf8').split('\nmain().catch')[0],box);
 box.item=f.item;box.page={goto:async url=>{assert.equal(url,'https://www.qianwen.com/discover/audioread');modal=false;},isClosed:()=>false};box.session={context:{}};box.harvest=async()=>{assert.equal(modal,false,'old export dialog must not cover the record row');return path.join(f.dir,'task_one_原文.md');};
 vm.runInContext("ensureRecordForFile=async()=>{};exportRecord=async()=>{throw Error('Document format still not .md');};ensureAudioReadPage=async()=>{};exportOriginalViaDomFallback=harvest;runDeepSeekGeneration=async()=>null;",box);
 await vm.runInContext('processFileWithExportRetries(page,session,item)',box);assert.equal(modal,false);
});
