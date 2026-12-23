'use strict';
const fs=require('node:fs'),path=require('node:path');
const {downloadPodcast}=require('./lib/podcast-audio.cjs');
const {safeDiagnostic}=require('./lib/error-summary.cjs');
async function main(){const metadata=path.resolve(process.argv[2]||''),target=path.resolve(process.argv[3]||'');const info=JSON.parse(fs.readFileSync(metadata,'utf8'));if(info.platform!=='fsblog')throw Error('不是已核验的 fs.blog 播客元数据。');await downloadPodcast(info,target);}
if(require.main===module)main().catch(error=>{console.error(safeDiagnostic(error));process.exitCode=1;});
module.exports={main};
