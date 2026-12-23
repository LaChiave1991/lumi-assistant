# Lumi 助手 (Lumi Assistant) V2.2

集「多平台音视频下载 → 超长音频自动拆分转写 → AI 深度文章与交互学习页 → 知识归档阅读 → 博主自动追更 → 无损 FLAC 音乐播放器 → 全局剪贴板无感捕获」于一体的 Windows 桌面效率工具。

- 宿主：`.NET 8 WinForms` + `WebView2`
- 后端与自动化：零第三方 npm 依赖的 `Node.js` 脚本 + 本机 `yt-dlp` / `ffmpeg` / `playwright-core`
- 前端：原生 HTML / CSS / JS / Web Audio / Canvas

## 下载即用（Windows 纯净分享版）

普通用户**无需编译源码**，前往 [Releases](https://github.com/LaChiave1991/lumi-assistant/releases) 下载 **`LumiAssistant-V2.2-Windows-Clean.zip`**（附 `.sha256` 校验文件）：

1. 将整个压缩包完整解压到一个固定目录（如 `D:\Lumi助手`），不要在压缩包预览窗口内直接双击运行。
2. 双击 `1_首次使用点我_一键安装环境.bat`，自动检测并安装 `.NET 8 桌面运行时`、`Node.js 18+`、`Chrome`、`yt-dlp`、`FFmpeg` 与 `playwright-core`。
3. 双击 `2_启动_Lumi助手.bat`（或 `lumi助手_V2.2.exe`），按首次 4 步向导完成配置即可使用。
4. 更多图文说明见解压包内的 `0_新手必看_3分钟上手说明书.html`。

## V2.2 核心特性

- **超长音频自动拆分转写与合并（`lib/audio-segment-splitter.cjs`）**：超过 120 分钟的音频自动按 90 分钟分段转写，支持断点续跑、超时降级重试与自动合并完整 `*_原文.md`。
- **多平台下载与转写**：支持 B 站、小宇宙、YouTube、fs.blog 等；支持千问网页版转写与本地 `faster-whisper` 兜底。
- **AI 深度总结与模板库**：支持通用 OpenAI 兼容 API（DeepSeek / SiliconFlow / Ollama 等）、Gemini 网页版与 DeepSeek 网页版。
- **博主自动追更**：内置公开精选博主推荐，支持 B 站 / 小宇宙 / GitHub / X 监控与文字动态合集 MD 自动归档。
- **无损 FLAC 音乐空间**：支持 B 站 / 网易云搜歌转本地无损 FLAC、多歌单、恒定响度、10 段 EQ 与实时频谱。
- **全局剪贴板无感捕获**：复制链接后零焦点浮条一键静默入队。

详见 [README_V2.2.md](README_V2.2.md)。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `host/` | `.NET 8` WinForms + WebView2 宿主工程（`Lumi.V2.2.csproj`、`Program.cs`、`QueueBridge.cs` 等） |
| `lib/` | 核心业务模块（音频拆分、下载器、监控、飞书桥接、音乐库、任务队列等） |
| `ui/` | 原生前端界面、音乐 DSP 与样式表 |
| `assets/` | 图标与浏览器探测配置 |
| `release-tools/` | 纯净分享版打包器源码（`SharePackager.cs`、`package-v3.py`） |
| `tests/` | 离线单元测试与回归测试（`node --test`） |
| `docs/` | 历次版本设计说明与验收文档（已脱敏） |
| `*.cjs` / `*.js` / `*.ps1` | 队列服务、下载与网页自动化脚本 |

## 本地构建与测试

> 注：本源码仓库不含编译产物（`.exe` / `.dll`）。二进制发行包统一通过 [GitHub Releases](https://github.com/LaChiave1991/lumi-assistant/releases) 分发。

- **编译宿主**（`.NET 8 SDK`）：从 Release 包或 WebView2 SDK 获取 `Microsoft.Web.WebView2.Core.dll`、`Microsoft.Web.WebView2.WinForms.dll` 放到仓库根目录后执行：
  ```powershell
  dotnet build host\Lumi.V2.2.csproj -c Release /p:DebugType=None /p:DebugSymbols=false
  ```
- **运行单元测试**（`Node.js 18+`）：
  ```powershell
  $files = (Get-ChildItem tests\*.test.cjs | Sort-Object Name).FullName
  node --test $files
  ```
  *提示：`tests/v492-export-ui.test.cjs` 需要安装 Playwright 与 Chrome；`tests/v100-release-and-packager.test.cjs` 仅在包含编译产物的发行目录中通过。*

## 隐私与数据说明

- 本仓库与 Windows Release 纯净分享包均**不包含**任何个人 API Key、Cookie、账号配置、聊天记录或本机路径。
- 软件运行时，个人配置与状态仅保存在你的本机：`%APPDATA%\QianwenWebViewV2`；WebView2 缓存位于 `%LOCALAPPDATA%\LumiAssistant\WebView2`。
