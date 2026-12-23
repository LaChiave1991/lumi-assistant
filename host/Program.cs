using System.Diagnostics;
using System.Collections.Concurrent;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Net;
using System.Net.Sockets;
using System.Net.Http;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace QianwenWebView;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        string mutexName = @"Local\LumiAssistantV3SingleInstance" + (args.Contains("--release-smoke-test") ? ".IsolatedSmoke" : "");
        using var instance = new Mutex(true, mutexName, out bool firstInstance);
        if (!firstInstance) { MessageBox.Show("已有 Lumi 正在运行（可能在右下角系统托盘中），请先从托盘打开或退出旧版本再启动 V2.2。", "lumi助手 V2.2"); return; }
        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(args));
    }
}

internal sealed class MainForm : Form
{
    private readonly bool releaseSmokeMode;
    private const string AppVersion = "V2.2";
    private const int WM_CLIPBOARDUPDATE = 0x031D;
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool AddClipboardFormatListener(IntPtr hwnd);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RemoveClipboardFormatListener(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    private NotifyIcon? trayIcon;
    private ToolStripMenuItem? trayClipboardMenuItem;
    private bool clipboardListenerActive;
    private ClipboardToastForm? activeClipboardToast;
    private System.Windows.Forms.Timer? clipboardDebounceTimer;
    private readonly ConcurrentDictionary<string, DateTimeOffset> clipboardDedup = new(StringComparer.OrdinalIgnoreCase);
    private bool exitRequested;
    private bool trayHintShown;
    private QueueBridge? queueBridge;
    private readonly WebView2 webView = new();
    private readonly JsonSerializerOptions jsonOptions = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };
    private readonly string rootDir;
    private readonly string uiDir;
    private readonly string configPath;
    private readonly string stateDir;
    private readonly string tasksDir;
    private readonly string qianwenScript;
    private readonly string downloadScript;
    private readonly string helperScript;
    private readonly List<TaskRecord> taskHistory = new();
    private readonly List<LogEntry> recentLogs = new();
    private readonly ConcurrentDictionary<int, Process> runningProcesses = new();
    private readonly ConcurrentDictionary<string, byte> stopRequestedTaskIds = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, byte> childReportedFailureTaskIds = new(StringComparer.OrdinalIgnoreCase);
    private readonly SemaphoreSlim taskGate = new(1, 1);
    private readonly object taskSync = new();
    private readonly AsyncLocal<TaskRecord?> activeTask = new();
    private readonly AsyncLocal<int> activeProgress = new();
    private readonly AsyncLocal<bool> activeCompletionCleanupRequested = new();
    private readonly AsyncLocal<bool> activeChildReportedFailure = new();
    private TaskRecord? currentTask;
    private int nextDebugPort = 9320;

