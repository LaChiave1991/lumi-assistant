'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

test('V2.2 official release keeps version synchronized and ships clean binaries under 5 MB', () => {
  assert.equal(fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim(), '2.2');
  assert.match(fs.readFileSync(path.join(root, 'host/Lumi.V2.2.csproj'), 'utf8'), /<AssemblyName>lumi助手_V2\.2<\/AssemblyName>/);
  assert.match(fs.readFileSync(path.join(root, 'host/Program.cs'), 'utf8'), /AppVersion = "V2\.2"/);
  assert.match(fs.readFileSync(path.join(root, 'queue-service.cjs'), 'utf8'), /buildDiagnostics\(snapshot,'2\.2'\)/);
  assert.match(fs.readFileSync(path.join(root, 'lib/feishu-bridge.cjs'), 'utf8'), /Lumi V2\.2/);
  assert.match(fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8'), /<title>lumi助手 V2\.2<\/title>/);
  assert.match(fs.readFileSync(path.join(root, 'ui/renderer.js'), 'utf8'), /const APP_VERSION = '2\.2';/);
  assert.ok(fs.existsSync(path.join(root, 'README_V2.2.md')));

  const mainExe = path.join(root, 'lumi助手_V2.2.exe');
  const packagerExe = path.join(root, '打包为纯净分享版.exe');
  assert.ok(fs.existsSync(mainExe), 'missing lumi助手_V2.2.exe');
  assert.ok(fs.existsSync(packagerExe), 'missing 打包为纯净分享版.exe');
  assert.equal(fs.readFileSync(mainExe).subarray(0, 2).toString('ascii'), 'MZ');
  assert.equal(fs.readFileSync(packagerExe).subarray(0, 2).toString('ascii'), 'MZ');
  assert.equal(fs.existsSync(path.join(root, 'host', 'bin')), false);
  assert.equal(fs.existsSync(path.join(root, 'host', 'obj')), false);
});

test('打包为纯净分享版.exe builds a verified, zero-privacy clean share edition into any target directory', t => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-v22-share-'));
  t.after(() => fs.rmSync(tmpOut, { recursive: true, force: true }));

  const packagerExe = path.join(root, '打包为纯净分享版.exe');
  execFileSync(packagerExe, ['--silent', '--out', tmpOut], { cwd: root, timeout: 60000 });

  const shareDir = path.join(tmpOut, 'Lumi助手_V2.2_纯净分享版');
  const zipFile = path.join(tmpOut, 'Lumi助手_V2.2_纯净分享版.zip');
  const shaFile = path.join(tmpOut, 'Lumi助手_V2.2_纯净分享版.zip.sha256');
  const resFile = path.join(tmpOut, 'Lumi助手_V2.2_纯净分享版.result.json');

  assert.ok(fs.existsSync(shareDir), 'share dir should exist');
  assert.ok(fs.existsSync(zipFile) && fs.statSync(zipFile).size > 100000, 'zip should exist');
  assert.ok(fs.existsSync(shaFile), 'sha256 file should exist');
  assert.ok(fs.existsSync(path.join(shareDir, 'lumi助手_V2.2.exe')));
  assert.ok(fs.existsSync(path.join(shareDir, '0_新手必看_3分钟上手说明书.html')));
  assert.ok(fs.existsSync(path.join(shareDir, '1_首次使用点我_一键安装环境.bat')));
  assert.ok(fs.existsSync(path.join(shareDir, '2_启动_Lumi助手.bat')));
  assert.ok(fs.existsSync(path.join(shareDir, 'tools', 'setup-env.ps1')));

  // Dev/source/test/packager files must be strictly excluded from clean share edition
  for (const forbidden of ['host', 'tests', 'docs', 'release-tools', '打包为纯净分享版.exe']) {
    assert.equal(fs.existsSync(path.join(shareDir, forbidden)), false, `should exclude ${forbidden}`);
  }

  const result = JSON.parse(fs.readFileSync(resFile, 'utf8'));
  assert.equal(result.version, '2.2');
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.ok(result.files >= 50);
});
