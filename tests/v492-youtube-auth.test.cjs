const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createAdapters}=require('../lib/task-adapters.cjs');
const jar='# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsynthetic-test\n';
test('YouTube title, audio and video share explicit credentials, without writing back to the original',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-youtube-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cookie=path.join(dir,'youtube.cookies.txt');fs.writeFileSync(cookie,jar);
 const seen=[];const ctx={signal:new AbortController().signal};
 const app=createAdapters({rootDir:dir,youtubeConfigDir:dir,browserReuse:false,runProcess:async(cmd,args)=>{
   if(cmd==='yt-dlp'){
    assert.equal(args[args.indexOf('--js-runtimes')+1],'node:'+process.execPath);
    const i=args.indexOf('--cookies');assert.ok(i>=0);const copy=args[i+1];assert.notEqual(copy,cookie);assert.equal(fs.readFileSync(copy,'utf8'),jar);seen.push(copy);
    fs.writeFileSync(copy,'mutated by downloader');
    if(args.includes('--skip-download'))return{stdout:JSON.stringify({title:'author title',extractor_key:'Youtube'})};
    const file=args[args.indexOf('-o')+1].replace('%(ext)s',args.includes('-x')?'mp3':'mkv');fs.writeFileSync(file,'fixture');return{stdout:file};
   }
   if(cmd==='ffprobe')return{stdout:JSON.stringify({streams:[{codec_type:'video',codec_name:'h264',width:640,height:360,avg_frame_rate:'30/1'}],format:{duration:30}})};
   assert.equal(cmd,'ffmpeg');fs.writeFileSync(args.at(-1),'converted');return{stdout:''};
 }});
 t.after(()=>app.close());const task={kind:'url',id:'yt123',input:'https://www.youtube.com/watch?v=yP7XhyQNG18',outputDir:path.join(dir,'out'),config:{}};
 Object.assign(task,await app.metadata(task,ctx));await app.download({...task,mode:'audio'},ctx);await app.download({...task,mode:'video'},ctx);
 assert.equal(new Set(seen).size,3);assert.ok(seen.every(file=>!fs.existsSync(file)));assert.equal(fs.readFileSync(cookie,'utf8'),jar);
});
test('similar domains stay anonymous; invalid YouTube credential files fail before spawning',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-youtube-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cookie=path.join(dir,'youtube.cookies.txt');fs.writeFileSync(cookie,jar.replace('.youtube.com','.example.com'));
 let calls=0;const app=createAdapters({rootDir:dir,youtubeConfigDir:dir,browserReuse:false,runProcess:async(cmd,args)=>{calls++;assert.ok(!args.includes('--cookies'));assert.ok(!args.includes('--js-runtimes'));return{stdout:'{"title":"author"}'};}});
 t.after(()=>app.close());const task={kind:'url',outputDir:path.join(dir,'out')};
 await app.metadata({...task,input:'https://youtube.com.example.test/video'},{});
 await assert.rejects(app.metadata({...task,input:'https://youtu.be/yP7XhyQNG18'},{}),/仅包含 YouTube/);
 assert.equal(calls,1);
});
