using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace LumiSharePackager
{
    internal sealed class PackageResult
    {
        public string Version { get; set; }
        public string ShareDir { get; set; }
        public string ZipPath { get; set; }
        public string Sha256Path { get; set; }
        public string Sha256 { get; set; }
        public int FileCount { get; set; }
        public long DirBytes { get; set; }
        public long ZipBytes { get; set; }
    }

    internal static class PackagerCore
    {
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
        private static readonly string[] RuntimeDirs = { "assets", "lib", "ui", "runtimes" };
        private static readonly string[] WebViewDlls =
        {
            "Microsoft.Web.WebView2.Core.dll",
            "Microsoft.Web.WebView2.WinForms.dll",
            "Microsoft.Web.WebView2.Wpf.dll",
            "WebView2Loader.dll"
        };
        private static readonly string[] ScriptExts = { ".js", ".cjs", ".ps1" };
        private static readonly string[] ForbiddenZipFragments =
        {
            ".WebView2/", "/host/", "/tests/", "/docs/", "/release-tools/",
            ".pdb", ".lumi-state", "打包为纯净分享版.exe", "release-manifest.json"
        };

        public static string DetectVersion(string appRoot)
        {
            string verFile = Path.Combine(appRoot, "VERSION");
            if (!File.Exists(verFile))
                throw new InvalidOperationException("未在当前目录找到 VERSION 文件，请把本工具放在 Lumi 助手程序根目录下运行。");
            string ver = File.ReadAllText(verFile, Encoding.UTF8).Trim();
            if (string.IsNullOrWhiteSpace(ver) || !Regex.IsMatch(ver, @"^[0-9]+(\.[0-9]+){1,3}$"))
                throw new InvalidOperationException("VERSION 文件格式无效：" + ver);
            return ver;
        }

        public static PackageResult Run(string appRoot, string outputParentDir, Action<int, string> onProgress)
        {
            Action<int, string> report = (pct, msg) =>
            {
                if (onProgress != null) onProgress(pct, msg);
            };

            string version = DetectVersion(appRoot);
            string exeName = "lumi助手_V" + version + ".exe";
            string mainExePath = Path.Combine(appRoot, exeName);
            if (!File.Exists(mainExePath))
                throw new FileNotFoundException("未找到主程序文件：" + exeName, mainExePath);

            string shareFolderName = "Lumi助手_V" + version + "_纯净分享版";
            string shareDir = Path.Combine(outputParentDir, shareFolderName);
            string zipPath = Path.Combine(outputParentDir, shareFolderName + ".zip");
            string shaPath = zipPath + ".sha256";

            report(5, "检测到版本 V" + version + "，准备目标目录：" + shareDir);
            Directory.CreateDirectory(outputParentDir);

            if (Directory.Exists(shareDir))
            {
                report(10, "清理旧的同名分享目录...");
                Directory.Delete(shareDir, true);
            }
            if (File.Exists(zipPath)) File.Delete(zipPath);
            if (File.Exists(shaPath)) File.Delete(shaPath);
            Directory.CreateDirectory(shareDir);

            report(15, "收集纯净运行时文件（自动排除源码、测试、调试符号与缓存）...");
            var copiedFiles = new List<string>();

            // 1. Copy runtime directories
            foreach (string dirName in RuntimeDirs)
            {
                string srcDir = Path.Combine(appRoot, dirName);
                if (!Directory.Exists(srcDir)) continue;
                foreach (string srcFile in Directory.GetFiles(srcDir, "*", SearchOption.AllDirectories))
                {
                    if (ShouldSkipSubFile(srcDir, srcFile)) continue;
                    string rel = GetRelativePath(appRoot, srcFile);
                    string dstFile = Path.Combine(shareDir, rel);
                    Directory.CreateDirectory(Path.GetDirectoryName(dstFile));
                    File.Copy(srcFile, dstFile, true);
                    copiedFiles.Add(dstFile);
                }
            }

            // 2. Copy root runtime binaries & scripts
            var rootTargets = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "VERSION",
                "lumi助手_V" + version + ".exe",
                "lumi助手_V" + version + ".dll",
                "lumi助手_V" + version + ".deps.json",
                "lumi助手_V" + version + ".runtimeconfig.json"
            };
            foreach (string dll in WebViewDlls) rootTargets.Add(dll);

            foreach (string srcFile in Directory.GetFiles(appRoot, "*", SearchOption.TopDirectoryOnly))
            {
                string name = Path.GetFileName(srcFile);
                string ext = Path.GetExtension(srcFile).ToLowerInvariant();
                bool include = rootTargets.Contains(name) || ScriptExts.Contains(ext);
                if (!include) continue;
                if (name.Equals("打包为纯净分享版.exe", StringComparison.OrdinalIgnoreCase)) continue;
                string dstFile = Path.Combine(shareDir, name);
                File.Copy(srcFile, dstFile, true);
                copiedFiles.Add(dstFile);
            }

            report(45, "生成新手上手说明书、一键环境安装器与快捷启动脚本...");
            string toolsDir = Path.Combine(shareDir, "tools");
            Directory.CreateDirectory(toolsDir);

            string guidePath = Path.Combine(shareDir, "0_新手必看_3分钟上手说明书.html");
            string installBatPath = Path.Combine(shareDir, "1_首次使用点我_一键安装环境.bat");
            string launchBatPath = Path.Combine(shareDir, "2_启动_Lumi助手.bat");
            string setupPs1Path = Path.Combine(toolsDir, "setup-env.ps1");

            File.WriteAllText(guidePath, BuildGuideHtml(version, exeName), Utf8NoBom);
            File.WriteAllText(installBatPath, BuildInstallBat(version), Utf8NoBom);
            File.WriteAllText(launchBatPath, BuildLaunchBat(exeName), Utf8NoBom);
            File.WriteAllText(setupPs1Path, BuildSetupPs1(version, exeName), Utf8NoBom);

            copiedFiles.Add(guidePath);
            copiedFiles.Add(installBatPath);
            copiedFiles.Add(launchBatPath);
            copiedFiles.Add(setupPs1Path);

            report(62, "执行零隐私泄露校验（扫描敏感 API Key 与非分享文件）...");
            VerifyNoSecretLeak(copiedFiles);

            report(75, "正在压缩生成纯净分享版 ZIP（" + copiedFiles.Count + " 个文件）...");
            ZipFile.CreateFromDirectory(shareDir, zipPath, CompressionLevel.Optimal, true, Encoding.UTF8);

            report(90, "校验 ZIP 完整性并生成 SHA-256 指纹...");
            VerifyZipIntegrity(zipPath, shareFolderName, exeName);
            string sha256 = ComputeSha256(zipPath);
            File.WriteAllText(shaPath, sha256 + "  " + Path.GetFileName(zipPath) + "\n", Utf8NoBom);

            long dirBytes = copiedFiles.Sum(p => new FileInfo(p).Length);
            long zipBytes = new FileInfo(zipPath).Length;

            report(100, "打包完成！零个人数据、零隐私泄露，可直接分享。");
            return new PackageResult
            {
                Version = version,
                ShareDir = shareDir,
                ZipPath = zipPath,
                Sha256Path = shaPath,
                Sha256 = sha256,
                FileCount = copiedFiles.Count,
                DirBytes = dirBytes,
                ZipBytes = zipBytes
            };
        }

        private static bool ShouldSkipSubFile(string baseDir, string fullPath)
        {
            string rel = GetRelativePath(baseDir, fullPath).Replace('\\', '/');
            if (rel.IndexOf("__pycache__/", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            if (rel.IndexOf(".git/", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            string ext = Path.GetExtension(fullPath).ToLowerInvariant();
            if (ext == ".pdb" || ext == ".bak" || ext == ".tmp" || ext == ".part") return true;
            return false;
        }

        private static string GetRelativePath(string rootDir, string filePath)
        {
            string normRoot = Path.GetFullPath(rootDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string normFile = Path.GetFullPath(filePath);
            if (!normFile.StartsWith(normRoot, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("文件路径超出根目录：" + filePath);
            return normFile.Substring(normRoot.Length);
        }

        private static void VerifyNoSecretLeak(List<string> files)
        {
            string secret = TryReadLocalApiKey();
            if (string.IsNullOrEmpty(secret) || secret.Length < 16) return;
            byte[] needle = Encoding.UTF8.GetBytes(secret);
            foreach (string file in files)
            {
                byte[] data = File.ReadAllBytes(file);
                if (ContainsBytes(data, needle))
                    throw new InvalidOperationException("检测到敏感密钥泄露风险，已中止打包：" + Path.GetFileName(file));
            }
        }

        private static string TryReadLocalApiKey()
        {
            try
            {
                string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                string cfgPath = Path.Combine(appData, "QianwenWebViewV2", "config.json");
                if (!File.Exists(cfgPath)) return string.Empty;
                string json = File.ReadAllText(cfgPath, Encoding.UTF8);
                var m = Regex.Match(json, "\"aiApiKey\"\\s*:\\s*\"([^\"]+)\"");
                return m.Success ? m.Groups[1].Value.Trim() : string.Empty;
            }
            catch
            {
                return string.Empty;
            }
        }

        private static bool ContainsBytes(byte[] haystack, byte[] needle)
        {
            if (needle.Length == 0 || haystack.Length < needle.Length) return false;
            int limit = haystack.Length - needle.Length;
            for (int i = 0; i <= limit; i++)
            {
                bool match = true;
                for (int j = 0; j < needle.Length; j++)
                {
                    if (haystack[i + j] != needle[j]) { match = false; break; }
                }
                if (match) return true;
            }
            return false;
        }

        private static void VerifyZipIntegrity(string zipPath, string shareFolderName, string exeName)
        {
            bool hasExe = false;
            using (ZipArchive archive = ZipFile.OpenRead(zipPath))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string name = entry.FullName.Replace('\\', '/');
                    foreach (string bad in ForbiddenZipFragments)
                    {
                        if (name.IndexOf(bad, StringComparison.OrdinalIgnoreCase) >= 0)
                            throw new InvalidOperationException("压缩包中检测到禁止包含的条目：" + name);
                    }
                    if (name.Equals(shareFolderName + "/" + exeName, StringComparison.OrdinalIgnoreCase))
                        hasExe = true;
                }
            }
            if (!hasExe)
                throw new InvalidOperationException("压缩包完整性校验失败：缺少主程序 " + exeName);
        }

        private static string ComputeSha256(string filePath)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(filePath))
            {
                byte[] hash = sha.ComputeHash(stream);
                var sb = new StringBuilder(hash.Length * 2);
                foreach (byte b in hash) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        private static string BuildInstallBat(string version)
        {
            return string.Join("\r\n", new[]
            {
                "@echo off",
                "chcp 65001 >nul",
                "title Lumi 助手 V" + version + " - 首次使用一键环境安装器",
                "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"%~dp0tools\\setup-env.ps1\" -AppRoot \"%~dp0.\"",
                "pause"
            }) + "\r\n";
        }

        private static string BuildLaunchBat(string exeName)
        {
            return string.Join("\r\n", new[]
            {
                "@echo off",
                "chcp 65001 >nul",
                "cd /d \"%~dp0\"",
                "if not exist \"%~dp0" + exeName + "\" (",
                "  echo 未找到 " + exeName + "，请确保已完整解压整个压缩包后再运行！",
                "  pause",
                "  exit /b 1",
                ")",
                "start \"\" \"%~dp0" + exeName + "\"",
                "exit /b 0"
            }) + "\r\n";
        }

        private static string BuildSetupPs1(string version, string exeName)
        {
            return @"param(
  [string]$AppRoot = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Refresh-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $localTools = Join-Path $env:LOCALAPPDATA 'LumiAssistant\tools'
  $appTools = Join-Path $AppRoot 'tools'
  $extra = @($appTools, $localTools, ""$env:ProgramFiles\nodejs"", ""$env:APPDATA\npm"") | Where-Object { Test-Path $_ }
  $parts = @()
  foreach ($p in ($extra + ($machine -split ';') + ($user -split ';'))) {
    if ($p -and ($parts -notcontains $p)) { $parts += $p }
  }
  $env:Path = ($parts -join ';')
}

function Has-Cmd([string]$name) {
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Has-DotNet8Desktop {
  if (-not (Has-Cmd 'dotnet')) { return $false }
  $out = (& dotnet --list-runtimes 2>$null) -join ""`n""
  return ($out -match 'Microsoft\.WindowsDesktop\.App\s+8\.')
}

function Find-Chrome {
  $candidates = @(
    ""$env:ProgramFiles\Google\Chrome\Application\chrome.exe"",
    ""${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"",
    ""$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe""
  )
  return ($candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1)
}

function Has-Playwright {
  $deps = Join-Path $env:LOCALAPPDATA 'LumiAssistant\deps\node_modules\playwright-core\package.json'
  $local1 = Join-Path $AppRoot 'node_modules\playwright-core\package.json'
  $local2 = Join-Path $AppRoot 'node_modules\playwright\package.json'
  $npm1 = Join-Path $env:APPDATA 'npm\node_modules\playwright-core\package.json'
  $npm2 = Join-Path $env:APPDATA 'npm\node_modules\playwright\package.json'
  return ($deps, $local1, $local2, $npm1, $npm2 | Where-Object { Test-Path $_ }).Count -gt 0
}

function Try-WingetInstall([string]$id, [string]$label) {
  if (-not (Has-Cmd 'winget')) {
    Write-Host ""  [提示] 当前系统未内置 winget，请稍后按提示手动下载安装 $label。"" -ForegroundColor Yellow
    return $false
  }
  Write-Host ""  正在通过 Windows 官方 winget 安装 $label（请稍候，如弹出确认窗口请点同意）..."" -ForegroundColor Cyan
  & winget install --id $id -e --source winget --accept-source-agreements --accept-package-agreements
  Refresh-SessionPath
  return ($LASTEXITCODE -eq 0)
}

Clear-Host
Write-Host ""============================================================ "" -ForegroundColor DarkYellow
Write-Host ""   Lumi 助手 V" + version + @" · 首次使用一键环境检测与自动安装器"" -ForegroundColor Yellow
Write-Host ""============================================================ "" -ForegroundColor DarkYellow
Write-Host """"
Write-Host ""本工具会自动检查并安装运行所需的 6 项基础组件，全程安全无广告。"" -ForegroundColor Gray
Write-Host """"

Refresh-SessionPath

Write-Host ""[1/6] 检查 .NET 8 桌面运行时..."" -ForegroundColor White
if (Has-DotNet8Desktop) {
  Write-Host ""  [OK] .NET 8 桌面运行时已就绪"" -ForegroundColor Green
} else {
  Write-Host ""  [!] 未检测到 .NET 8 桌面运行时，正在自动安装..."" -ForegroundColor Yellow
  Try-WingetInstall 'Microsoft.DotNet.DesktopRuntime.8' '.NET 8 桌面运行时' | Out-Null
  if (Has-DotNet8Desktop) {
    Write-Host ""  [OK] .NET 8 桌面运行时安装成功"" -ForegroundColor Green
  } else {
    Write-Host ""  [X] 请手动下载安装：https://dotnet.microsoft.com/zh-cn/download/dotnet/8.0（选择 Windows 桌面运行时 x64）"" -ForegroundColor Red
  }
}

Write-Host ""[2/6] 检查 Node.js (v18+)..."" -ForegroundColor White
$nodeOk = $false
if (Has-Cmd 'node') {
  $verText = (& node -v 2>$null)
  if ($verText -match '^v(\d+)\.') {
    if ([int]$Matches[1] -ge 18) { $nodeOk = $true }
  }
}
if ($nodeOk) {
  Write-Host ""  [OK] Node.js 已就绪 ($verText)"" -ForegroundColor Green
} else {
  Write-Host ""  [!] 未检测到 Node.js 18+，正在自动安装..."" -ForegroundColor Yellow
  Try-WingetInstall 'OpenJS.NodeJS.LTS' 'Node.js LTS' | Out-Null
  Refresh-SessionPath
  if (Has-Cmd 'node') {
    Write-Host ""  [OK] Node.js 安装成功 ($(& node -v 2>$null))"" -ForegroundColor Green
  } else {
    Write-Host ""  [X] 请手动下载安装：https://nodejs.org/zh-cn"" -ForegroundColor Red
  }
}

Write-Host ""[3/6] 检查 Google Chrome 浏览器..."" -ForegroundColor White
if (Find-Chrome) {
  Write-Host ""  [OK] Chrome 已就绪"" -ForegroundColor Green
} else {
  Write-Host ""  [!] 未检测到 Google Chrome，正在自动安装..."" -ForegroundColor Yellow
  Try-WingetInstall 'Google.Chrome' 'Google Chrome' | Out-Null
  if (Find-Chrome) {
    Write-Host ""  [OK] Chrome 安装成功"" -ForegroundColor Green
  } else {
    Write-Host ""  [X] 请手动下载安装 Google Chrome：https://www.google.com/chrome/"" -ForegroundColor Red
  }
}

Write-Host ""[4/6] 检查 yt-dlp 视频与音频下载引擎..."" -ForegroundColor White
if (Has-Cmd 'yt-dlp') {
  Write-Host ""  [OK] yt-dlp 已就绪"" -ForegroundColor Green
} else {
  Write-Host ""  [!] 未检测到 yt-dlp，正在自动安装..."" -ForegroundColor Yellow
  Try-WingetInstall 'yt-dlp.yt-dlp' 'yt-dlp' | Out-Null
  if (-not (Has-Cmd 'yt-dlp')) {
    try {
      $toolsDir = Join-Path $AppRoot 'tools'
      New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
      $ytTarget = Join-Path $toolsDir 'yt-dlp.exe'
      Write-Host ""  尝试直接下载便携版 yt-dlp.exe 到程序 tools 目录..."" -ForegroundColor Cyan
      Invoke-WebRequest -Uri 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' -OutFile $ytTarget -UseBasicParsing -TimeoutSec 45
      Refresh-SessionPath
    } catch {}
  }
  if (Has-Cmd 'yt-dlp') {
    Write-Host ""  [OK] yt-dlp 安装成功"" -ForegroundColor Green
  } else {
    Write-Host ""  [X] 请手动下载 yt-dlp.exe 放到本软件的 tools 文件夹内：https://github.com/yt-dlp/yt-dlp/releases"" -ForegroundColor Red
  }
}

Write-Host ""[5/6] 检查 FFmpeg / FFprobe 音视频处理引擎..."" -ForegroundColor White
if ((Has-Cmd 'ffmpeg') -and (Has-Cmd 'ffprobe')) {
  Write-Host ""  [OK] FFmpeg & FFprobe 已就绪"" -ForegroundColor Green
} else {
  Write-Host ""  [!] 未检测到 FFmpeg，正在自动安装..."" -ForegroundColor Yellow
  Try-WingetInstall 'Gyan.FFmpeg' 'FFmpeg' | Out-Null
  Refresh-SessionPath
  if ((Has-Cmd 'ffmpeg') -and (Has-Cmd 'ffprobe')) {
    Write-Host ""  [OK] FFmpeg & FFprobe 安装成功"" -ForegroundColor Green
  } else {
    Write-Host ""  [X] 请手动安装 FFmpeg 后将 ffmpeg.exe 和 ffprobe.exe 放入 tools 文件夹。"" -ForegroundColor Red
  }
}

Write-Host ""[6/6] 检查 Playwright 网页自动化驱动（复用本机 Chrome，无需重复下载浏览器）..."" -ForegroundColor White
if (Has-Playwright) {
  Write-Host ""  [OK] Playwright 驱动已就绪"" -ForegroundColor Green
} elseif (Has-Cmd 'npm') {
  $depsDir = Join-Path $env:LOCALAPPDATA 'LumiAssistant\deps'
  New-Item -ItemType Directory -Force -Path $depsDir | Out-Null
  $env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
  Write-Host ""  正在安装轻量驱动 playwright-core 到 $depsDir ..."" -ForegroundColor Cyan
  & npm --prefix $depsDir install --no-audit --no-fund --registry=https://registry.npmmirror.com playwright-core
  if (-not (Has-Playwright)) {
    & npm --prefix $depsDir install --no-audit --no-fund playwright-core
  }
  if (Has-Playwright) {
    Write-Host ""  [OK] Playwright 驱动安装成功"" -ForegroundColor Green
  } else {
    Write-Host ""  [X] Playwright 驱动安装失败，请检查网络连接后重试运行本脚本。"" -ForegroundColor Red
  }
} else {
  Write-Host ""  [X] 需要先完成 Node.js 安装后再重新运行本脚本，以安装 Playwright 驱动。"" -ForegroundColor Red
}

Write-Host """"
Write-Host ""============================================================ "" -ForegroundColor DarkYellow
$allReady = (Has-DotNet8Desktop) -and (Has-Cmd 'node') -and [bool](Find-Chrome) -and (Has-Cmd 'yt-dlp') -and (Has-Cmd 'ffmpeg') -and (Has-Playwright)
if ($allReady) {
  Write-Host ""  [OK] 全部 6 项运行环境已就绪！现在就可以启动 Lumi 助手 V" + version + @" 了。"" -ForegroundColor Green
  Write-Host ""============================================================ "" -ForegroundColor DarkYellow
  Write-Host """"
  $ans = Read-Host ""直接按回车立即启动 Lumi 助手（输入 N 退出）""
  if ($ans -notin @('n', 'N')) {
    $exe = Join-Path $AppRoot '" + exeName + @"'
    if (Test-Path $exe) { Start-Process -FilePath $exe -WorkingDirectory $AppRoot }
  }
} else {
  Write-Host ""  [!] 有部分组件尚未安装完成，请按上方红色提示处理后再运行一次本脚本。"" -ForegroundColor Yellow
  Write-Host ""  提示：如果刚刚新装了 Node.js / FFmpeg，关闭本窗口重新双击运行一次即可刷新环境变量。"" -ForegroundColor Cyan
  Write-Host ""============================================================ "" -ForegroundColor DarkYellow
}
";
        }

        private static string BuildGuideHtml(string version, string exeName)
        {
            return @"<!DOCTYPE html>
<html lang=""zh-CN"">
<head>
<meta charset=""utf-8""/>
<meta name=""viewport"" content=""width=device-width, initial-scale=1.0""/>
<title>Lumi 助手 V" + version + @" · 3 分钟新手上手说明书</title>
<style>
  :root {
    --paper: #f6f6f2; --sheet: #ffffff; --ink: #1e242b; --muted: #5f6874;
    --line: #e4e5e0; --gold: #9a742e; --gold-soft: #faf5e8; --green: #15803d; --green-soft: #ecfdf5;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--paper); color: var(--ink); font-family: ""Microsoft YaHei UI"", ""Segoe UI"", system-ui, sans-serif; line-height: 1.75; padding: 28px 16px 64px; }
  .wrap { max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
  .hero { background: var(--sheet); border: 1px solid var(--line); border-top: 4px solid var(--gold); border-radius: 16px; padding: 28px 30px; }
  .hero-badge { display: inline-block; padding: 3px 10px; border-radius: 999px; background: var(--gold-soft); color: var(--gold); font-size: 12px; font-weight: 700; margin-bottom: 10px; }
  h1 { margin: 0 0 8px; font-size: 26px; }
  .hero p { margin: 0; color: var(--muted); font-size: 15px; }
  .card { background: var(--sheet); border: 1px solid var(--line); border-radius: 14px; padding: 22px 26px; }
  h2 { margin: 0 0 14px; font-size: 18px; }
  .step-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
  .step-box { border: 1px solid var(--line); border-radius: 12px; padding: 15px 16px; background: #fcfcfb; }
  .step-num { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 50%; background: var(--gold); color: #fff; font-size: 13px; font-weight: 700; margin-bottom: 8px; }
  .step-box h3 { margin: 0 0 6px; font-size: 15px; }
  .step-box p { margin: 0; font-size: 13px; color: var(--muted); }
  .cmd { display: inline-block; padding: 2px 7px; border-radius: 6px; background: #f1f5f9; color: #0f172a; font-family: Consolas, monospace; font-size: 12.5px; font-weight: 600; }
  .feature-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .feat { border: 1px solid var(--line); border-radius: 11px; padding: 14px 16px; background: #fff; }
  .feat strong { display: block; margin-bottom: 4px; font-size: 14.5px; }
  .feat p { margin: 0; font-size: 13px; color: var(--muted); }
  .tip { margin-top: 12px; padding: 12px 15px; border-radius: 10px; background: var(--green-soft); border: 1px solid #bbf7d0; color: var(--green); font-size: 13.5px; }
  details { border-top: 1px solid #eef0f3; padding: 12px 0; }
  details:first-of-type { border-top: 0; padding-top: 4px; }
  summary { cursor: pointer; font-weight: 600; font-size: 14px; }
  details p { margin: 8px 0 0; font-size: 13.5px; color: var(--muted); }
  @media (max-width: 720px) { .step-grid, .feature-grid { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class=""wrap"">
  <section class=""hero"">
    <span class=""hero-badge"">Lumi 助手 V" + version + @" 正式版 · 纯净分享版（零个人数据）</span>
    <h1>3 分钟轻松上手 Lumi 助手</h1>
    <p>集「多平台音视频下载 → 千问/本地 Whisper 转写 → AI 深度文章与交互图解 → 知识归档阅读 → 博主自动追更 → 无损 FLAC 音乐播放器 → 全局剪贴板无感捕获」于一体的全能桌面效率工具。全程离屏后台静默运行，不弹窗、不抢焦点。</p>
  </section>

  <section class=""card"">
    <h2>第一步：三步傻瓜式启动</h2>
    <div class=""step-grid"">
      <div class=""step-box"">
        <span class=""step-num"">1</span>
        <h3>先完整解压，再点安装器</h3>
        <p>请先把整个压缩包解压到一个固定文件夹（如 <code>D:\Lumi助手</code>），然后双击运行 <span class=""cmd"">1_首次使用点我_一键安装环境.bat</span>，自动检测并安装所需基础环境。</p>
      </div>
      <div class=""step-box"">
        <span class=""step-num"">2</span>
        <h3>双击启动软件</h3>
        <p>环境全绿后直接按回车，或双击文件夹里的 <span class=""cmd"">2_启动_Lumi助手.bat</span>（或直接打开 <span class=""cmd"">" + exeName + @"</span>）。</p>
      </div>
      <div class=""step-box"">
        <span class=""step-num"">3</span>
        <h3>跟着 4 步向导完成配置</h3>
        <p>首次打开会自动弹出「4 步新手引导向导」：体检 → 选保存目录 &amp; AI 方式 → 登录千问 → 完成！之后全流程全部在后台静默自动完成。</p>
      </div>
    </div>
    <div class=""tip"">小贴士：请务必先「解压到文件夹」再运行，不要在压缩包预览窗口里直接双击 exe！</div>
  </section>

  <section class=""card"">
    <h2>第二步：核心功能速览</h2>
    <div class=""feature-grid"">
      <div class=""feat"">
        <strong>1. 全局剪贴板无感捕获（零切屏入队）</strong>
        <p>在任意软件复制 B 站、小宇宙、YouTube、fs.blog、网易云链接时，右下角滑出 4 秒零焦点浮条，支持 <code>Alt+1/2/3</code> 一键静默生成深度长文、交互学习页或研报摘要。</p>
      </div>
      <div class=""feat"">
        <strong>2. 下载 / 转写 / AI 深度文章与模板库</strong>
        <p>内置 4 套提示词模板并支持自定义与按博主绑定；支持千问云端转写与本地 faster-whisper 兜底；支持通用 API、Gemini 网页版与 DeepSeek 网页版。</p>
      </div>
      <div class=""feat"">
        <strong>3. 知识归档与内置交互阅读器</strong>
        <p>支持原文全文检索高亮、收藏与标签管理、沙箱内置阅读交互式 HTML，以及多选 2~10 篇原文一键合并生成跨篇专题综述。</p>
      </div>
      <div class=""feat"">
        <strong>4. 博主监控 + 无损 FLAC 音乐空间</strong>
        <p>内置 56 位精选博主一键关注与每 20 分钟自动追更；支持 B 站/网易云搜歌转本地无损 FLAC、恒定响度均衡、10 段 EQ 音效工作台与 4 种 60fps 实时频谱。</p>
      </div>
    </div>
  </section>

  <section class=""card"">
    <h2>常见问题（FAQ）</h2>
    <details open>
      <summary>1. 新手选哪种 AI 引擎最省心？</summary>
      <p>推荐首选「<strong>通用 API</strong>」（如 DeepSeek API / OpenAI / 硅基流动 / 本地 Ollama）：填一次 API 地址、Key 和模型名即可全自动高速出稿。若使用「Gemini 网页版」或「DeepSeek 网页版」，在设置页点击登录按钮完成一次登录即可。</p>
    </details>
    <details>
      <summary>2. 点右上角「×」后软件去哪了？怎么彻底退出？</summary>
      <p>为了避免误关打断后台下载、转写或监控，默认点「×」会缩到 Windows <strong>右下角系统托盘</strong>。双击图标恢复主界面，右键图标可一键启停剪贴板捕获或选择「<strong>彻底退出 Lumi</strong>」。</p>
    </details>
    <details>
      <summary>3. 个人配置、歌单和监控记录保存在哪里？</summary>
      <p>所有个人数据均安全保存在本机：配置与状态在 <code>%APPDATA%\QianwenWebViewV2</code>，WebView2 缓存位于 <code>%LOCALAPPDATA%\LumiAssistant\WebView2</code>，下载文件与 FLAC 音乐保存在你自己选定的输出目录内。</p>
    </details>
  </section>
</div>
</body>
</html>
";
        }
    }

    internal sealed class PackagerForm : Form
    {
        private readonly string _appRoot;
        private readonly TextBox _outBox;
        private readonly ProgressBar _progress;
        private readonly TextBox _logBox;
        private readonly Button _runBtn;
        private readonly Button _browseBtn;
        private readonly Button _openBtn;
        private PackageResult _lastResult;

        public PackagerForm(string appRoot)
        {
            _appRoot = appRoot;
            string version = "未知";
            try { version = "V" + PackagerCore.DetectVersion(appRoot); } catch { }
            string defaultOut = Directory.GetParent(appRoot.TrimEnd('\\', '/')) != null
                ? Directory.GetParent(appRoot.TrimEnd('\\', '/')).FullName
                : appRoot;

            Text = "Lumi 助手 " + version + " · 打包为纯净分享版";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            ClientSize = new Size(560, 390);
            BackColor = Color.FromArgb(248, 248, 245);
            Font = new Font("Microsoft YaHei UI", 9.5f);

            var titleLbl = new Label
            {
                Text = "Lumi 助手 " + version + " · 纯净分享版一键打包",
                Font = new Font("Microsoft YaHei UI", 13f, FontStyle.Bold),
                ForeColor = Color.FromArgb(24, 30, 38),
                Location = new Point(22, 18),
                AutoSize = true
            };
            var subLbl = new Label
            {
                Text = "自动剥离开发源码、测试、调试符号、缓存与个人隐私密钥，生成分享目录与 ZIP 压缩包。",
                ForeColor = Color.FromArgb(95, 104, 116),
                Location = new Point(22, 48),
                Size = new Size(516, 22)
            };

            var outLbl = new Label { Text = "输出到目录：", Location = new Point(22, 82), AutoSize = true };
            _outBox = new TextBox { Text = defaultOut, Location = new Point(22, 104), Size = new Size(428, 26) };
            _browseBtn = new Button { Text = "浏览...", Location = new Point(458, 103), Size = new Size(80, 27) };
            _browseBtn.Click += (s, e) =>
            {
                using (var dlg = new FolderBrowserDialog { SelectedPath = _outBox.Text, Description = "选择纯净分享版的输出父目录" })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK) _outBox.Text = dlg.SelectedPath;
                }
            };

            _progress = new ProgressBar { Location = new Point(22, 144), Size = new Size(516, 20), Minimum = 0, Maximum = 100 };
            _logBox = new TextBox
            {
                Location = new Point(22, 174),
                Size = new Size(516, 150),
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Color.White,
                Font = new Font("Consolas", 9f)
            };

            _runBtn = new Button
            {
                Text = "开始打包纯净分享版",
                Location = new Point(22, 338),
                Size = new Size(190, 34),
                BackColor = Color.FromArgb(154, 116, 46),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat
            };
            _runBtn.FlatAppearance.BorderSize = 0;
            _runBtn.Click += async (s, e) => await StartPackageAsync();

            _openBtn = new Button
            {
                Text = "打开输出位置",
                Location = new Point(224, 338),
                Size = new Size(130, 34),
                Enabled = false
            };
            _openBtn.Click += (s, e) =>
            {
                if (_lastResult != null && File.Exists(_lastResult.ZipPath))
                    Process.Start("explorer.exe", "/select,\"" + _lastResult.ZipPath + "\"");
            };

            var closeBtn = new Button { Text = "关闭", Location = new Point(448, 338), Size = new Size(90, 34) };
            closeBtn.Click += (s, e) => Close();

            Controls.AddRange(new Control[] { titleLbl, subLbl, outLbl, _outBox, _browseBtn, _progress, _logBox, _runBtn, _openBtn, closeBtn });
            AppendLog("源目录：" + _appRoot);
            AppendLog("点击「开始打包纯净分享版」即可生成零隐私的分享目录与 ZIP。");
        }

        private void AppendLog(string text)
        {
            if (InvokeRequired) { BeginInvoke(new Action<string>(AppendLog), text); return; }
            _logBox.AppendText("[" + DateTime.Now.ToString("HH:mm:ss") + "] " + text + Environment.NewLine);
        }

        private async Task StartPackageAsync()
        {
            string outParent = _outBox.Text.Trim();
            if (string.IsNullOrEmpty(outParent))
            {
                MessageBox.Show(this, "请先选择有效的输出目录。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            _runBtn.Enabled = false;
            _browseBtn.Enabled = false;
            _openBtn.Enabled = false;
            _progress.Value = 0;
            _logBox.Clear();
            try
            {
                PackageResult res = await Task.Run(() => PackagerCore.Run(_appRoot, outParent, (pct, msg) =>
                {
                    BeginInvoke(new Action(() =>
                    {
                        _progress.Value = Math.Max(0, Math.Min(100, pct));
                        AppendLog(msg);
                    }));
                }));
                _lastResult = res;
                _openBtn.Enabled = true;
                AppendLog("分享目录：" + res.ShareDir + "（" + (res.DirBytes / 1048576.0).ToString("F2") + " MB）");
                AppendLog("压缩包：" + res.ZipPath + "（" + (res.ZipBytes / 1048576.0).ToString("F2") + " MB）");
                AppendLog("SHA-256：" + res.Sha256);
                MessageBox.Show(this,
                    "纯净分享版打包成功！\n\n" +
                    "分享目录：" + res.ShareDir + "\n" +
                    "压缩包：" + res.ZipPath + "（" + (res.ZipBytes / 1048576.0).ToString("F2") + " MB）\n" +
                    "共包含 " + res.FileCount + " 个纯净运行文件。",
                    "打包完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                AppendLog("打包失败：" + ex.Message);
                MessageBox.Show(this, "打包失败：\n" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                _runBtn.Enabled = true;
                _browseBtn.Enabled = true;
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string appRoot = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            bool silent = false;
            string outParent = Directory.GetParent(appRoot) != null ? Directory.GetParent(appRoot).FullName : appRoot;

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i].Equals("--silent", StringComparison.OrdinalIgnoreCase)) silent = true;
                else if (args[i].Equals("--out", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) outParent = args[++i];
            }

            if (silent)
            {
                try
                {
                    var res = PackagerCore.Run(appRoot, outParent, null);
                    File.WriteAllText(Path.Combine(outParent, "Lumi助手_V" + res.Version + "_纯净分享版.result.json"),
                        "{\"version\":\"" + res.Version + "\",\"files\":" + res.FileCount +
                        ",\"dirBytes\":" + res.DirBytes + ",\"zipBytes\":" + res.ZipBytes +
                        ",\"sha256\":\"" + res.Sha256 + "\"}", new UTF8Encoding(false));
                    return 0;
                }
                catch (Exception ex)
                {
                    try { File.WriteAllText(Path.Combine(outParent, "share-packager-error.txt"), ex.ToString(), new UTF8Encoding(false)); } catch { }
                    return 1;
                }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new PackagerForm(appRoot));
            return 0;
        }
    }
}
