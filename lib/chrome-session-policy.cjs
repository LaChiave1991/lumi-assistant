'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const net=require('node:net');

const QIANWEN_LOGIN_PORT=9222;

function chooseChromeSession({ reusableCdpUrl, profilePath }) {
  if (reusableCdpUrl) return { kind: 'cdp', cdpUrl: reusableCdpUrl };
  if (!String(profilePath || '').trim()) {
    throw new Error('A persistent Chrome profile is required before starting a task.');
  }
  return { kind: 'persistent-context', profilePath };
}

function collectProfileDebugPorts({ fixedPorts = [], profilePath = '', processCommandLines = [] }) {
  const ports = [];
  const addPort = value => {
    const port = Number(value);
    if (Number.isInteger(port) && port > 0 && port <= 65535 && !ports.includes(port)) ports.push(port);
  };
  fixedPorts.forEach(addPort);
  const profileMarker = String(profilePath || '').trim().replace(/[\\/]+/g, '/').toLowerCase();
  if (!profileMarker) return ports;
  for (const commandLine of processCommandLines) {
    const normalizedCommandLine = String(commandLine || '').replace(/[\\/]+/g, '/').toLowerCase();
    if (!normalizedCommandLine.includes(profileMarker)) continue;
    const match = normalizedCommandLine.match(/--remote-debugging-port(?:=|\s+)(\d+)/i);
    if (match) addPort(match[1]);
  }
  return ports;
}

function readDevToolsActivePort(profilePath) {
  if (!profilePath) return null;
  try {
    const text=fs.readFileSync(path.join(profilePath,'DevToolsActivePort'),'utf8');
    const port=Number(String(text).split(/\r?\n/)[0].trim());
    return Number.isInteger(port)&&port>0&&port<=65535?port:null;
  } catch {
    return null;
  }
}

function profileLockPresent(profilePath) {
  if (!profilePath) return false;
  return ['SingletonLock','SingletonCookie','SingletonSocket'].some(name=>{
    try { fs.accessSync(path.join(profilePath,name)); return true; } catch { return false; }
  });
}

function chromeDebugArgs(profile,port,startUrl) {
  const args=['--new-window','--user-data-dir='+profile,'--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1','--remote-allow-origins=*','--no-first-run','--no-default-browser-check'];
  if (startUrl) args.push(startUrl);
  else args.push('about:blank');
  return args;
}

const RESET_HARD_TIMEOUT_MS=8000;
const LIST_TIMEOUT_MS=3000;

