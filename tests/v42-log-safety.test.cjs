const {test}=require('node:test'),assert=require('node:assert/strict');
const {runProcess}=require('../lib/task-adapters.cjs');
test('Playwright failure never sends prompt lines into progress logs or error text across chunks',async()=>{
 const logs=[];const script=`process.stderr.write('locator.fill: Timeout 30000ms exceeded.\\nCall log:\\n');setTimeout(()=>{process.stderr.write('  - fill("PRIVATE_PROMPT_ONE\\nPRIVATE_TRANSCRIPT_TWO\\n")\\n');process.exitCode=1},20);`;
 let error;try{await runProcess(process.execPath,['-e',script],{onLine:l=>logs.push(l)});}catch(e){error=e;}
 assert.ok(error);assert.match(error.message,/locator.fill.*Timeout/);assert.ok(!logs.join('\n').includes('PRIVATE_'));assert.ok(!error.message.includes('PRIVATE_'));
});
test('stdout structured results remain unmodified even when content contains Call log',async()=>{
 const value={text:'Call log:\nPRIVATE_STRUCTURED_RESULT'};const result=await runProcess(process.execPath,['-e',`console.log(${JSON.stringify(JSON.stringify(value))})`],{captureStdout:true,logStdout:false});assert.deepEqual(JSON.parse(result.stdout),value);
});
test('engine errors collapse to safe summary, preserving the action and no fill arguments',()=>{
 const {safeDiagnostic}=require('../lib/error-summary.cjs');const text=safeDiagnostic('locator.fill: Timeout 30000ms exceeded.\nCall log:\n  - fill("PRIVATE_PROMPT")');assert.match(text,/locator.fill.*Timeout/);assert.ok(!text.includes('PRIVATE_'));assert.ok(!text.includes('\n'));
});
