const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),html=()=>fs.readFileSync(path.join(root,'ui/index.html'),'utf8');
test('settings has four persistent accessible groups and one save control',()=>{
 const code=html();for(const name of ['general','ai','feishu','advanced'])assert.ok(code.includes(`id="settings-${name}"`));assert.match(code,/role="tablist"/);assert.equal((code.match(/id="saveSettings"/g)||[]).length,1);assert.match(code,/settings-ui\.js/);
});
test('all original functional controls are retained with the same identities',()=>{
 const baseline=JSON.parse(fs.readFileSync(path.join(root,'tests','v43-control-inventory.json'),'utf8'));for(const control of baseline.controls.filter(c=>c.id))assert.ok(html().includes(`id="${control.id}"`),control.id);
});