function listProfileCommandLines(profilePath,{timeoutMs=LIST_TIMEOUT_MS,runner}={}) {
  const profiles=[].concat(profilePath||[]).map(item=>String(item||'').trim()).filter(Boolean);
  if (!profiles.length) return [];
  if (runner) {
    const lines=[];
    for (const profile of profiles) lines.push(...[].concat(runner(profile)||[]));
    return lines;
  }
  if (process.platform!=='win32') return [];
  const needles=profiles.map(item=>String(item).replace(/'/g,"''"));
  const listed=needles.map(item=>"'"+item+"'").join(',');
  const script=`$ErrorActionPreference='SilentlyContinue'; $needles=@(${listed}); Get-CimInstance Win32_Process | Where-Object { $cmd=$_.CommandLine; $_.Name -match '^(chrome|chrome.exe|msedge|msedge.exe)$' -and $cmd -and ($needles | Where-Object { $cmd -like ('*'+$_+'*') }) } | ForEach-Object { $_.ProcessId.ToString() + [char]9 + $_.CommandLine }`;
  try {
    const result=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',script],{encoding:'utf8',windowsHide:true,timeout:Math.max(200,Number(timeoutMs)||LIST_TIMEOUT_MS),maxBuffer:2*1024*1024});
    return String(result.stdout||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function mainBrowserPids(commandLines) {
  const pids=[];
  for (const line of commandLines||[]) {
    const raw=String(line||'');
    const tab=raw.indexOf('\t');
    const pidPart=tab>=0?raw.slice(0,tab):raw.match(/^\s*(\d+)/)?.[1];
    const command=tab>=0?raw.slice(tab+1):raw;
    if (/--type=/.test(command)) continue;
    const pid=Number(pidPart);
    if (Number.isInteger(pid)&&pid>0&&!pids.includes(pid)) pids.push(pid);
  }
  return pids;
}

function isCdpHttpStatus(response) {
  if (!response) return false;
  if (response.ok) return true;
  const status=Number(response.status);
  // Chrome 136+ may answer DevTools HTTP with 403 unless --remote-allow-origins is set.
  return status===403;
}

function normalizeProfilePath(profilePath) {
  return String(profilePath||'').replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
}

function isQianwenCdpIdentity({profilePath='',version=null,targets=null,text=''}={}) {
  const blob=[text,JSON.stringify(version||{}),JSON.stringify(targets||[])].join(' ');
  if (/UGit|Electron/i.test(blob)) return false;
  const profile=normalizeProfilePath(profilePath);
  if (profile && normalizeProfilePath(blob).includes(profile)) return true;
  if (profile && normalizeProfilePath(version?.userDataDir||version?.['user-data-dir']||'').includes(profile)) return true;
  const pages=[].concat(targets||[]);
  if (pages.some(item=>/qianwen\.com/i.test(String(item?.url||item||'')))) return true;
  return false;
}

async function readCdpJson(response) {
  if (!response) return null;
  try { if (typeof response.json==='function') return await response.json(); } catch {}
  try {
    if (typeof response.text==='function') {
      const raw=await response.text();
      return raw?JSON.parse(raw):null;
    }
  } catch {}
  return null;
}

async function inspectCdpPort(port,{timeoutMs=2000,fetchImpl=fetch}={}) {
  const value=Number(port);
  if (!Number.isInteger(value)||value<=0||value>65535) return null;
  const cdpUrl=`http://127.0.0.1:${value}`;
  let version=null,targets=null,live=false;
  for (const route of ['/json/version','/json/list']) {
    try {
      const response=await fetchImpl(`${cdpUrl}${route}`,{signal:AbortSignal.timeout(timeoutMs)});
      if (!isCdpHttpStatus(response)) continue;
      live=true;
      const body=await readCdpJson(response);
      if (route.endsWith('version')) version=body;
      else targets=body;
    } catch {}
  }
  if (!live) return null;
  return {cdpUrl,port:value,version,targets,live};
}

async function probeCdpUrl(port,{timeoutMs=2000,fetchImpl=fetch,profilePath='',allowUnverified=false}={}) {
  const inspected=await inspectCdpPort(port,{timeoutMs,fetchImpl});
  if (!inspected) return null;
  if (!profilePath) return inspected.cdpUrl;
  if (isQianwenCdpIdentity({profilePath,version:inspected.version,targets:inspected.targets})) return inspected.cdpUrl;
  if (allowUnverified && !inspected.version && !inspected.targets) return inspected.cdpUrl;
  return null;
}

function defaultIsPortFree(port) {
  return new Promise(resolve=>{
    const server=net.createServer();
    server.once('error',()=>resolve(false));
    server.listen(port,'127.0.0.1',()=>server.close(()=>resolve(true)));
  });
}

function allocateEphemeralPort() {
  return new Promise((resolve,reject)=>{
    const server=net.createServer();
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{
      const address=server.address();
      const port=address&&typeof address==='object'?address.port:0;
      server.close(()=>port>0?resolve(port):reject(new Error('无法分配临时调试端口')));
    });
  });
}

function resolvePlaywrightChromium(customPath=process.env.LUMI_PLAYWRIGHT_PATH, requireImpl=require) {
  const os=require('node:os');
  const home=os.homedir();
  const localAppData=process.env.LOCALAPPDATA||path.join(home,'AppData','Local');
  const appData=process.env.APPDATA||path.join(home,'AppData','Roaming');
  const candidates=[];
  if (customPath) candidates.push(customPath);
  candidates.push(
    'playwright-core',
    'playwright',
    path.join(__dirname,'..','node_modules','playwright-core'),
    path.join(__dirname,'..','node_modules','playwright'),
    path.join(localAppData,'LumiAssistant','deps','node_modules','playwright-core'),
    path.join(localAppData,'LumiAssistant','deps','node_modules','playwright'),
    path.join(appData,'npm','node_modules','playwright-core'),
    path.join(appData,'npm','node_modules','playwright'),
    path.join(home,'.agents','skills','browser-automation','node_modules','playwright')
  );
  let lastError;
  for (const candidate of candidates) {
    try {
      const mod=requireImpl(candidate);
      if (mod?.chromium) return mod.chromium;
    } catch (error) {
      lastError=error;
    }
  }
  throw new Error('未找到可用的 Playwright 浏览器驱动，请先运行「1_首次使用点我_一键安装环境.bat」完成环境准备。'+(lastError?.message?'（'+String(lastError.message).split('\n')[0].slice(0,120)+'）':''));
}

function resolveChromeExecutable(preferredPath) {
  if (preferredPath) return preferredPath;
  const fallback='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const candidates=[
    process.env.CHROME_PATH,
    fallback,
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA?path.join(process.env.LOCALAPPDATA,'Google','Chrome','Application','chrome.exe'):''
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch {}
  }
  return process.env.CHROME_PATH || fallback;
}

async function chooseQianwenDebugPort({
  profilePath='',
  preferredPorts=[QIANWEN_LOGIN_PORT,9442],
  fetchImpl,
  isPortFree=defaultIsPortFree,
  allowEphemeral,
  ephemeralAllocator=allocateEphemeralPort,
  timeoutMs=200
}={}) {
  const ports=[];
  for (const value of [...preferredPorts,9442,9223,9445,9224,9446]) {
    const port=Number(value);
    if (Number.isInteger(port)&&port>0&&port<=65535&&!ports.includes(port)) ports.push(port);
  }
  for (const port of ports) {
    const inspected=await inspectCdpPort(port,{timeoutMs,fetchImpl});
    if (inspected && (inspected.version || inspected.targets)) continue;
    if (await isPortFree(port)) return port;
  }
  const useEphemeral=allowEphemeral!==undefined?Boolean(allowEphemeral):isPortFree===defaultIsPortFree;
  if (useEphemeral) {
    try {
      const dynamicPort=Number(await ephemeralAllocator());
      if (Number.isInteger(dynamicPort)&&dynamicPort>0&&dynamicPort<=65535) return dynamicPort;
    } catch {}
  }
  throw Object.assign(new Error('没有可用的千问调试端口，9222 或其他候选端口已被其他程序占用。请关闭占用该端口的程序后重试，登录状态已保留。'),{code:'LUMI-BROWSER-RESET'});
}

async function findReusableCdpUrl({profilePath='',preferredPorts=[],fallbackPorts=[],processCommandLines=[],timeoutMs=2000,fetchImpl=fetch,includeActivePort=true}={}) {
  const ports=[];
  const add=value=>{
    const port=Number(value);
    if (Number.isInteger(port)&&port>0&&port<=65535&&!ports.includes(port)) ports.push(port);
  };
  if (includeActivePort) add(readDevToolsActivePort(profilePath));
  for (const port of preferredPorts) add(port);
  for (const port of collectProfileDebugPorts({profilePath,processCommandLines})) add(port);
  for (const port of fallbackPorts) add(port);
  const active=includeActivePort?readDevToolsActivePort(profilePath):null;
  const owned=new Set((collectProfileDebugPorts({profilePath,processCommandLines})||[]).map(Number));
  if (active) owned.add(Number(active));
  for (const port of ports) {
    const cdpUrl=await probeCdpUrl(port,{timeoutMs,fetchImpl,profilePath,allowUnverified:owned.has(Number(port))});
    if (cdpUrl) return {cdpUrl,port};
  }
  return null;
}

const RUNTIME_LOCK_FILES=['SingletonLock','SingletonCookie','SingletonSocket','DevToolsActivePort','lockfile'];
const LOGIN_DATA_FILES=['Cookies','Cookies-journal','Login Data','Login Data-journal','Login Data For Account','Preferences','Secure Preferences'];

function listRelatedProfilePaths(profilePath,{readdirSync=fs.readdirSync}={}) {
  const resolved=path.resolve(String(profilePath||''));
  if (!resolved) return [];
  const profiles=[resolved];
  const parent=path.dirname(resolved);
  const base=path.basename(resolved);
  try {
    for (const name of readdirSync(parent,{withFileTypes:true})) {
      const dir=typeof name==='string'?name:name.name;
      const isDir=typeof name==='string'?true:name.isDirectory();
      if (!isDir) continue;
      if (dir===base || dir.startsWith(base+'-') || dir.startsWith(base+'_')) {
        const full=path.join(parent,dir);
        if (!profiles.includes(full)) profiles.push(full);
      }
    }
  } catch {}
  return profiles;
}

function profilePids(commandLines) {
  const mains=[], children=[];
  for (const line of commandLines||[]) {
    const raw=String(line||'');
    const tab=raw.indexOf('\t');
    const pidPart=tab>=0?raw.slice(0,tab):raw.match(/^\s*(\d+)/)?.[1];
    const command=tab>=0?raw.slice(tab+1):raw;
    const pid=Number(pidPart);
    if (!Number.isInteger(pid)||pid<=0) continue;
    if (/--type=/.test(command)) { if (!children.includes(pid)) children.push(pid); }
    else if (!mains.includes(pid)) mains.push(pid);
  }
  return [...mains,...children.filter(pid=>!mains.includes(pid))];
}

function removeRuntimeLocks(profilePath,{rmSync=fs.rmSync,existsSync=fs.existsSync}={}) {
  const removed=[];
  if (!profilePath) return {removed};
  for (const name of RUNTIME_LOCK_FILES) {
    const lockPath=path.join(profilePath,name);
    if (!existsSync(lockPath)) continue;
    try { rmSync(lockPath,{force:true}); removed.push(lockPath); } catch {}
  }
  return {removed};
}

async function defaultKillProcess(pid) {
  if (!pid) return;
  if (process.platform==='win32') {
    try { spawnSync('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:5000}); } catch {}
  } else { try { process.kill(pid,'SIGTERM'); } catch {} }
}

async function resetOwnedBrowserState({
  profilePath='',
  extraProfilePaths=[],
  listCommandLines,
  killProcess,
  pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  timeoutMs=RESET_HARD_TIMEOUT_MS,
  log=()=>{},
  now=Date.now,
  readdirSync=fs.readdirSync
}={}) {
  if (!String(profilePath||'').trim()) throw Object.assign(new Error('缺少千问浏览器配置目录，未执行清理。'),{code:'LUMI-BROWSER-RESET'});
  const profiles=[...new Set([...listRelatedProfilePaths(profilePath,{readdirSync}),...extraProfilePaths].map(item=>path.resolve(String(item))).filter(Boolean))];
  const budget=Math.max(200,Math.min(Number(timeoutMs)||RESET_HARD_TIMEOUT_MS,RESET_HARD_TIMEOUT_MS));
  const deadline=now()+budget;
  const remaining=()=>Math.max(50,deadline-now());
  async function collectLines() {
    const opts={timeoutMs:Math.min(LIST_TIMEOUT_MS,remaining())};
    if (!listCommandLines) {
      try { return [].concat(await Promise.resolve(listProfileCommandLines(profiles,opts))||[]); } catch { return []; }
    }
    const lines=[];
    for (const profile of profiles) {
      if (now()>=deadline) break;
      try { lines.push(...[].concat(await Promise.resolve(listCommandLines(profile,opts))||[])); } catch {}
    }
    return lines;
  }
  const initial=profilePids(await collectLines());
  const kill=killProcess||defaultKillProcess;
  const killed=[];
  for (const pid of initial) { await kill(pid); killed.push(pid); }
  if (killed.length) log('已结束占用千问配置的浏览器进程：'+killed.join(', ')+'。');
  let leftover=[];
  if (initial.length) {
    while (now()<deadline) {
      leftover=profilePids(await collectLines());
      if (!leftover.length) break;
      const wait=Math.min(200,remaining());
      if (wait<=0) break;
      await pause(wait);
    }
  }
  const removed=[];
  for (const profile of profiles) removed.push(...removeRuntimeLocks(profile).removed);
  if (removed.length) log('已清除千问运行时锁：'+removed.map(item=>path.basename(item)).join(', ')+'。登录 Cookie 与 Login Data 已保留。');
  else if (!killed.length) log('千问配置没有需要清理的旧进程或运行时锁，登录数据已保留。');
  if (leftover.length) throw Object.assign(new Error('已尝试清理千问浏览器，但仍有进程占用配置（PID '+leftover.join(', ')+'）。请稍后重试转写，登录状态仍保留。'),{code:'LUMI-BROWSER-RESET'});
  return {killed,removedLocks:removed,profiles};
}

module.exports={
  QIANWEN_LOGIN_PORT,
  RUNTIME_LOCK_FILES,
  LOGIN_DATA_FILES,
  chooseChromeSession,
  collectProfileDebugPorts,
  readDevToolsActivePort,
  profileLockPresent,
  chromeDebugArgs,
  listProfileCommandLines,
  mainBrowserPids,
  profilePids,
  listRelatedProfilePaths,
  removeRuntimeLocks,
  resetOwnedBrowserState,
  isCdpHttpStatus,
  probeCdpUrl,
  inspectCdpPort,
  isQianwenCdpIdentity,
  allocateEphemeralPort,
  resolvePlaywrightChromium,
  resolveChromeExecutable,
  chooseQianwenDebugPort,
  findReusableCdpUrl
};