    public MainForm(string[]? args = null)
    {
        releaseSmokeMode = args?.Contains("--release-smoke-test") == true;
        rootDir = ResolveRootDir();
        AugmentProcessPath(rootDir);
        uiDir = Path.Combine(rootDir, "ui");
        qianwenScript = Path.Combine(rootDir, "qianwen-audioread-auto.js");
        downloadScript = Path.Combine(rootDir, "bilibili-download-mp3.ps1");
        helperScript = File.Exists(Path.Combine(rootDir, "download.cjs"))
            ? Path.Combine(rootDir, "download.cjs")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".agents", "skills", "bilibili-downloader", "download.cjs");
        string configDir = Environment.GetEnvironmentVariable("LUMI_V3_CONFIG_DIR") ?? Environment.GetEnvironmentVariable("LUMI_V2_CONFIG_DIR") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "QianwenWebViewV2");
        Directory.CreateDirectory(configDir);
        configPath = Path.Combine(configDir, "config.json");
        stateDir = Path.Combine(configDir, ".lumi-state");
        tasksDir = Path.Combine(stateDir, "tasks");
        Directory.CreateDirectory(tasksDir);
        // V1 task history stays untouched. The V2 queue owns .lumi-state-v2.

        Text = "lumi助手 V2.2";
        Icon = new Icon(Path.Combine(rootDir, "assets", "lumi-icon.ico"));
        Width = 1180;
        Height = 780;
        MinimumSize = new Size(980, 680);
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(webView);
        webView.Dock = DockStyle.Fill;
        if (!releaseSmokeMode) InitializeTrayIcon();
        Load += async (_, _) => await InitializeWebView();
        FormClosing += OnMainFormClosing;
        if (args?.Contains("--release-smoke-test") == true) StartReleaseSmoke();
        if (args?.Contains("--release-live-test") == true) StartLiveProbe();
    }

    private void InitializeTrayIcon()
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add("打开 Lumi 主界面", null, (_, _) => ShowFromTray());
        menu.Items.Add("隐藏到后台托盘", null, (_, _) => HideToTray(false));
        menu.Items.Add("立即检查监控博主", null, async (_, _) =>
        {
            try
            {
                if (queueBridge is null || !queueBridge.IsAvailable) { queueBridge?.Dispose(); queueBridge = new QueueBridge(rootDir, SendEvent); }
                await queueBridge.InvokeAsync("task:monitor-check", default);
            }
            catch (Exception ex) { Log("托盘触发检查失败：" + ex.Message, "error"); }
        });
        trayClipboardMenuItem = new ToolStripMenuItem("全局剪贴板智能捕获")
        {
            CheckOnClick = true,
            Checked = IsClipboardCaptureEnabled()
        };
        trayClipboardMenuItem.Click += (_, _) =>
        {
            try
            {
                var cfg = LoadConfig();
                cfg["clipboardCaptureEnabled"] = trayClipboardMenuItem.Checked;
                SaveConfig(JsonSerializer.SerializeToElement(cfg, jsonOptions));
                Log(trayClipboardMenuItem.Checked ? "已开启全局剪贴板智能捕获（复制支持链接时自动滑出 4 秒浮条）" : "已暂停全局剪贴板智能捕获", "info");
            }
            catch (Exception ex) { Log("切换剪贴板捕获失败：" + ex.Message, "error"); }
        };
        menu.Items.Add(trayClipboardMenuItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("彻底退出 Lumi", null, (_, _) => { exitRequested = true; Close(); });

        trayIcon = new NotifyIcon
        {
            Icon = Icon,
            Text = "lumi助手 V2.2（后台运行中）",
            ContextMenuStrip = menu,
            Visible = true
        };
        trayIcon.DoubleClick += (_, _) =>
        {
            if (Visible && WindowState != FormWindowState.Minimized) HideToTray(false);
            else ShowFromTray();
        };
    }

    private void ShowFromTray()
    {
        if (InvokeRequired) { BeginInvoke(ShowFromTray); return; }
        Show();
        ShowInTaskbar = true;
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    private void HideToTray(bool showTip)
    {
        if (InvokeRequired) { BeginInvoke(() => HideToTray(showTip)); return; }
        Hide();
        ShowInTaskbar = false;
        if (showTip && trayIcon is not null)
        {
            trayHintShown = true;
            try { trayIcon.ShowBalloonTip(2800, "lumi助手 V2.2", "已转入后台静默运行，双击右下角托盘图标可随时打开。", ToolTipIcon.Info); } catch { }
        }
    }

    private void OnMainFormClosing(object? sender, FormClosingEventArgs e)
    {
        if (!releaseSmokeMode && !exitRequested && e.CloseReason == CloseReason.UserClosing)
        {
            var cfg = LoadConfig();
            bool toTray = !cfg.TryGetValue("minimizeToTrayOnClose", out var raw) || raw is not bool b || b;
            if (toTray && trayIcon is not null)
            {
                e.Cancel = true;
                HideToTray(!trayHintShown);
                return;
            }
        }
        if (trayIcon is not null)
        {
            trayIcon.Visible = false;
            trayIcon.Dispose();
            trayIcon = null;
        }
        StopClipboardCapture();
        queueBridge?.Dispose();
        StopCurrentProcess();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        if (!releaseSmokeMode && !clipboardListenerActive)
        {
            try { clipboardListenerActive = AddClipboardFormatListener(Handle); } catch { }
        }
    }

    protected override void OnHandleDestroyed(EventArgs e)
    {
        StopClipboardCapture();
        base.OnHandleDestroyed(e);
    }

    private void StopClipboardCapture()
    {
        try { clipboardDebounceTimer?.Stop(); clipboardDebounceTimer?.Dispose(); clipboardDebounceTimer = null; } catch { }
        try { if (activeClipboardToast is not null && !activeClipboardToast.IsDisposed) activeClipboardToast.Close(); activeClipboardToast = null; } catch { }
        if (clipboardListenerActive)
        {
            clipboardListenerActive = false;
            try { if (IsHandleCreated) RemoveClipboardFormatListener(Handle); } catch { }
        }
    }

    private bool IsClipboardCaptureEnabled()
    {
        var cfg = LoadConfig();
        return !cfg.TryGetValue("clipboardCaptureEnabled", out var raw) || raw is not bool b || b;
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_CLIPBOARDUPDATE && !releaseSmokeMode)
        {
            ScheduleClipboardInspect();
        }
        base.WndProc(ref m);
    }

    private void ScheduleClipboardInspect()
    {
        if (clipboardDebounceTimer is null)
        {
            clipboardDebounceTimer = new System.Windows.Forms.Timer { Interval = 120 };
            clipboardDebounceTimer.Tick += (_, _) =>
            {
                clipboardDebounceTimer?.Stop();
                InspectClipboardNow(forceDemo: false);
            };
        }
        clipboardDebounceTimer.Stop();
        clipboardDebounceTimer.Start();
    }

    private void InspectClipboardNow(bool forceDemo)
    {
        try
        {
            if (releaseSmokeMode) return;
            if (!forceDemo)
            {
                if (!IsClipboardCaptureEnabled()) return;
                if (IsHandleCreated && GetForegroundWindow() == Handle) return;
            }
            string? text = null;
            if (forceDemo)
            {
                text = "【示例播客】https://www.xiaoyuzhoufm.com/episode/6b0e25198006ecbdc5ffe607";
            }
            else if (Clipboard.ContainsText(TextDataFormat.UnicodeText))
            {
                text = Clipboard.GetText(TextDataFormat.UnicodeText);
            }
            var item = ClipboardLinkMatcher.Classify(text);
            if (item is null) return;

            var now = DateTimeOffset.UtcNow;
            if (!forceDemo)
            {
                if (clipboardDedup.TryGetValue(item.DedupKey, out var lastSeen) && (now - lastSeen) < TimeSpan.FromMinutes(5))
                    return;
                clipboardDedup[item.DedupKey] = now;
                if (clipboardDedup.Count > 200)
                {
                    foreach (var pair in clipboardDedup.ToArray())
                        if ((now - pair.Value) >= TimeSpan.FromMinutes(5)) clipboardDedup.TryRemove(pair.Key, out _);
                }
            }

            ShowClipboardToast(item, isDemo: forceDemo);
        }
        catch { }
    }

    private void ShowClipboardToast(ClipboardCaptureItem item, bool isDemo)
    {
        if (InvokeRequired) { BeginInvoke(() => ShowClipboardToast(item, isDemo)); return; }
        try
        {
            if (activeClipboardToast is not null && !activeClipboardToast.IsDisposed)
                activeClipboardToast.Close();
        }
        catch { }

        int durationMs = 4500;
        try
        {
            var cfg = LoadConfig();
            if (cfg.TryGetValue("clipboardToastSeconds", out var rawSec) && rawSec is int s && s is >= 3 and <= 15)
                durationMs = s * 1000;
        }
        catch { }

        activeClipboardToast = new ClipboardToastForm(
            item,
            (captured, action) => isDemo
                ? Task.FromResult($"演示模式 · 已模拟触发「{action}」")
                : ExecuteClipboardActionAsync(captured, action),
            reason =>
            {
                if (reason == "ignore") clipboardDedup[item.DedupKey] = DateTimeOffset.UtcNow;
            },
            durationMs);
        activeClipboardToast.ShowNoActivate();
    }

    private async Task<string> ExecuteClipboardActionAsync(ClipboardCaptureItem item, string action)
    {
        if (queueBridge is null || !queueBridge.IsAvailable)
        {
            queueBridge?.Dispose();
            queueBridge = new QueueBridge(rootDir, SendEvent);
        }
        var cfg = LoadConfig();
        cfg["headless"] = true;
        cfg["deepSeekHeadless"] = true;
        string reqId = "clip-" + Guid.NewGuid().ToString("N")[..12];

        if (action == "music")
        {
            await queueBridge.InvokeAsync("music:add", JsonSerializer.SerializeToElement(new { input = item.Url }, jsonOptions));
            Log($"剪贴板无感捕获：已加入无损音乐库 → {item.Url}", "info");
            return "已静默加入无损音乐库";
        }

        if (action == "monitor")
        {
            var urls = new List<string>();
            if (cfg.TryGetValue("webMonitorUrls", out var existing) && existing is JsonElement je && je.ValueKind == JsonValueKind.Array)
            {
                foreach (var el in je.EnumerateArray())
                {
                    string u = el.GetString() ?? "";
                    if (!string.IsNullOrWhiteSpace(u) && !urls.Contains(u, StringComparer.OrdinalIgnoreCase)) urls.Add(u);
                }
            }
            if (!urls.Contains(item.Url, StringComparer.OrdinalIgnoreCase)) urls.Add(item.Url);
            cfg["webMonitorUrls"] = urls;
            cfg["webMonitorEnabled"] = true;
            SaveConfig(JsonSerializer.SerializeToElement(cfg, jsonOptions));
            await queueBridge.InvokeAsync("task:monitor-configure", default);
            Log($"剪贴板无感捕获：已加入博主监控 → {item.Url}", "info");
            return "已加入博主监控列表";
        }

        var (templateId, label) = action switch
        {
            "learning" => ("vibe-learning", "Vibe Learning 交互学习页"),
            "memo" => ("research-memo", "研报级深度摘要"),
            _ => ("default-article", "深度长文")
        };

        var payload = JsonSerializer.SerializeToElement(new
        {
            input = item.Url,
            mode = "audio",
            config = cfg,
            promptTemplateId = templateId,
            requestId = reqId
        }, jsonOptions);
        await queueBridge.InvokeAsync("task:download-transcribe-ai", payload);
        Log($"剪贴板无感捕获：已静默入队（{label}）→ {item.Url}", "info");
        return $"已静默入队 · {label}";
    }

    private void StartLiveProbe()
    {
        var timer = new System.Windows.Forms.Timer { Interval = 5000 };
        bool busy = false;
        timer.Tick += async (_, _) => {
            if (busy || queueBridge is null) return;
            busy = true;
            try {
                var feishu = await queueBridge.InvokeAsync("feishu:status", default);
                var tasks = await queueBridge.InvokeAsync("tasks:get", default);
                Directory.CreateDirectory(Path.Combine(rootDir, "verification"));
                File.WriteAllText(Path.Combine(rootDir,"verification","v3-live-status.json"), JsonSerializer.Serialize(new { time=DateTimeOffset.Now, feishu, tasks }), Encoding.UTF8);
            } catch(Exception error) { Log("测试状态读取：" + error.Message,"error"); }
            finally { busy = false; }
        };
        FormClosed += (_, _) => timer.Dispose();
        timer.Start();
    }

    private void StartReleaseSmoke()
    {
        var timer = new System.Windows.Forms.Timer { Interval = 1000 };
        bool busy = false;
        int attempts = 0;
        timer.Tick += async (_, _) =>
        {
            if (busy || webView.CoreWebView2 is null) return;
            busy = true;
            try
            {
                attempts++;
                const string script = @"(()=>{
                  if(typeof APP_VERSION==='undefined'||APP_VERSION!=='2.0'||typeof renderTasks!=='function')return null;
                  if(!window.__intervalSmokeStarted){
                    window.__intervalSmokeStarted=true;
                    fillConfig({feishuProgressIntervalSeconds:8,aiProvider:'gemini',geminiBrowser:'edge-dev',geminiThinkingLevel:'medium',videoFormat:'webm',videoResolution:720,videoFps:30,videoBitrateMbps:2.5,videoAnalysisPrompt:'V5.0 isolated video analysis prompt'});
                    const originalSave=api().saveConfig;
                    api().saveConfig=async values=>{
                      try{
                        const saved=await originalSave(values);
                        window.__videoSmokeConfig=await api().getConfig();window.__intervalSmokeSaved=saved.feishuProgressIntervalSeconds;window.__geminiSmokeSaved=saved.aiProvider;
                        window.__browserSmokeSaved=saved.geminiBrowser;
                        const state=await api().getFeishuStatus();window.__intervalSmokeService=state.intervalSeconds;
                        renderFeishuState(state);window.__intervalSmokeReady=true;return saved;
                      }catch(error){window.__intervalSmokeError=error.message;window.__intervalSmokeReady=true;throw error;}
                    };
                    document.querySelector('#saveSettings').click();
                    return null;
                  }
                  if(!window.__intervalSmokeReady)return null;
                  if(!window.__diagnosticSmokeStarted){window.__diagnosticSmokeStarted=true;api().copyDiagnostics(collectConfig()).then(r=>{window.__diagnosticSmokeFile=r.file;window.__diagnosticSmokeReady=true;}).catch(e=>{window.__diagnosticSmokeError=e.message;window.__diagnosticSmokeReady=true;});return null;}
                  if(!window.__diagnosticSmokeReady)return null;
                  renderTasks({tasks:[
                    {id:'smoke-running',title:'作者原标题 A',status:'running',createdAt:'2026-10-13',stage:'AI 全文生成',progressDetail:'AI 正在生成完整文章',outputs:['C:/smoke/作者原标题 A_原文.md']},
                    {id:'smoke-queued',title:'作者原标题 B',status:'queued',createdAt:'2026-10-14',stage:'等待转写',progressDetail:'排队中',outputs:[]},
                    {id:'smoke-finished',title:'作者原标题 C',status:'success',finishedAt:'2026-10-14',stage:'完成',outputs:['C:/smoke/作者原标题 C_原文.md']}
                  ]});
                  return {geminiThinkingLevelSaved:window.__videoSmokeConfig?.geminiThinkingLevel,thinkingLevelOptions:[...document.querySelector('#geminiThinkingLevel').options].map(e=>e.value),videoSettingsSaved:window.__videoSmokeConfig?.videoFormat,videoResolutionSaved:window.__videoSmokeConfig?.videoResolution,videoFpsSaved:window.__videoSmokeConfig?.videoFps,videoBitrateSaved:window.__videoSmokeConfig?.videoBitrateMbps,videoPromptSaved:window.__videoSmokeConfig?.videoAnalysisPrompt,videoSettings:!!document.querySelector('#videoFormat'),videoPrompt:!!document.querySelector('#videoAnalysisPrompt'),videoLocalButton:!!document.querySelector('#analyzeVideoFiles'),taskMenuCount:document.querySelectorAll('.task-more').length,taskActionDialog:!!document.querySelector('#taskActionDialog'),deleteTaskBridge:typeof api().deleteTask==='function',rerunAiBridge:typeof api().rerunAi==='function',diagnosticsFile:window.__diagnosticSmokeFile,diagnosticsError:window.__diagnosticSmokeError||null,geminiBrowser:collectConfig().geminiBrowser,geminiBrowserSaved:window.__browserSmokeSaved,saveToastVisible:!document.querySelector('#settingsToast').hidden,saveToastText:document.querySelector('#settingsToast').textContent,geminiProvider:collectConfig().aiProvider,geminiSaved:window.__geminiSmokeSaved,geminiLogin:!!document.querySelector('#openGeminiLogin'),geminiBridge:typeof api().openGeminiLogin==='function',geminiHintVisible:document.querySelector('#geminiHint')?.style.display!=='none',version:APP_VERSION,title:document.title,cards:document.querySelectorAll('.history-card').length,
                    order:[...document.querySelectorAll('.history-card')].map(e=>e.dataset.taskId),
                    stageDetails:[...document.querySelectorAll('.task-stage')].map(e=>e.textContent),
                    outputs:document.querySelectorAll('.output-open').length,canAdd:!document.querySelector('#downloadAndTranscribe').disabled,
                    intervalInput:Number(document.querySelector('#feishuProgressIntervalSeconds').value),
                    intervalCollected:collectConfig().feishuProgressIntervalSeconds,
                    intervalSaved:window.__intervalSmokeSaved,
                    intervalService:window.__intervalSmokeService,
                    intervalError:window.__intervalSmokeError||null,
                    intervalStep:document.querySelector('#feishuProgressIntervalSeconds').step,
                    intervalEffective:document.querySelector('#feishuIntervalStatus').textContent,
                    iconLoaded:document.querySelector('.brand img')?.naturalWidth>0};
                })()";
                string result = await webView.CoreWebView2.ExecuteScriptAsync(script);
                if (result != "null" && result.Contains("\"version\":\"2.0\""))
                {
                    timer.Stop();
                    Directory.CreateDirectory(Path.Combine(rootDir,"verification"));
                    File.WriteAllText(Path.Combine(rootDir,"verification","v3-gui-smoke.json"), result, Encoding.UTF8);
                    Close();timer.Dispose();return;
                }
                if (attempts >= 40) {timer.Stop();Environment.ExitCode=1;Close();timer.Dispose();}
            }
            catch(Exception error) {timer.Stop();Directory.CreateDirectory(Path.Combine(rootDir,"verification"));File.WriteAllText(Path.Combine(rootDir,"verification","v3-gui-smoke-error.log"),error.ToString());Environment.ExitCode=1;Close();timer.Dispose();}
            finally {busy=false;}
        };
        timer.Start();
    }

    private static string ResolveRootDir()
    {
        string? dir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
        while (!string.IsNullOrWhiteSpace(dir))
        {
            bool hasUi = Directory.Exists(Path.Combine(dir, "ui"));
            bool hasAutomation = File.Exists(Path.Combine(dir, "qianwen-audioread-auto.js"));
            bool hasDownloader = File.Exists(Path.Combine(dir, "bilibili-download-mp3.ps1"));
            if (hasUi && hasAutomation && hasDownloader) return dir;
            dir = Directory.GetParent(dir)?.FullName;
        }
        return AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
    }

    private async Task InitializeWebView()
    {
        string userDataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "LumiAssistant", "WebView2");
        Directory.CreateDirectory(userDataDir);
        var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
        await webView.EnsureCoreWebView2Async(env);
        webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
        webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
        UpdateMusicVirtualHost();
        await webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(BuildBridgeScript());
        webView.Source = new Uri(Path.Combine(uiDir, "index.html"));
    }

    private void UpdateMusicVirtualHost()
    {
        try
        {
            if (webView?.CoreWebView2 is null) return;
            var cfg = LoadConfig();
            string baseDir = cfg.TryGetValue("outputDir", out var outObj) && outObj is string s && !string.IsNullOrWhiteSpace(s) ? s : rootDir;
            string musicDir = Path.Combine(Path.GetFullPath(baseDir), "LumiMusic");
            Directory.CreateDirectory(musicDir);
            webView.CoreWebView2.SetVirtualHostNameToFolderMapping("music.lumi.local", musicDir, CoreWebView2HostResourceAccessKind.Allow);
        }
        catch (Exception ex)
        {
            Log("音乐目录映射失败：" + ex.Message, "error");
        }
    }

    private string BuildBridgeScript()
    {
        return @"
(() => {
  let nextId = 1;
  const pending = new Map();
  const listeners = {};
  function invoke(channel, payload) {
    const id = nextId++;
    chrome.webview.postMessage({ kind: 'invoke', id, channel, payload });
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  }
  chrome.webview.addEventListener('message', event => {
    const msg = event.data || {};
    if (msg.kind === 'response') {
      const item = pending.get(msg.id);
      if (!item) return;
      pending.delete(msg.id);
      msg.ok ? item.resolve(msg.result) : item.reject(new Error(msg.error || '调用失败'));
      return;
    }
    if (msg.kind === 'event') {
      (listeners[msg.channel] || []).forEach(fn => fn(msg.payload));
    }
  });
  function on(channel, callback) {
    listeners[channel] = listeners[channel] || [];
    listeners[channel].push(callback);
  }
  window.qianwen = {
    getConfig: () => invoke('config:get'),
    saveConfig: config => invoke('config:save', config),
    chooseDirectory: () => invoke('dialog:directory'),
    chooseFiles: () => invoke('dialog:files'),
    chooseMarkdownFiles: () => invoke('dialog:markdown-files'),
    openQianwenLogin: () => invoke('open:qianwen-login'),
    openDeepSeekLogin: () => invoke('open:deepseek-login'),
    openGeminiLogin: () => invoke('open:gemini-login'),
    openOutput: dir => invoke('open:output', dir),
    hideToTray: () => invoke('window:hide-to-tray'),
    testClipboardToast: () => invoke('clipboard:test-toast'),
    openPath: path => invoke('open:path', path),
    openFolder: path => invoke('open:folder', path),
    exportFiles: payload => invoke('files:export', payload),
    getVersion: () => invoke('app:version'),
    getTasks: () => invoke('tasks:get'),
    getTaskLogs: (taskId, opts) => invoke('task:logs', { taskId, ...(opts || {}) }),
    getPromptTemplates: () => invoke('prompt:templates'),
    listArchive: payload => invoke('archive:list', payload),
    readArchiveDoc: payload => invoke('archive:read', payload),
    updateArchiveMeta: payload => invoke('archive:meta', payload),
    synthesizeArchive: payload => invoke('archive:synthesize', payload),
    updateYtDlp: () => invoke('system:update-ytdlp'),
    probeWhisper: payload => invoke('system:probe-whisper', payload),
    deleteTask: payload => invoke('task:delete', payload),
    rerunAi: payload => invoke('task:rerun-ai', payload),
    verifySubmission: payload => invoke('task:request-status', payload),
    getFeishuStatus: () => invoke('feishu:status'),
    startFeishu: () => invoke('feishu:start'),
    stopFeishu: () => invoke('feishu:stop'),
    onFeishuState: callback => on('feishu-state', callback),
    getMonitorStatus: () => invoke('task:monitor-status'),
    checkMonitorNow: () => invoke('task:monitor-check'),
    getMonitorVideos: payload => invoke('task:monitor-videos', payload),
    getMonitorRecommendations: payload => invoke('task:monitor-recommendations', payload),
    searchDiscoverCreators: payload => invoke('task:monitor-discover-search', payload),
    resolveMonitorCreator: payload => invoke('task:monitor-resolve-creator', payload),
    onMonitorState: callback => on('monitor-state', callback),
    getMusicState: () => invoke('music:list'),
    addMusicTracks: payload => invoke('music:add', payload),
    removeMusicTrack: payload => invoke('music:remove', payload),
    batchRemoveMusicTracks: payload => invoke('music:batch-remove', payload),
    retryMusicTrack: payload => invoke('music:retry', payload),
    reorderMusicTrack: payload => invoke('music:reorder', payload),
    renameMusicTrack: payload => invoke('music:rename', payload),
    createMusicPlaylist: payload => invoke('music:playlist-create', payload),
    renameMusicPlaylist: payload => invoke('music:playlist-rename', payload),
    deleteMusicPlaylist: payload => invoke('music:playlist-delete', payload),
    addTrackToPlaylist: payload => invoke('music:playlist-add-track', payload),
    removeTrackFromPlaylist: payload => invoke('music:playlist-remove-track', payload),
    setTrackPlaylists: payload => invoke('music:track-set-playlists', payload),
    batchAddTracksToPlaylist: payload => invoke('music:batch-playlist-add', payload),
    batchRemoveTracksFromPlaylist: payload => invoke('music:batch-playlist-remove', payload),
    getBiliAuthStatus: () => invoke('music:bili-auth-status'),
    createBiliQr: () => invoke('music:bili-qr-create'),
    pollBiliQr: payload => invoke('music:bili-qr-poll', payload),
    logoutBili: () => invoke('music:bili-logout'),
    searchBiliMusic: payload => invoke('music:search', payload),
    searchNeteaseMusic: payload => invoke('music:netease-search', payload),
    getNeteaseAuthStatus: () => invoke('music:netease-auth-status'),
    setNeteaseCookie: payload => invoke('music:netease-set-cookie', payload),
    logoutNetease: () => invoke('music:netease-logout'),
    onMusicState: callback => on('music-state', callback),
    healthCheck: config => invoke('health:check', config),
    copyDiagnostics: config => invoke('diagnostics:copy', config),
    stopTask: payload => invoke('task:stop', payload),
    retryTask: payload => invoke('task:resume', payload),
    resumeTask: payload => invoke('task:resume', payload),
    retryExport: payload => invoke('task:retry-export', payload),
    retryAi: payload => invoke('task:retry-ai', payload),
    download: payload => invoke('task:download', payload),
    transcribeDir: payload => invoke('task:transcribe-dir', payload),
    downloadTranscribe: payload => invoke('task:download-transcribe', payload),
    downloadTranscribeAi: payload => invoke('task:download-transcribe-ai', payload),
    transcribeFiles: payload => invoke('task:transcribe-files', payload),
    summarizeMarkdown: payload => invoke('task:summarize-markdown', payload),
    onLog: callback => on('task-log', callback),
    onTaskState: callback => on('task-state', callback),
    onTasks: callback => on('tasks-update', callback),
    onProgress: callback => on('task-progress', callback)
  };
})();
";
    }

    private async void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!Uri.TryCreate(e.Source, UriKind.Absolute, out var origin) || !origin.IsFile ||
            !string.Equals(Path.GetFullPath(origin.LocalPath), Path.GetFullPath(Path.Combine(uiDir, "index.html")), StringComparison.OrdinalIgnoreCase)) return;
        using JsonDocument doc = JsonDocument.Parse(e.WebMessageAsJson);
        JsonElement root = doc.RootElement;
        int id = root.GetProperty("id").GetInt32();
        string channel = root.GetProperty("channel").GetString() ?? "";
        JsonElement payload = root.TryGetProperty("payload", out var p) ? p : default;
        try
        {
            object? result = await HandleInvoke(channel, payload);
            await Respond(id, true, result, null);
        }
        catch (Exception ex)
        {
            Log(ex.Message, "error");
            await Respond(id, false, null, ex.Message);
        }
    }

    private async Task<object?> HandleInvoke(string channel, JsonElement payload)
    {
        if ((channel == "open:qianwen-login" || channel == "open:deepseek-login" || channel == "open:gemini-login") && queueBridge is not null)
            await queueBridge.InvokeAsync("queue:release-browsers", default);
        if (QueueBridge.Handles(channel))
        {
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("config", out var taskConfig)) SaveConfig(taskConfig);
            if (queueBridge is null || !queueBridge.IsAvailable) { queueBridge?.Dispose(); queueBridge = new QueueBridge(rootDir, SendEvent); }
            return await queueBridge.InvokeAsync(channel, payload);
        }
        switch (channel)
        {
            case "config:get":
                return LoadConfig();
            case "config:save":
                SaveConfig(payload);
                if (trayClipboardMenuItem is not null) trayClipboardMenuItem.Checked = IsClipboardCaptureEnabled();
                UpdateMusicVirtualHost();
                if (queueBridge is not null) {
                    try { await queueBridge.InvokeAsync("feishu:configure", default); }
                    catch(Exception error) { Log("飞书设置：" + error.Message, "error"); }
                }
                return LoadConfig();
            case "app:version":
                return AppVersion;
            case "tasks:get":
                return GetTaskSnapshot();
            case "health:check":
                return RunHealthCheck(payload.ValueKind == JsonValueKind.Undefined ? JsonSerializer.SerializeToElement(LoadConfig()) : payload);
            case "diagnostics:copy":
                return await CopyDiagnostics(payload.ValueKind == JsonValueKind.Undefined ? JsonSerializer.SerializeToElement(LoadConfig()) : payload);
            case "dialog:directory":
                return ChooseDirectory();
            case "dialog:files":
                return ChooseFiles();
            case "dialog:markdown-files":
                return ChooseMarkdownFiles();
            case "open:qianwen-login":
                OpenQianwenLogin();
                return null;
            case "open:gemini-login":
                OpenGeminiLogin();
                return null;
            case "open:deepseek-login":
                OpenDeepSeekLogin();
                return null;
            case "open:output":
                OpenOutput(payload.ValueKind == JsonValueKind.String ? payload.GetString() : null);
                return null;
            case "window:hide-to-tray":
                HideToTray(!trayHintShown);
                return null;
            case "clipboard:test-toast":
                InspectClipboardNow(forceDemo: true);
                return new { ok = true };
            case "open:path":
                OpenPath(payload.ValueKind == JsonValueKind.String ? payload.GetString() : null);
                return null;
            case "open:folder":
                OpenFolder(payload.ValueKind == JsonValueKind.String ? payload.GetString() : null);
                return null;
            case "files:export":
                return ExportFiles(payload);
            case "task:stop":
                return StopActiveTask();
            case "task:resume":
                await RunExclusiveTask(() => ResumeTask(payload));
                return null;
            case "task:retry-export":
                await RunExclusiveTask(() => RetryExport(payload));
                return null;
            case "task:retry-ai":
                await RunExclusiveTask(() => RetryAi(payload));
                return null;
            case "task:download":
                await RunExclusiveTask(() => Download(payload, false));
                return null;
            case "task:download-transcribe":
                await RunExclusiveTask(() => Download(payload, true, false));
                return null;
            case "task:download-transcribe-ai":
                await RunExclusiveTask(() => Download(payload, true, true));
                return null;
            case "task:transcribe-dir":
                await RunExclusiveTask(() => Transcribe(payload));
                return null;
            case "task:transcribe-files":
                await RunExclusiveTask(() => TranscribeFiles(payload));
                return null;
            case "task:summarize-markdown":
                await RunExclusiveTask(() => SummarizeMarkdownFiles(payload));
                return null;
            default:
                throw new InvalidOperationException("未知操作：" + channel);
        }
    }

    private async Task RunExclusiveTask(Func<Task> action)
    {
        if (!await taskGate.WaitAsync(0))
            throw new InvalidOperationException("已有任务正在运行，请先等待任务结束或停止当前任务。");
        try
        {
            await action();
        }
        catch (OperationCanceledException)
        {
            // User cancellation is a terminal stopped state, not a task failure.
        }
        finally
        {
            taskGate.Release();
        }
    }
    private Dictionary<string, object> LoadConfig()
    {
        var defaults = new Dictionary<string, object>
        {
            ["outputDir"] = rootDir,
            ["downloadConcurrency"] = 2,
            ["videoFormat"] = "mp4",
            ["videoResolution"] = 0,
            ["videoFps"] = 0,
            ["videoBitrateMbps"] = 0,
            ["videoAnalysisPrompt"] = "",
            ["feishuEnabled"] = true,
            ["feishuProgressIntervalSeconds"] = 5,
            ["aiConcurrency"] = 1,
            ["uploadWaitSeconds"] = 5,
            ["exportWaitSeconds"] = 5,
            ["headless"] = true,
            ["deepSeekHeadless"] = true,
            ["minimizeToTrayOnClose"] = true,
            ["clipboardCaptureEnabled"] = true,
            ["clipboardToastSeconds"] = 4,
            ["deepSeekThinkingMode"] = "deep",
            ["aiProvider"] = "deepseek",
            ["geminiBrowser"] = "chrome",
            ["geminiThinkingLevel"] = "high",
            ["geminiModel"] = "gemini-3.8-flash",
            ["aiApiBaseUrl"] = "",
            ["aiApiKey"] = "",
            ["aiApiModel"] = "",
            ["aiSummaryPrompt"] = "",
            ["notifyOnComplete"] = true,
            ["firstRunDone"] = false
        };
        var result = JsonStateStore.Read(configPath);
        if (result.Notice is not null) Log(result.Notice, "warn");
        foreach (var pair in result.Value.EnumerateObject())
        {
            defaults[pair.Name] = pair.Value.ValueKind switch
            {
                JsonValueKind.True => true, JsonValueKind.False => false,
                JsonValueKind.Number => pair.Value.TryGetInt32(out int i) ? i : pair.Value.GetDouble(),
                JsonValueKind.String => pair.Value.GetString() ?? "", JsonValueKind.Null => null!, _ => pair.Value.Clone()
            };
        }
        return defaults;
    }

    private void SaveConfig(JsonElement config)
    {
        string? notice = JsonStateStore.Write(configPath, JsonSerializer.SerializeToElement(config, jsonOptions));
        if (notice is not null) Log(notice, "warn");
    }

    private void LoadTaskHistory()
    {
        taskHistory.Clear();
        if (!Directory.Exists(tasksDir)) return;
        foreach (string file in Directory.GetFiles(tasksDir, "*.json").OrderByDescending(File.GetLastWriteTimeUtc).Take(24))
        {
            try
            {
                TaskRecord? task = JsonSerializer.Deserialize<TaskRecord>(File.ReadAllText(file, Encoding.UTF8));
                if (task == null) continue;
                task.Outputs ??= new List<string>();
                task.Logs ??= new List<LogEntry>();
                if (!IsMeaningfulTask(task))
                {
                    File.Delete(file);
                    continue;
                }
                if (task.Status == "running")
                {
                    bool hasVerifiedOutput = TaskLifecyclePolicy.HasVerifiedOutput(task.Type, task.Outputs, task.StartedAt);
                    task.Status = TaskLifecyclePolicy.RecoverInterruptedStatus(hasVerifiedOutput);
                    task.Stage = task.Status == "success" ? "归档完成" : "上次运行已中断";
                    task.Progress = TaskLifecyclePolicy.NextProgress(task.Status, task.Progress, 100);
                    task.FinishedAt = File.GetLastWriteTime(file);
                    task.Message = task.Status == "success"
                        ? "检测到上次任务已有经过验证的输出文件，本次启动已恢复为成功。"
                        : "软件上次关闭时任务仍在运行，且没有检测到有效输出，本次启动已标记为已停止。";
                    PersistTask(task);
                }
                taskHistory.Add(task);
            }
            catch { }
        }
        TrimTaskHistory();
        SendTasksUpdate();
    }

    private static bool IsMeaningfulTask(TaskRecord task)
    {
        return !string.IsNullOrWhiteSpace(task.Id)
            && (!string.IsNullOrWhiteSpace(task.Title)
                || !string.IsNullOrWhiteSpace(task.Source)
                || !string.IsNullOrWhiteSpace(task.Type)
                || task.Outputs.Count > 0
                || !string.IsNullOrWhiteSpace(task.Error));
    }

    private TaskRecord BeginTaskRecord(string type, string source, string title, string? inputPreview = null)
    {
        activeProgress.Value = 0;
        activeCompletionCleanupRequested.Value = false;
        activeChildReportedFailure.Value = false;
        var task = new TaskRecord
        {
            Id = Guid.NewGuid().ToString("N")[..8],
            Type = type,
            Source = source,
            Title = title,
            InputPreview = inputPreview,
            Stage = "准备中",
            Status = "running",
            Progress = 0,
            StartedAt = DateTime.Now,
            Outputs = new List<string>(),
            Logs = new List<LogEntry>()
        };
        activeTask.Value = task;
        currentTask = task;
        taskHistory.Insert(0, task);
        TrimTaskHistory();
        PersistTask(task);
        SendTasksUpdate();
        SendState(true, task);
        if (!string.IsNullOrWhiteSpace(inputPreview))
        {
            Log("已记录输入内容，可在任务卡片中展开查看。", "info", task);
        }
        return task;
    }

    private void UpdateCurrentTask(string stage, int? progress = null, string? note = null, TaskRecord? explicitTask = null)
    {
        TaskRecord? task = explicitTask ?? activeTask.Value ?? currentTask;
        if (task == null || task.Status != "running") return;
        lock (taskSync)
        {
            task.Stage = stage;
            if (progress.HasValue) task.Progress = TaskLifecyclePolicy.NextProgress(task.Status, task.Progress, progress.Value);
            if (!string.IsNullOrWhiteSpace(note)) task.Message = note;
            PersistTaskUnsafe(task);
        }
        SendTasksUpdate();
    }

    private void FinishCurrentTask(string status, string stage, string? message = null, TaskRecord? explicitTask = null)
    {
        TaskRecord? task = explicitTask ?? activeTask.Value ?? currentTask;
        if (task == null) return;

        string finalStatus = status;
        string finalStage = stage;
        string? finalError = null;
        if (status == "success" && !TaskLifecyclePolicy.HasVerifiedOutput(task.Type, task.Outputs, task.StartedAt))
        {
            finalStatus = "failed";
            finalStage = "失败";
            finalError = "任务进程已结束，但未找到有效输出文件。请检查输出目录或任务日志。";
            message = finalError;
        }
        if (!TaskLifecyclePolicy.CanTransition(task.Status, finalStatus)) return;

        lock (taskSync)
        {
            task.Status = finalStatus;
            task.Stage = finalStage;
            task.Progress = TaskLifecyclePolicy.NextProgress(finalStatus, task.Progress, 100);
            task.FinishedAt = DateTime.Now;
            if (!string.IsNullOrWhiteSpace(message)) task.Message = message;
            if (!string.IsNullOrWhiteSpace(finalError)) task.Error = finalError;
            PersistTaskUnsafe(task);
        }
        SendTasksUpdate();
        SendState(taskHistory.Any(item => item.Status == "running" && item.Id != task.Id), task);
        if (!string.IsNullOrWhiteSpace(finalError)) Log(finalError, "error", task);
        if (ReferenceEquals(currentTask, task)) currentTask = taskHistory.FirstOrDefault(item => item.Status == "running");
        if (ReferenceEquals(activeTask.Value, task)) activeTask.Value = null;
        childReportedFailureTaskIds.TryRemove(task.Id, out _);
        if (finalStatus != "stopped") stopRequestedTaskIds.TryRemove(task.Id, out _);
    }

    private void RefreshCurrentOutputs(string outputDir, TaskRecord? explicitTask = null)
    {
        TaskRecord? task = explicitTask ?? activeTask.Value ?? currentTask;
        if (task == null) return;
        var files = new List<string>(task.Outputs ?? new List<string>());
        foreach (string dir in new[] { outputDir, Path.Combine(outputDir, "output") })
        {
            if (!Directory.Exists(dir)) continue;
            files.AddRange(Directory.GetFiles(dir)
                .Where(IsUserOutputFile)
                .Where(file => File.GetLastWriteTime(file) >= task.StartedAt.AddMinutes(-2))
                .OrderByDescending(File.GetLastWriteTime)
                .Take(24));
        }
        lock (taskSync)
        {
            task.Outputs = files.Where(File.Exists).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            PersistTaskUnsafe(task);
        }
        SendTasksUpdate();
    }

    private void FailCurrentTask(Exception ex, TaskRecord? explicitTask = null)
    {
        TaskRecord? task = explicitTask ?? activeTask.Value ?? currentTask;
        if (task == null) return;
        if (task.Status == "stopped" || stopRequestedTaskIds.ContainsKey(task.Id))
        {
            if (task.Status == "running") FinishCurrentTask("stopped", "已停止", "用户停止了当前任务。", task);
            return;
        }
        if (!TaskLifecyclePolicy.CanTransition(task.Status, "failed")) return;
        task.Error = ex.Message;
        FinishCurrentTask("failed", "失败", ex.Message, task);
        Log($"任务失败：{ex.Message}", "error", task);
    }

    private void PersistTask(TaskRecord task)
    {
        lock (taskSync) PersistTaskUnsafe(task);
    }

    private void PersistTaskUnsafe(TaskRecord task)
    {
        Directory.CreateDirectory(tasksDir);
        string file = Path.Combine(tasksDir, $"{task.Id}.json");
        string tempFile = file + ".tmp";
        File.WriteAllText(tempFile, JsonSerializer.Serialize(task, jsonOptions), Encoding.UTF8);
        File.Move(tempFile, file, true);
    }

    private void TrimTaskHistory()
    {
        while (taskHistory.Count > 24) taskHistory.RemoveAt(taskHistory.Count - 1);
    }

    private object GetTaskSnapshot()
    {
        TaskRecord? current = taskHistory.FirstOrDefault(item => item.Status == "running");
        return new
        {
            current,
            history = taskHistory.Where(item => current == null || item.Id != current.Id).ToArray()
        };
    }

    private void SendTasksUpdate()
    {
        SendEvent("tasks-update", GetTaskSnapshot());
    }

    private void MarkChildReportedComplete(TaskRecord task)
    {
        if (childReportedFailureTaskIds.ContainsKey(task.Id))
        {
            UpdateCurrentTask("失败", task.Progress, "任务执行过程中存在失败文件", task);
            return;
        }
        UpdateCurrentTask("归档完成", 100, "结果已整理完成", task);
    }
    private static void AugmentProcessPath(string rootDir)
    {
        try
        {
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            var extras = new[]
            {
                Path.Combine(rootDir, "tools"),
                Path.Combine(localApp, "LumiAssistant", "tools"),
                Path.Combine(progFiles, "nodejs"),
                Path.Combine(appData, "npm")
            }.Where(Directory.Exists).ToList();
            if (extras.Count == 0) return;
            string current = Environment.GetEnvironmentVariable("PATH") ?? "";
            var existing = new HashSet<string>(current.Split(';', StringSplitOptions.RemoveEmptyEntries), StringComparer.OrdinalIgnoreCase);
            var toAdd = extras.Where(dir => !existing.Contains(dir)).ToList();
            if (toAdd.Count > 0) Environment.SetEnvironmentVariable("PATH", string.Join(";", toAdd) + ";" + current);
        }
        catch { }
    }

    private static string? FindChromeExecutable()
    {
        var candidates = new[]
        {
            Environment.GetEnvironmentVariable("CHROME_PATH"),
            @"C:\Program Files\Google\Chrome\Application\chrome.exe",
            @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe")
        };
        return candidates.FirstOrDefault(p => !string.IsNullOrWhiteSpace(p) && File.Exists(p));
    }

    private bool HasPlaywrightDependency()
    {
        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var paths = new[]
        {
            Environment.GetEnvironmentVariable("LUMI_PLAYWRIGHT_PATH"),
            Path.Combine(rootDir, "node_modules", "playwright-core", "package.json"),
            Path.Combine(rootDir, "node_modules", "playwright", "package.json"),
            Path.Combine(localApp, "LumiAssistant", "deps", "node_modules", "playwright-core", "package.json"),
            Path.Combine(localApp, "LumiAssistant", "deps", "node_modules", "playwright", "package.json"),
            Path.Combine(appData, "npm", "node_modules", "playwright-core", "package.json"),
            Path.Combine(appData, "npm", "node_modules", "playwright", "package.json"),
            Path.Combine(home, ".agents", "skills", "browser-automation", "node_modules", "playwright", "package.json")
        };
        return paths.Any(p => !string.IsNullOrWhiteSpace(p) && (File.Exists(p) || Directory.Exists(p)));
    }

    private object RunHealthCheck(JsonElement config)
    {
        string outputDir = GetString(config, "outputDir", rootDir);
        string? chrome = FindChromeExecutable();
        var checks = new List<object>
        {
            CheckItem("node", CommandExists("node.exe"), "Node.js"),
            CheckItem("yt-dlp", CommandExists("yt-dlp.exe"), "yt-dlp"),
            CheckItem("ffmpeg", CommandExists("ffmpeg.exe"), "FFmpeg 视频封装/转码"),
            CheckItem("ffprobe", CommandExists("ffprobe.exe"), "FFprobe 视频核验"),
            CheckItem("powershell", CommandExists("powershell.exe"), "PowerShell"),
            CheckItem("chrome", chrome is not null, chrome ?? "Chrome"),
            CheckItem("playwright", HasPlaywrightDependency(), "Playwright 浏览器自动化驱动"),
            CheckItem("output", CanWriteDirectory(outputDir), outputDir)
        };
        return new { ok = checks.All(item => (bool)item.GetType().GetProperty("ok")!.GetValue(item)! ), checks };
    }

    private object CheckItem(string code, bool ok, string detail)
    {
        return new { code, ok, detail };
    }

    private bool CanWriteDirectory(string dir)
    {
        try
        {
            Directory.CreateDirectory(dir);
            string probe = Path.Combine(dir, $".probe-{Guid.NewGuid():N}.tmp");
            File.WriteAllText(probe, "1", Encoding.UTF8);
            File.Delete(probe);
            return true;
        }
        catch { return false; }
    }

    private async Task<object> CopyDiagnostics(JsonElement config)
    {
        object worker;
        try { queueBridge ??= new QueueBridge(rootDir, SendEvent); worker = await queueBridge.InvokeAsync("task:diagnostics", default); }
        catch { worker = new { available = false, errorCode = "LUMI-SERVICE-OFFLINE" }; }
        var summary = new { schema = 1, version = AppVersion, generatedAt = DateTimeOffset.UtcNow,
            runtime = new { dotnet = Environment.Version.ToString(), webview = webView.CoreWebView2?.Environment.BrowserVersionString ?? "unavailable", os = Environment.OSVersion.Platform.ToString(), arch = System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString() },
            health = JsonSerializer.SerializeToElement(RunHealthCheck(config)).GetProperty("checks").EnumerateArray().Select(item => new { code = item.GetProperty("code").GetString(), ok = item.GetProperty("ok").GetBoolean() }).ToArray(), excludes = new[] { "config", "credentials", "prompt", "transcript", "urls", "rawLogs", "browserData" } };
        string dir = Path.Combine(stateDir, "diagnostics"); Directory.CreateDirectory(dir);
        string file = Path.Combine(dir, "diagnostics-" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "-" + Guid.NewGuid().ToString("N")[..8] + ".zip");
        using (var archive = System.IO.Compression.ZipFile.Open(file, System.IO.Compression.ZipArchiveMode.Create))
        {
            foreach (var item in new[] { ("summary.json", JsonSerializer.Serialize(summary, jsonOptions)), ("tasks.json", JsonSerializer.Serialize(worker, jsonOptions)) })
            { using var writer = new StreamWriter(archive.CreateEntry(item.Item1).Open(), new UTF8Encoding(false)); writer.Write(item.Item2); }
        }
        if (!releaseSmokeMode) { try { Clipboard.SetText(file); } catch { } }
        Log("脱敏诊断包已保存到本地，未上传。", "success"); return new { file };
    }

    private string? ChooseDirectory()
    {
        using var dialog = new FolderBrowserDialog();
        if (dialog.ShowDialog(this) == DialogResult.OK) return dialog.SelectedPath;
        return null;
    }

    private string[] ChooseFiles()
    {
        using var dialog = new OpenFileDialog
        {
            Multiselect = true,
            Filter = "音视频文件|*.mp3;*.wav;*.m4a;*.wma;*.aac;*.ogg;*.amr;*.flac;*.aiff;*.mp4;*.wmv;*.m4v;*.flv;*.rmvb;*.dat;*.mov;*.mkv;*.webm;*.avi;*.mpeg;*.3gp|所有文件|*.*"
        };
        return dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileNames : Array.Empty<string>();
    }

    private string[] ChooseMarkdownFiles()
    {
        using var dialog = new OpenFileDialog
        {
            Multiselect = true,
            Filter = "Markdown 文件|*.md;*.markdown|所有文件|*.*"
        };
        return dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileNames : Array.Empty<string>();
    }

    private async Task Download(JsonElement payload, bool transcribeAfter, bool aiSummary = false)
    {
        JsonElement config = payload.GetProperty("config");
        SaveConfig(config);
        EnsureRuntime(true);
        string outputDir = GetString(config, "outputDir", rootDir);
        string input = GetString(payload, "input", "");
        string mode = GetString(payload, "mode", "audio");
        int span = transcribeAfter ? 30 : 100;
        BeginTaskRecord(aiSummary ? "download-transcribe-ai" : transcribeAfter ? "download-transcribe" : "download", input, transcribeAfter ? "链接下载并转写" : "链接下载", BuildTextPreview(input));
        try
        {
            Log(transcribeAfter ? "开始下载，下载完成后会自动转写。" : "开始下载链接内容。", "info");
            await SpawnTask("powershell.exe", new[]
            {
                "-NoProfile", "-ExecutionPolicy", "Bypass",
                "-File", downloadScript,
                "-TargetDir", outputDir,
                "-HelperPath", helperScript,
                "-InputText", input,
                "-Mode", mode
            }, "download", 0, span, "下载中");
            if (transcribeAfter)
            {
                SendProgress(30, "下载完成，准备转写", false);
                await RunTranscription(config, 30, 70, aiSummary);
                NotifyIfNeeded(config, "下载并转写完成", "下载、转写和结果整理已完成。");
                RefreshCurrentOutputs(outputDir);
                FinishCurrentTask("success", "归档完成", "下载、转写和结果整理已完成。");
            }
            else
            {
                NotifyIfNeeded(config, "下载完成", "链接内容已下载到输出目录。");
                RefreshCurrentOutputs(outputDir);
                FinishCurrentTask("success", "归档完成", "链接内容已下载到输出目录。");
            }
        }
        catch (Exception ex)
        {
            FailCurrentTask(ex);
            throw;
        }
    }

    private async Task Transcribe(JsonElement payload)
    {
        JsonElement config = payload.GetProperty("config");
        SaveConfig(config);
        BeginTaskRecord("transcribe-dir", GetString(config, "outputDir", rootDir), "输出目录转写", "扫描输出目录中的可处理音视频文件。");
        try
        {
            Log("开始扫描输出目录中的音视频文件。", "info");
            await RunTranscription(config, 0, 100, false);
            NotifyIfNeeded(config, "转写完成", "音视频转写和结果整理已完成。");
            RefreshCurrentOutputs(GetString(config, "outputDir", rootDir));
            FinishCurrentTask("success", "归档完成", "音视频转写和结果整理已完成。");
        }
        catch (Exception ex)
        {
            FailCurrentTask(ex);
            throw;
        }
    }

    private async Task TranscribeFiles(JsonElement payload)
    {
        JsonElement config = payload.GetProperty("config");
        SaveConfig(config);
        string outputDir = GetString(config, "outputDir", rootDir);
        Directory.CreateDirectory(outputDir);
        var files = payload.GetProperty("files").EnumerateArray()
            .Select(item => item.GetString())
            .Where(file => !string.IsNullOrWhiteSpace(file))
            .Cast<string>()
            .ToArray();
        BeginTaskRecord(payload.TryGetProperty("aiSummary", out var aiStartEl) && aiStartEl.ValueKind == JsonValueKind.True ? "files-transcribe-ai" : "files-transcribe", string.Join("；", files.Select(Path.GetFileName)), "本地文件转写", BuildFileInputPreview(files, false));
        try
        {
            foreach (string file in files)
            {
                string target = Path.Combine(outputDir, Path.GetFileName(file));
                if (!Path.GetFullPath(file).Equals(Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
                {
                    if (File.Exists(target)) File.Delete(target);
                    File.Copy(file, target);
                }
            }
            Log("文件已准备到输出目录，开始转写。", "info");
            bool aiSummary = payload.TryGetProperty("aiSummary", out var aiEl) && aiEl.ValueKind == JsonValueKind.True;
            await RunTranscription(config, 0, 100, aiSummary);
            NotifyIfNeeded(config, "转写完成", "选中的本地文件已完成转写。");
            RefreshCurrentOutputs(outputDir);
            FinishCurrentTask("success", "归档完成", "选中的本地文件已完成转写。");
        }
        catch (Exception ex)
        {
            FailCurrentTask(ex);
            throw;
        }
    }

    private async Task SummarizeMarkdownFiles(JsonElement payload)
    {
        JsonElement config = payload.GetProperty("config");
        SaveConfig(config);
        EnsureRuntime(false);
        string outputDir = GetString(config, "outputDir", rootDir);
        Directory.CreateDirectory(outputDir);

        var files = payload.GetProperty("files").EnumerateArray()
            .Select(item => item.GetString())
            .Where(file => !string.IsNullOrWhiteSpace(file) && File.Exists(file))
            .Cast<string>()
            .ToArray();
        if (files.Length == 0) throw new InvalidOperationException("请先选择需要 AI 总结的 MD 文件。");

        BeginTaskRecord("markdown-ai", string.Join("；", files.Select(Path.GetFileName)), "MD 文章生成", BuildFileInputPreview(files, true));
        try
        {
            int index = 0;
            foreach (string file in files)
            {
                index++;
                string target = Path.Combine(outputDir, Path.GetFileName(file));
                if (!Path.GetFullPath(file).Equals(Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
                {
                    if (File.Exists(target)) File.Delete(target);
                    File.Copy(file, target);
                }

                int baseProgress = (int)Math.Round((index - 1) * 100.0 / files.Length);
                int span = Math.Max(1, (int)Math.Round(100.0 / files.Length));
                Log("正在将 MD 原文发送到 AI 文章生成器。", "info");
                var env = new Dictionary<string, string>
                {
                    ["QW_TARGET_DIR"] = outputDir,
                    ["QW_ISOLATED_SESSION"] = "1",
                    ["QW_DEEPSEEK_DEBUG_PORT"] = AllocateDebugPort().ToString(),
                    ["QW_DEEPSEEK_PROFILE"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "deepseek-profile-" + Guid.NewGuid().ToString("N")[..8]),
                    ["QW_DEEPSEEK_BASE_PROFILE"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "deepseek-profile"),
                    ["QW_DEEPSEEK_ENABLED"] = "1",
                    ["QW_DEEPSEEK_HEADLESS"] = GetBool(config, "deepSeekHeadless", false) ? "1" : "0",
                    ["QW_DEEPSEEK_THINKING_MODE"] = GetString(config, "deepSeekThinkingMode", "deep"),
                    ["QW_AI_PROVIDER"] = GetString(config, "aiProvider", "deepseek"),
                    ["QW_AI_API_BASE_URL"] = GetString(config, "aiApiBaseUrl", ""),
                    ["QW_AI_API_KEY"] = GetString(config, "aiApiKey", ""),
                    ["QW_AI_API_MODEL"] = GetString(config, "aiApiModel", ""),
                    ["QW_AI_SUMMARY_PROMPT"] = GetString(config, "aiSummaryPrompt", ""),
                    ["QW_LOW_RESOURCE_MODE"] = "1"
                };
                await SpawnTask("node.exe", new[] { qianwenScript, "--deepseek-md", target }, "deepseek", baseProgress, span, "AI生成", env);
            }

            NotifyIfNeeded(config, "AI 总结完成", "MD 文件已完成 AI 总结，HTML 已保存到输出目录。");
            RefreshCurrentOutputs(outputDir);
            FinishCurrentTask("success", "归档完成", "MD 文件已完成 AI 总结。");
        }
        catch (Exception ex)
        {
            FailCurrentTask(ex);
            throw;
        }
    }

    private async Task RunTranscription(JsonElement config, int progressBase, int progressSpan, bool aiSummary = false)
    {
        EnsureRuntime(false);
        string outputDir = GetString(config, "outputDir", rootDir);
        bool headless = GetBool(config, "headless", true);
        bool deepSeekHeadless = GetBool(config, "deepSeekHeadless", false);
        int qianwenPort = AllocateDebugPort();
        int deepSeekPort = AllocateDebugPort();
        string runId = Guid.NewGuid().ToString("N")[..8];
        string qianwenProfile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "qianwen-audioread-profile-" + runId);
        string deepSeekProfile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "deepseek-profile-" + runId);
        var args = new List<string> { qianwenScript, "--yes" };
        if (headless) args.Add("--headless");
        var env = new Dictionary<string, string>
        {
            ["QW_TARGET_DIR"] = outputDir,
            ["QW_ISOLATED_SESSION"] = "1",
            ["QW_CHROME_DEBUG_PORT"] = qianwenPort.ToString(),
            ["QW_CHROME_PROFILE"] = qianwenProfile,
            ["QW_CHROME_BASE_PROFILE"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "qianwen-audioread-profile"),
            ["QW_HEADLESS"] = headless ? "1" : "0",
            ["QW_UPLOAD_WAIT_SECONDS"] = GetInt(config, "uploadWaitSeconds", 5).ToString(),
            ["QW_EXPORT_WAIT_SECONDS"] = GetInt(config, "exportWaitSeconds", 5).ToString(),
            ["QW_DEEPSEEK_ENABLED"] = aiSummary ? "1" : "0",
            ["QW_DEEPSEEK_HEADLESS"] = deepSeekHeadless ? "1" : "0",
            ["QW_DEEPSEEK_DEBUG_PORT"] = deepSeekPort.ToString(),
            ["QW_DEEPSEEK_PROFILE"] = deepSeekProfile,
            ["QW_DEEPSEEK_BASE_PROFILE"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "deepseek-profile"),
            ["QW_DEEPSEEK_THINKING_MODE"] = GetString(config, "deepSeekThinkingMode", "deep"),
            ["QW_AI_PROVIDER"] = GetString(config, "aiProvider", "deepseek"),
            ["QW_AI_API_BASE_URL"] = GetString(config, "aiApiBaseUrl", ""),
            ["QW_AI_API_KEY"] = GetString(config, "aiApiKey", ""),
            ["QW_AI_API_MODEL"] = GetString(config, "aiApiModel", ""),
            ["QW_AI_SUMMARY_PROMPT"] = GetString(config, "aiSummaryPrompt", ""),
            ["QW_LOW_RESOURCE_MODE"] = "1"
        };
        await SpawnTask("node.exe", args.ToArray(), "transcribe", progressBase, progressSpan, "准备连接千问 AudioRead", env);
    }

    private int AllocateDebugPort()
    {
        int start = Interlocked.Add(ref nextDebugPort, 2);
        return start;
    }

    private async Task SpawnTask(string file, string[] args, string mode, int progressBase, int progressSpan, string label, Dictionary<string, string>? env = null)
    {
        TaskRecord task = activeTask.Value ?? currentTask
            ?? throw new InvalidOperationException("没有可用于启动子进程的活动任务。");
        activeProgress.Value = progressBase == 0 ? 0 : Math.Min(task.Progress, progressBase);
        childReportedFailureTaskIds.TryRemove(task.Id, out _);
        SendProgress(progressBase, label, true, task);
        SendState(true, task);

        var psi = new ProcessStartInfo(file)
        {
            WorkingDirectory = rootDir,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (string arg in args) psi.ArgumentList.Add(arg);
        if (env != null)
        {
            foreach (var pair in env) psi.Environment[pair.Key] = pair.Value;
        }

        var tcs = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        Process process = new() { StartInfo = psi, EnableRaisingEvents = true };
        bool started = false;
        try
        {
            process.OutputDataReceived += (_, e) => { if (e.Data != null) HandleLine(e.Data, mode, progressBase, progressSpan, false, task); };
            process.ErrorDataReceived += (_, e) => { if (e.Data != null) HandleLine(e.Data, mode, progressBase, progressSpan, true, task); };
            process.Exited += (_, _) =>
            {
                try { tcs.TrySetResult(process.ExitCode); }
                catch (Exception ex) { tcs.TrySetException(ex); }
            };
            process.Start();
            started = true;
            runningProcesses[process.Id] = process;
            LowerPriority(process.Id);
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();

            TimeSpan timeout = mode switch
            {
                "download" => TimeSpan.FromMinutes(60),
                "deepseek" => TimeSpan.FromMinutes(90),
                _ => TimeSpan.FromMinutes(120)
            };
            Task completed = await Task.WhenAny(tcs.Task, Task.Delay(timeout));
            if (!ReferenceEquals(completed, tcs.Task))
            {
                try { if (!process.HasExited) process.Kill(true); } catch { }
                throw new TimeoutException($"{label}超时（{timeout.TotalMinutes:0} 分钟），程序已停止子进程。");
            }

            int code = await tcs.Task;
            if (stopRequestedTaskIds.ContainsKey(task.Id))
                throw new OperationCanceledException("用户已停止当前任务。");
            if (code != 0 || childReportedFailureTaskIds.ContainsKey(task.Id))
                throw new InvalidOperationException(childReportedFailureTaskIds.ContainsKey(task.Id)
                    ? "任务执行过程中存在失败文件，请查看任务日志。"
                    : "任务失败，返回码：" + code);
            SendProgress(progressBase + progressSpan, mode == "download" ? "下载完成" : "任务完成", false, task);
            Log("任务完成。", "success", task);
        }
        finally
        {
            if (started) runningProcesses.TryRemove(process.Id, out _);
            process.Dispose();
            SendState(taskHistory.Any(item => item.Status == "running"), task);
        }
    }

    private void HandleLine(string line, string mode, int progressBase, int progressSpan, bool error, TaskRecord task)
    {
        UpdateProgressFromLine(line, mode, progressBase, progressSpan, task);
        if (line.Contains("FAILED ") || line.Contains("FATAL ")) childReportedFailureTaskIds[task.Id] = 0;
        CaptureOutputFromLine(line, task);
        if (line.Contains("All tasks finished")) MarkChildReportedComplete(task);
        Log(TranslateLine(line, task), ShouldTreatAsError(line, mode, error) ? "error" : "info", task);
    }

    private void CaptureOutputFromLine(string line, TaskRecord task)
    {
        var candidates = new List<string>();
        Match done = Regex.Match(line, @"^DONE\s+(.+?)\s+\(\d+\s+bytes\)\s*$", RegexOptions.IgnoreCase);
        if (done.Success) candidates.Add(done.Groups[1].Value.Trim());
        if (line.StartsWith("ARCHIVED ", StringComparison.OrdinalIgnoreCase))
        {
            foreach (Match match in Regex.Matches(line, @"[A-Za-z]:\\[^;\r\n]+?\.(?:mp3|wav|m4a|wma|aac|ogg|amr|flac|aiff|mp4|wmv|m4v|flv|rmvb|dat|mov|mkv|webm|avi|mpeg|3gp|md|html|htm|docx|txt|pdf|srt)(?=;|\s+\w+=|$)", RegexOptions.IgnoreCase))
                candidates.Add(match.Value.Trim());
        }
        List<string> existing = candidates.Where(File.Exists).ToList();
        if (existing.Count == 0) return;
        lock (taskSync)
        {
            task.Outputs = task.Outputs.Concat(existing).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            PersistTaskUnsafe(task);
        }
        SendTasksUpdate();
    }
    private bool ShouldTreatAsError(string line, string mode, bool fromStdErr)
    {
        if (!fromStdErr) return false;
        if (mode == "download")
        {
            if (line.StartsWith("ERROR:", StringComparison.OrdinalIgnoreCase)) return true;
            if (line.Contains("Download failed", StringComparison.OrdinalIgnoreCase)) return true;
            if (line.Contains("Unable to", StringComparison.OrdinalIgnoreCase)) return true;
            if (line.Contains("Invalid data", StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }
        return true;
    }

    private void UpdateProgressFromLine(string line, string mode, int progressBase, int progressSpan, TaskRecord task)
    {
        int Map(int v) => progressBase + (int)Math.Round(v * progressSpan / 100.0);
        if (mode == "download")
        {
            if (line.Contains("Trying yt-dlp") || line.Contains("Detected")) SendProgress(Map(10), "正在解析链接", false, task);
            if (line.Contains("Output:")) SendProgress(Map(30), "已确定输出文件", false, task);
            Match progressMatch = Regex.Match(line, @"(?:DOWNLOAD_PROGRESS|\u4e0b\u8f7d\u8fdb\u5ea6)\s*:?\s*(\d+(?:\.\d+)?)%");
            if (progressMatch.Success && double.TryParse(progressMatch.Groups[1].Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out double downloadPercent))
            {
                int stagePercent = 30 + (int)Math.Round(Math.Clamp(downloadPercent, 0, 100) * 60 / 100.0);
                SendProgress(Map(stagePercent), $"下载中 {downloadPercent:0.0}%", false, task);
            }
            if (line.Contains("Falling back to Bilibili API")) SendProgress(Map(22), "B站常规下载受限，正在切换备用通道", false, task);
            if (line.Contains("开始下载") || line.Contains("DOWNLOAD_PROGRESS")) SendProgress(Map(32), "备用通道正在下载", false, task);
            if (line.Contains("[download]") && line.Contains("100%")) SendProgress(Map(90), "下载即将完成", false, task);
            if (line.Contains("下载完成") || line.Contains("Download complete")) SendProgress(Map(90), "下载即将完成", false, task);
            return;
        }
        if (mode == "deepseek")
        {
            if (line.Contains("AI API 正在生成") || line.Contains("AI markdown summary requested")) SendProgress(Map(20), "正在调用 AI API 生成 HTML", false, task);
            else if (line.Contains("AI API HTML")) SendProgress(Map(90), "AI API HTML 已保存", false, task);
            else if (line.Contains("正在打开 DeepSeek") || line.Contains("DeepSeek markdown summary requested")) SendProgress(Map(15), "正在打开 DeepSeek 专家模式", false, task);
            else if (line.Contains("已选择 DeepSeek")) SendProgress(Map(25), "已选择 DeepSeek 专家模式", false, task);
            else if (line.Contains("已发送生成请求")) SendProgress(Map(45), "DeepSeek 已收到总结请求", false, task);
            else if (line.Contains("正在等待 DeepSeek")) SendProgress(Map(60), "正在等待 DeepSeek 返回 HTML", false, task);
            else if (line.Contains("DeepSeek HTML")) SendProgress(Map(90), "DeepSeek HTML 已保存", false, task);
            else if (line.Contains("AI markdown summary finished") || line.Contains("DeepSeek markdown summary finished")) SendProgress(Map(100), "AI 总结已完成", false, task);
            return;
        }
        if (line.Contains("Upload confirmed")) SendProgress(Map(45), "上传已确认", false, task);
        else if (line.Contains("Waiting") && line.Contains("seconds") && task.Progress < Map(70)) SendProgress(Map(50), "等待平台接收完成", false, task);
        else if (line.Contains("Exportable record found")) SendProgress(Map(70), "已检测到可导出记录", false, task);
        else if (line.Contains("Waiting") && line.Contains("seconds")) SendProgress(Map(76), "等待原文内容生成完整", false, task);
        else if (line.Contains("Clicked menu export")) SendProgress(Map(80), "正在打开导出面板", false, task);
        else if (line.Contains("Verified first")) SendProgress(Map(84), "导出格式已确认", false, task);
        else if (line.Contains("DONE ")) SendProgress(Map(92), "导出文件已下载", false, task);
        else if (line.Contains("DeepSeek HTML")) SendProgress(Map(96), "AI 总结 HTML 已保存", false, task);
        else if (line.Contains("ARCHIVED") || line.Contains("All tasks finished")) SendProgress(Map(100), "结果已整理完成", false, task);
    }
    private string TranslateLine(string line, TaskRecord task)
    {
        if (string.IsNullOrWhiteSpace(line)) return "";
        if (line.Contains("Detected YouTube")) return "已识别 YouTube 链接，正在下载音视频";
        if (line.Contains("Detected generic URL")) return "已识别通用视频链接，正在尝试下载";
        if (line.Contains("Detected Xiaoyuzhou")) return "已识别小宇宙节目，正在解析音频";
        if (line.Contains("Trying yt-dlp")) return "正在尝试使用下载器获取音视频";
        if (line.Contains("Falling back to Bilibili API")) return "B站下载受限，正在使用备用通道";
        if (line.Contains("Output:")) return line.Replace("Output:", "输出文件：");
        if (line.Contains("Upload confirmed")) return "文件已确认上传，等待平台接收完成";
        if (line.Contains("Waiting") && line.Contains("seconds") && task.Progress < 70) return "上传后等待中，避免平台接收未完成";
        if (line.Contains("Waiting") && line.Contains("seconds")) return "已可导出，继续等待原文内容生成完整";
        if (line.Contains("Exportable record found")) return "检测到记录已经可以导出";
        if (line.Contains("Clicked menu export")) return "已打开导出面板";
        if (line.Contains("DONE ")) return "导出文件已下载完成";
        if (line.Contains("ARCHIVED")) return "源文件和导出结果已整理到 output 文件夹";
        return line.StartsWith("[") && line.Contains("]") ? line[(line.IndexOf(']') + 1)..].Trim() : line;
    }

    private void EnsureRuntime(bool needsDownload)
    {
        var missing = new List<string>();
        if (!CommandExists("node.exe")) missing.Add("node.exe");
        if (!CommandExists("powershell.exe")) missing.Add("powershell.exe");
        if (needsDownload && !CommandExists("yt-dlp.exe")) missing.Add("yt-dlp.exe");
        if (!File.Exists(qianwenScript)) missing.Add(qianwenScript);
        if (needsDownload && !File.Exists(downloadScript)) missing.Add(downloadScript);
        if (needsDownload && !File.Exists(helperScript)) missing.Add(helperScript);
        if (missing.Count > 0) throw new InvalidOperationException("运行环境不完整，缺少：" + string.Join("、", missing));
    }

    private bool CommandExists(string command)
    {
        try
        {
            using var p = Process.Start(new ProcessStartInfo("where.exe", command) { UseShellExecute = false, CreateNoWindow = true });
            p?.WaitForExit(3000);
            return p?.ExitCode == 0;
        }
        catch { return false; }
    }

    private void CleanupLegacyProcesses()
    {
        RunHidden("powershell.exe", "-NoProfile -Command \"$ErrorActionPreference='SilentlyContinue'; $job = Start-Job { Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*qianwen-audioread-auto.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } }; Wait-Job $job -Timeout 8 | Out-Null; Stop-Job $job -ErrorAction SilentlyContinue; Remove-Job $job -Force -ErrorAction SilentlyContinue\"");
        Log("已清理可能遗留的旧转写进程。", "info");
    }

    private static int? ReadDevToolsActivePort(string profile)
    {
        try
        {
            string file = Path.Combine(profile, "DevToolsActivePort");
            if (!File.Exists(file)) return null;
            string? first = File.ReadLines(file).FirstOrDefault();
            if (int.TryParse(first, out int port) && port > 0 && port <= 65535) return port;
        }
        catch { }
        return null;
    }

    private static string? ReadCdpBody(int port, string path)
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
            using var response = client.GetAsync("http://127.0.0.1:" + port + path).GetAwaiter().GetResult();
            if (!(response.IsSuccessStatusCode || (int)response.StatusCode == 403)) return null;
            return response.Content.ReadAsStringAsync().GetAwaiter().GetResult() ?? "";
        }
        catch { return null; }
    }

    private static bool IsQianwenCdpReady(int port, string profile, bool allowFreshChrome = false)
    {
        string version = ReadCdpBody(port, "/json/version") ?? "";
        string list = ReadCdpBody(port, "/json/list") ?? "";
        if (version.Length == 0 && list.Length == 0) return false;
        string body = version + "\n" + list;
        if (body.IndexOf("Electron", StringComparison.OrdinalIgnoreCase) >= 0 || body.IndexOf("UGit", StringComparison.OrdinalIgnoreCase) >= 0) return false;
        string normalized = body.Replace("\\", "/");
        if (!string.IsNullOrWhiteSpace(profile))
        {
            string marker = profile.Replace("\\", "/");
            if (normalized.IndexOf(marker, StringComparison.OrdinalIgnoreCase) >= 0) return true;
        }
        if (body.IndexOf("qianwen.com", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        return allowFreshChrome && body.IndexOf("Chrome/", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static bool IsPortFree(int port)
    {
        try
        {
            var listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            return true;
        }
        catch { return false; }
    }

    private static int ChooseQianwenDebugPort(string profile)
    {
        foreach (int port in new[] { 9222, 9442, 9223, 9445, 9224, 9446 })
        {
            if (IsQianwenCdpReady(port, profile) || (ReadCdpBody(port, "/json/version") is not null && !IsQianwenCdpReady(port, profile, true))) continue;
            if (IsPortFree(port)) return port;
        }
        throw new InvalidOperationException("没有可用的千问调试端口，9222 或其他候选端口已被其他程序占用。请关闭占用该端口的程序后重试，登录状态已保留。");
    }

    private static int? FindReadyQianwenCdp(string profile)
    {
        var ports = new List<int>();
        void add(int? value)
        {
            if (value is int port && port > 0 && port <= 65535 && !ports.Contains(port)) ports.Add(port);
        }
        add(ReadDevToolsActivePort(profile));
        add(9222);
        add(9442);
        foreach (int port in ports)
            if (IsQianwenCdpReady(port, profile)) return port;
        return null;
    }

    private static bool WaitForQianwenCdp(string profile, int timeoutMs, out int port, int expectedPort = 0)
    {
        var start = DateTime.UtcNow;
        do
        {
            if (expectedPort > 0 && IsQianwenCdpReady(expectedPort, profile, true))
            {
                port = expectedPort;
                return true;
            }
            int? found = FindReadyQianwenCdp(profile);
            if (found is int ready)
            {
                port = ready;
                return true;
            }
            Thread.Sleep(250);
        } while ((DateTime.UtcNow - start).TotalMilliseconds < timeoutMs);
        port = 0;
        return false;
    }

    private static void StopQianwenProfileBrowsers(string profile)
    {
        string escaped = profile.Replace("'", "''");
        string command = "$ErrorActionPreference='SilentlyContinue'; $p='" + escaped + "'; $job = Start-Job { param($p) Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(chrome|chrome.exe|msedge|msedge.exe)$' -and $_.CommandLine -like ('*'+$p+'*') -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } } -ArgumentList $p; Wait-Job $job -Timeout 8 | Out-Null; Stop-Job $job -ErrorAction SilentlyContinue; Remove-Job $job -Force -ErrorAction SilentlyContinue";
        var start = new ProcessStartInfo("powershell.exe")
        {
            UseShellExecute = false,
            CreateNoWindow = true
        };
        start.ArgumentList.Add("-NoProfile");
        start.ArgumentList.Add("-Command");
        start.ArgumentList.Add(command);
        using var process = Process.Start(start);
        process?.WaitForExit(12000);
    }

    private static void StartQianwenChrome(string chrome, string profile, int port)
    {
        Process.Start(new ProcessStartInfo(chrome)
        {
            UseShellExecute = false,
            Arguments = "--new-window --window-position=96,64 --window-size=1280,860 --remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1 --remote-allow-origins=* --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check https://www.qianwen.com/discover/audioread"
        });
    }

    private void MarkQianwenLoginDone()
    {
        var config = LoadConfig();
        config["firstRunDone"] = true;
        string? notice = JsonStateStore.Write(configPath, JsonSerializer.SerializeToElement(config, jsonOptions));
        if (notice is not null) Log(notice, "warn");
    }

    private static void ClearQianwenRuntimeLocks(string profile)
    {
        foreach (string name in new[] { "SingletonLock", "SingletonCookie", "SingletonSocket", "DevToolsActivePort", "lockfile" })
        {
            try { File.Delete(Path.Combine(profile, name)); } catch { }
        }
    }

    private void OpenQianwenLogin()
    {
        string? chrome = FindChromeExecutable();
        if (chrome is null) throw new FileNotFoundException("未找到 Google Chrome，请先运行「1_首次使用点我_一键安装环境.bat」安装 Chrome。");
        string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "qianwen-audioread-profile");
        Log("正在清理此前的千问浏览器进程和运行时锁（登录 Cookie 保留）。", "info");
        StopQianwenProfileBrowsers(profile);
        Thread.Sleep(600);
        ClearQianwenRuntimeLocks(profile);
        int port = ChooseQianwenDebugPort(profile);
        StartQianwenChrome(chrome, profile, port);
        MarkQianwenLoginDone();
        if (WaitForQianwenCdp(profile, 10000, out int attached, port))
        {
            Log("已重新打开千问登录页面（调试端口 " + attached + "）。请完成登录后即可开始转写；转写时会先清理旧窗口再干净启动，登录状态保留。", "info");
            return;
        }
        string message = "已清理并尝试重新启动千问登录窗口，但未能开启调试端口。请再点一次「打开千问登录」。登录状态仍保留。";
        Log(message, "error");
        trayIcon?.ShowBalloonTip(4000, "lumi助手 V2.2", message, ToolTipIcon.Warning);
    }

    private void OpenGeminiLogin()
    {
        var config = LoadConfig();
        string browser = config.TryGetValue("geminiBrowser", out var choice) ? choice.ToString() ?? "chrome" : "chrome";
        using var definitions = JsonDocument.Parse(File.ReadAllText(Path.Combine(rootDir, "assets", "gemini-browsers.json"), Encoding.UTF8));
        if (!definitions.RootElement.TryGetProperty(browser, out var definition)) throw new InvalidOperationException("未知 Gemini 浏览器，请选择 Chrome 或 Edge Dev。");
        string label = definition.GetProperty("label").GetString()!;
        string? executable = definition.GetProperty("candidates").EnumerateArray()
            .Select(item => Environment.ExpandEnvironmentVariables(item.GetString()!)).FirstOrDefault(File.Exists);
        if (executable is null) throw new FileNotFoundException("未找到 " + label + "。请安装该浏览器或在设置中选择其他浏览器；未自动切换浏览器。");
        string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", definition.GetProperty("profileName").GetString()!);
        Process.Start(new ProcessStartInfo(executable)
        {
            UseShellExecute = true,
            Arguments = "--new-window --window-position=96,64 --window-size=1280,860 --user-data-dir=\"" + profile + "\" https://aistudio.google.com/prompts/new_chat"
        });
        Log("已使用 " + label + " 打开独立 Gemini 登录窗口，请完成 Google 登录；登录完成后关闭该窗口再开始任务。", "info");
    }

    private void OpenDeepSeekLogin()
    {
        string? chrome = FindChromeExecutable();
        if (chrome is null) throw new FileNotFoundException("未找到 Google Chrome，请先运行「1_首次使用点我_一键安装环境.bat」安装 Chrome。");
        string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "deepseek-profile");
        Process.Start(new ProcessStartInfo(chrome)
        {
            UseShellExecute = true,
            Arguments = "--new-window --window-position=96,64 --window-size=1280,860 --remote-debugging-port=9223 --user-data-dir=\"" + profile + "\" https://chat.deepseek.com/"
        });
        Log("已打开 DeepSeek 登录页面，请在浏览器中完成登录，并确认可进入专家模式。", "info");
    }

    private void OpenOutput(string? dir)
    {
        string path = string.IsNullOrWhiteSpace(dir) ? GetString(JsonSerializer.SerializeToElement(LoadConfig()), "outputDir", rootDir) : dir!;
        string outputPath = path;
        Directory.CreateDirectory(outputPath);
        Process.Start(new ProcessStartInfo("explorer.exe", "\"" + outputPath + "\"") { UseShellExecute = true });
    }

    private static bool IsUserOutputFile(string file)
    {
        string name = Path.GetFileName(file);
        if (name.Equals("qianwen-audioread.log", StringComparison.OrdinalIgnoreCase)) return false;
        if (name.EndsWith(".log", StringComparison.OrdinalIgnoreCase)) return false;
        string ext = Path.GetExtension(file).ToLowerInvariant();
        return ext is ".mp3" or ".wav" or ".m4a" or ".wma" or ".aac" or ".ogg" or ".amr" or ".flac" or ".aiff"
            or ".mp4" or ".wmv" or ".m4v" or ".flv" or ".rmvb" or ".dat" or ".mov" or ".mkv" or ".webm" or ".avi" or ".mpeg" or ".3gp"
            or ".md" or ".html" or ".docx" or ".txt" or ".pdf" or ".srt";
    }

    private void OpenPath(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return;
        if (File.Exists(path))
        {
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
            return;
        }
        if (Directory.Exists(path))
        {
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + path + "\"") { UseShellExecute = true });
        }
    }

    private void OpenFolder(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return;
        string? dir = File.Exists(path) ? Path.GetDirectoryName(path) : (Directory.Exists(path) ? path : Path.GetDirectoryName(path));
        if (!string.IsNullOrWhiteSpace(dir) && Directory.Exists(dir))
        {
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + dir + "\"") { UseShellExecute = true });
        }
    }

    private object ExportFiles(JsonElement payload)
    {
        string targetDir = payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("targetDir", out var dirProp) ? (dirProp.GetString() ?? "").Trim() : "";
        if (string.IsNullOrWhiteSpace(targetDir)) throw new InvalidOperationException("请先选择导出目标文件夹。");
        Directory.CreateDirectory(targetDir);
        var copied = new List<string>();
        int skipped = 0;
        if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("files", out var filesProp) && filesProp.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in filesProp.EnumerateArray())
            {
                string src = (item.GetString() ?? "").Trim();
                if (string.IsNullOrWhiteSpace(src) || !File.Exists(src)) { skipped++; continue; }
                string name = Path.GetFileName(src);
                string stem = Path.GetFileNameWithoutExtension(name);
                string ext = Path.GetExtension(name);
                string dest = Path.Combine(targetDir, name);
                int idx = 1;
                while (File.Exists(dest) && !string.Equals(Path.GetFullPath(dest), Path.GetFullPath(src), StringComparison.OrdinalIgnoreCase))
                {
                    dest = Path.Combine(targetDir, $"{stem} ({idx++}){ext}");
                }
                if (!string.Equals(Path.GetFullPath(dest), Path.GetFullPath(src), StringComparison.OrdinalIgnoreCase))
                {
                    File.Copy(src, dest, false);
                }
                copied.Add(dest);
            }
        }
        return new { targetDir, copiedCount = copied.Count, skippedCount = skipped, files = copied };
    }

    private string BuildTextPreview(string text)
    {
        text = (text ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
        return text.Length <= 1200 ? text : text[..1200] + "…";
    }

    private string BuildFileInputPreview(string[] files, bool includeContent)
    {
        var parts = new List<string>();
        foreach (string file in files.Take(6))
        {
            parts.Add(Path.GetFileName(file));
            parts.Add(file);
            if (includeContent && File.Exists(file))
            {
                try
                {
                    string text = File.ReadAllText(file, Encoding.UTF8)
                        .Replace("\r\n", "\n")
                        .Replace("\r", "\n")
                        .Trim();
                    if (!string.IsNullOrWhiteSpace(text))
                    {
                        parts.Add(text.Length <= 1200 ? text : text[..1200] + "…");
                    }
                }
                catch
                {
                    parts.Add("无法读取该文档内容预览。");
                }
            }
        }
        if (files.Length > 6) parts.Add($"还有 {files.Length - 6} 个文件未展开显示。");
        return string.Join("\n", parts.Where(item => !string.IsNullOrWhiteSpace(item)));
    }

    private async Task ResumeTask(JsonElement payload)
    {
        var config = JsonSerializer.SerializeToElement(LoadConfig());
        string outputDir = GetString(config, "outputDir", rootDir);
        string? taskId = payload.TryGetProperty("taskId", out var idEl) ? idEl.GetString() : null;
        TaskRecord? task = string.IsNullOrWhiteSpace(taskId)
            ? taskHistory.FirstOrDefault(item => item.Status == "failed" || item.Status == "stopped" || item.Status == "running")
            : taskHistory.FirstOrDefault(item => item.Id == taskId);
        if (task == null) throw new InvalidOperationException("没有找到可继续处理的任务。");

        if (task.Type.Contains("ai", StringComparison.OrdinalIgnoreCase) && task.Outputs.Any(path =>
            Path.GetFileName(path).Contains("_原文") && Path.GetExtension(path).Equals(".md", StringComparison.OrdinalIgnoreCase)))
        {
            await RetryAi(payload);
            return;
        }

        BeginTaskRecord("resume", task.Source, "继续上次任务");
        try
        {
            Log("开始继续处理上次任务。程序会检查已有记录和已有产物，避免重复上传。", "info");
            await RunTranscription(config, 0, 100, task.Type.Contains("ai", StringComparison.OrdinalIgnoreCase));
            NotifyIfNeeded(config, "继续处理完成", "已根据现有产物继续处理任务。");
            RefreshCurrentOutputs(outputDir);
            FinishCurrentTask("success", "归档完成", "继续处理已完成。");
        }
        catch (Exception ex)
        {
            FailCurrentTask(ex);
            throw;
        }
    }

    private async Task RetryExport(JsonElement payload)
    {
        var config = JsonSerializer.SerializeToElement(LoadConfig());
        string outputDir = GetString(config, "outputDir", rootDir);
        string? taskId = payload.TryGetProperty("taskId", out var idEl) ? idEl.GetString() : null;
        TaskRecord? task = string.IsNullOrWhiteSpace(taskId) ? null : taskHistory.FirstOrDefault(item => item.Id == taskId);

        BeginTaskRecord("retry-export", task?.Source ?? outputDir, "只重试导出");
        try
        {
            Log("开始只重试导出。若页面已有可导出记录，程序会跳过上传并直接导出缺失产物。", "info");
            await RunTranscription(config, 0, 100, false);
            NotifyIfNeeded(config, "导出重试完成", "已重试导出并整理结果。");
            RefreshCurrentOutputs(outputDir);
            FinishCurrentTask("success", "归档完成", "导出重试已完成。");
        }
        catch (Exception ex)
        {
            FailCurrentTask(ex);
            throw;
        }
    }

    private async Task RetryAi(JsonElement payload)
    {
        var config = JsonSerializer.SerializeToElement(LoadConfig());
        string outputDir = GetString(config, "outputDir", rootDir);
        string? taskId = payload.TryGetProperty("taskId", out var idEl) ? idEl.GetString() : null;
        string? mdPath = null;
        if (!string.IsNullOrWhiteSpace(taskId))
        {
            TaskRecord? task = taskHistory.FirstOrDefault(item => item.Id == taskId);
            mdPath = task?.Outputs?.FirstOrDefault(path => Path.GetFileName(path).Contains("_原文") && Path.GetExtension(path).Equals(".md", StringComparison.OrdinalIgnoreCase));
        }
        mdPath ??= Directory.Exists(Path.Combine(outputDir, "output"))
            ? Directory.GetFiles(Path.Combine(outputDir, "output"), "*_原文.md")
                .Concat(Directory.GetFiles(Path.Combine(outputDir, "output"), "*_原文导读.md"))
                .OrderByDescending(File.GetLastWriteTimeUtc)
                .FirstOrDefault()
            : null;
        if (string.IsNullOrWhiteSpace(mdPath) || !File.Exists(mdPath)) throw new InvalidOperationException("没有找到可用于 AI 总结的原文 MD。");
        BeginTaskRecord("retry-ai", mdPath, "只重试 AI 总结");
        try
        {
            var env = new Dictionary<string, string>
            {
                ["QW_TARGET_DIR"] = outputDir,
                ["QW_ISOLATED_SESSION"] = "1",
                ["QW_DEEPSEEK_DEBUG_PORT"] = AllocateDebugPort().ToString(),
                ["QW_DEEPSEEK_PROFILE"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "deepseek-profile-" + Guid.NewGuid().ToString("N")[..8]),
                ["QW_DEEPSEEK_BASE_PROFILE"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".openclaw", "deepseek-profile"),
                ["QW_DEEPSEEK_ENABLED"] = "1",
                ["QW_DEEPSEEK_HEADLESS"] = GetBool(config, "deepSeekHeadless", false) ? "1" : "0",
                ["QW_DEEPSEEK_THINKING_MODE"] = GetString(config, "deepSeekThinkingMode", "deep"),
                ["QW_AI_PROVIDER"] = GetString(config, "aiProvider", "deepseek"),
                ["QW_AI_API_BASE_URL"] = GetString(config, "aiApiBaseUrl", ""),
                ["QW_AI_API_KEY"] = GetString(config, "aiApiKey", ""),
                ["QW_AI_API_MODEL"] = GetString(config, "aiApiModel", ""),
                ["QW_AI_SUMMARY_PROMPT"] = GetString(config, "aiSummaryPrompt", ""),
                ["QW_LOW_RESOURCE_MODE"] = "1"
            };
            await SpawnTask("node.exe", new[] { qianwenScript, "--deepseek-md", mdPath }, "deepseek", 0, 100, "AI生成", env);
            RefreshCurrentOutputs(outputDir);
            FinishCurrentTask("success", "归档完成", "AI 总结已重新生成。");
        }
        catch (Exception ex)
        {
            FailCurrentTask(ex);
            throw;
        }
    }

    private void NotifyIfNeeded(JsonElement config, string title, string body)
    {
        if (GetBool(config, "notifyOnComplete", true))
        {
            if (trayIcon is not null && !releaseSmokeMode)
            {
                BeginInvoke(() => { try { trayIcon?.ShowBalloonTip(3500, title, body, ToolTipIcon.Info); } catch { } });
            }
            Log($"{title}：{body}", "success");
        }
    }

    private object StopActiveTask()
    {
        TaskRecord? task = activeTask.Value ?? currentTask ?? taskHistory.FirstOrDefault(item => item.Status == "running");
        if (task == null) return new { stopped = false, taskId = (string?)null };
        stopRequestedTaskIds[task.Id] = 0;
        Log("已请求停止当前任务。", "warn", task);
        StopCurrentProcess();
        FinishCurrentTask("stopped", "已停止", "用户停止了当前任务。", task);
        return new { stopped = true, taskId = task.Id };
    }

    private void StopCurrentProcess()
    {
        try
        {
            foreach (Process process in runningProcesses.Values)
            {
                if (!process.HasExited) process.Kill(true);
            }
        }
        catch { }
        runningProcesses.Clear();
    }

    private void LowerPriority(int pid)
    {
        RunHidden("powershell.exe", "-NoProfile -Command \"(Get-Process -Id " + pid + ").PriorityClass='BelowNormal'\"");
    }

    private void RunHidden(string file, string args)
    {
        try { Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = false, CreateNoWindow = true }); } catch { }
    }

    private void SendState(bool running, TaskRecord? explicitTask = null)
    {
        TaskRecord? task = explicitTask ?? activeTask.Value ?? currentTask;
        SendEvent("task-state", new { running, taskId = task?.Id, status = task?.Status });
    }

    private void SendProgress(int percent, string label, bool reset, TaskRecord? explicitTask = null)
    {
        TaskRecord? task = explicitTask ?? activeTask.Value ?? currentTask;
        int current = task?.Progress ?? activeProgress.Value;
        int next = reset && current == 0
            ? Math.Clamp(percent, 0, 100)
            : TaskLifecyclePolicy.NextProgress(task?.Status ?? "running", current, percent);
        activeProgress.Value = next;
        if (task != null) UpdateCurrentTask(StageFromLabel(label), next, label, task);
        SendEvent("task-progress", new { taskId = task?.Id, percent = next, label });
    }

    private string StageFromLabel(string label)
    {
        if (label.Contains("下载")) return "下载中";
        if (label.Contains("上传")) return "上传中";
        if (label.Contains("等待")) return "等待转写";
        if (label.Contains("导出")) return "导出原文";
        if (label.Contains("AI") || label.Contains("DeepSeek")) return "AI生成";
        if (label.Contains("整理") || label.Contains("完成")) return "归档完成";
        return string.IsNullOrWhiteSpace(label) ? "准备中" : label;
    }

    private void Log(string message, string type, TaskRecord? explicitTask = null)
    {
        TaskRecord? task = explicitTask ?? activeTask.Value ?? currentTask;
        var entry = new LogEntry
        {
            TaskId = task?.Id,
            Time = DateTime.Now.ToString("HH:mm:ss"),
            Type = type,
            Message = message
        };
        lock (taskSync)
        {
            recentLogs.Add(entry);
            while (recentLogs.Count > 300) recentLogs.RemoveAt(0);
            if (task != null)
            {
                task.Logs ??= new List<LogEntry>();
                task.Logs.Add(entry);
                while (task.Logs.Count > 120) task.Logs.RemoveAt(0);
                PersistTaskUnsafe(task);
            }
        }
        SendEvent("task-log", new
        {
            taskId = entry.TaskId,
            time = entry.Time,
            type,
            message
        });
    }
    private void SendEvent(string channel, object payload)
    {
        Post(new { kind = "event", channel, payload });
    }

    private Task Respond(int id, bool ok, object? result, string? error)
    {
        return Post(new { kind = "response", id, ok, result, error });
    }

    private Task Post(object message)
    {
        if (InvokeRequired)
        {
            BeginInvoke(new Action(async () => await Post(message)));
            return Task.CompletedTask;
        }
        if (webView.CoreWebView2 == null) return Task.CompletedTask;
        string json = JsonSerializer.Serialize(message, jsonOptions);
        webView.CoreWebView2.PostWebMessageAsJson(json);
        return Task.CompletedTask;
    }

    private string GetString(JsonElement element, string name, string fallback)
    {
        return element.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() ?? fallback : fallback;
    }

    private bool GetBool(JsonElement element, string name, bool fallback)
    {
        return element.TryGetProperty(name, out var p) ? p.ValueKind == JsonValueKind.True || (p.ValueKind != JsonValueKind.False && fallback) : fallback;
    }

    private int GetInt(JsonElement element, string name, int fallback)
    {
        return element.TryGetProperty(name, out var p) && p.TryGetInt32(out int value) ? value : fallback;
    }
}

internal sealed class TaskRecord
{
    public string Id { get; set; } = "";
    public string Type { get; set; } = "";
    public string Title { get; set; } = "";
    public string Source { get; set; } = "";
    public string Stage { get; set; } = "准备中";
    public string Status { get; set; } = "pending";
    public int Progress { get; set; }
    public string? InputPreview { get; set; }
    public string? Message { get; set; }
    public string? Error { get; set; }
    public DateTime StartedAt { get; set; }
    public DateTime? FinishedAt { get; set; }
    public List<string> Outputs { get; set; } = new();
    public List<LogEntry> Logs { get; set; } = new();
}

internal sealed class LogEntry
{
    public string? TaskId { get; set; }
    public string Time { get; set; } = "";
    public string Type { get; set; } = "info";
    public string Message { get; set; } = "";
}
