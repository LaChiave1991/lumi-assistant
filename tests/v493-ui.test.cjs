const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
test('settings UI lists official Gemini 4/3 models and thinking modes',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../ui/index.html'),'utf8');
 for(const id of ['gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-4-argon','gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite','gemini-3.1-pro-preview','gemini-3.1-flash-lite'])assert.match(html,new RegExp('value="'+id+'"'));
 assert.match(html,/id="geminiModel"/);
 assert.match(html,/id="geminiSettings"/);
 assert.match(html,/value="minimal"/);
 assert.match(html,/思考模式/);
 const js=fs.readFileSync(path.join(__dirname,'../ui/renderer.js'),'utf8');
 assert.match(js,/APP_VERSION = '2\.2'/);
 assert.match(js,/geminiModel/);
 assert.match(js,/QW_GEMINI_MODEL|geminiModel/);
});
