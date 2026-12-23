using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

namespace QianwenWebView;

internal sealed record ClipboardCaptureItem(
    string Platform,
    string Kind,
    string Label,
    Color AccentColor,
    string Url,
    string DedupKey,
    string TitleHint,
    string[] Actions);

internal static class ClipboardLinkMatcher
{
    private const int MaxClipboardLength = 4000;
    private static readonly Regex UrlRegex = new(@"https?://[^\s<>""'，；。！？]+", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex BareBvRegex = new(@"^BV[0-9A-Za-z]{10}$", RegexOptions.Compiled);
    private static readonly Regex BracketTitleRegex = new(@"【([^【】]{2,80})】", RegexOptions.Compiled);
    private static readonly Regex BiliVideoPathRegex = new(@"^/(?:video/(?:BV[0-9A-Za-z]{10}|av\d+)|list/)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex BiliSpacePathRegex = new(@"^/(\d+)(?:/|$)", RegexOptions.Compiled);
    private static readonly Regex XyzEpisodePathRegex = new(@"^/episode/([A-Za-z0-9]{16,32})", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex XyzPodcastPathRegex = new(@"^/podcast/([A-Za-z0-9]{16,32})", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex YtShortsPathRegex = new(@"^/shorts/[A-Za-z0-9_-]{6,}", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex YtShortDomainRegex = new(@"^/[A-Za-z0-9_-]{6,}", RegexOptions.Compiled);
    private static readonly Regex FsBlogPathRegex = new(@"^/knowledge-project-podcast/[^/]+", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex NeteaseRegex = new(@"(?:song|playlist|album)\?id=\d+|/#/(?:song|playlist|album)\?id=\d+", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex TrailingPunctRegex = new(@"[.,;)\]}>》】""'，。；！？、]+$", RegexOptions.Compiled);

    public static ClipboardCaptureItem? Classify(string? rawText)
    {
        if (string.IsNullOrWhiteSpace(rawText)) return null;
        string text = rawText.Trim();
        if (text.Length > MaxClipboardLength) return null;

        string candidateUrl;
        var match = UrlRegex.Match(text);
        if (match.Success)
        {
            candidateUrl = TrailingPunctRegex.Replace(match.Value, "");
        }
        else if (BareBvRegex.IsMatch(text))
        {
            candidateUrl = "https://www.bilibili.com/video/" + text;
        }
        else
        {
            return null;
        }

        if (!Uri.TryCreate(candidateUrl, UriKind.Absolute, out var uri)) return null;
        if (uri.Scheme is not ("http" or "https")) return null;

        string host = uri.Host.ToLowerInvariant();
        string path = string.IsNullOrEmpty(uri.AbsolutePath) ? "/" : uri.AbsolutePath;
        string full = uri.AbsoluteUri;
        string titleHint = ExtractTitleHint(text, candidateUrl);

        // 1. Bilibili Creator Home
        if (host == "space.bilibili.com")
        {
            var m = BiliSpacePathRegex.Match(path);
            if (m.Success)
            {
                string canonical = "https://space.bilibili.com/" + m.Groups[1].Value;
                return new ClipboardCaptureItem("bilibili", "creator", "B站 UP 主主页", Color.FromArgb(251, 114, 153), canonical, canonical, titleHint, new[] { "monitor" });
            }
        }

        // 2. Bilibili Video / b23 short link
        if (((host == "bilibili.com" || host.EndsWith(".bilibili.com")) && BiliVideoPathRegex.IsMatch(path))
            || host is "b23.tv" or "www.b23.tv")
        {
            string dedup = NormalizeDedup(uri);
            return new ClipboardCaptureItem("bilibili", "media", "B站视频", Color.FromArgb(251, 114, 153), full, dedup, titleHint, new[] { "article", "learning", "memo", "music" });
        }

        // 3. Xiaoyuzhou Episode / Podcast
        if (host == "xiaoyuzhoufm.com" || host.EndsWith(".xiaoyuzhoufm.com"))
        {
            var ep = XyzEpisodePathRegex.Match(path);
            if (ep.Success)
            {
                string canonical = "https://www.xiaoyuzhoufm.com/episode/" + ep.Groups[1].Value;
                return new ClipboardCaptureItem("xiaoyuzhou", "media", "小宇宙播客", Color.FromArgb(59, 130, 246), canonical, canonical, titleHint, new[] { "article", "learning", "memo" });
            }
            var pod = XyzPodcastPathRegex.Match(path);
            if (pod.Success)
            {
                string canonical = "https://www.xiaoyuzhoufm.com/podcast/" + pod.Groups[1].Value;
                return new ClipboardCaptureItem("xiaoyuzhou", "creator", "小宇宙播客主页", Color.FromArgb(59, 130, 246), canonical, canonical, titleHint, new[] { "monitor" });
            }
        }

        // 4. YouTube Video / Shorts
        if (((host == "youtube.com" || host.EndsWith(".youtube.com"))
            && ((path.Equals("/watch", StringComparison.OrdinalIgnoreCase) && uri.Query.Contains("v=", StringComparison.OrdinalIgnoreCase)) || YtShortsPathRegex.IsMatch(path)))
            || (host == "youtu.be" && YtShortDomainRegex.IsMatch(path)))
        {
            string dedup = NormalizeDedup(uri);
            return new ClipboardCaptureItem("youtube", "media", "YouTube 视频", Color.FromArgb(239, 68, 68), full, dedup, titleHint, new[] { "article", "learning", "memo" });
        }

        // 5. fs.blog Podcast
        if ((host == "fs.blog" || host.EndsWith(".fs.blog")) && FsBlogPathRegex.IsMatch(path))
        {
            string dedup = NormalizeDedup(uri);
            return new ClipboardCaptureItem("fsblog", "media", "fs.blog 播客", Color.FromArgb(15, 118, 110), full, dedup, titleHint, new[] { "article", "learning", "memo" });
        }

        // 6. Netease Cloud Music
        if ((host == "music.163.com" || host.EndsWith(".music.163.com")) && NeteaseRegex.IsMatch(full))
        {
            string dedup = NormalizeDedup(uri);
            return new ClipboardCaptureItem("netease", "music", "网易云音乐", Color.FromArgb(225, 29, 72), full, dedup, titleHint, new[] { "music" });
        }

        return null;
    }

    private static string ExtractTitleHint(string text, string matchedUrl)
    {
        var bracket = BracketTitleRegex.Match(text);
        if (bracket.Success) return bracket.Groups[1].Value.Trim();
        string cleaned = text.Replace(matchedUrl, " ");
        cleaned = Regex.Replace(cleaned, @"复制.*打开.*$", "");
        cleaned = Regex.Replace(cleaned, @"https?://\S+", "", RegexOptions.IgnoreCase);
        cleaned = Regex.Replace(cleaned, @"\s+", " ").Trim();
        return cleaned.Length is >= 3 and <= 90 ? cleaned : "";
    }

    private static string NormalizeDedup(Uri uri)
    {
        try
        {
            var builder = new UriBuilder(uri);
            string q = uri.Query.TrimStart('?');
            if (!string.IsNullOrEmpty(q))
            {
                var kept = q.Split('&', StringSplitOptions.RemoveEmptyEntries)
                    .Where(kv =>
                    {
                        string k = kv.Split('=', 2)[0];
                        return !Regex.IsMatch(k, @"^(utm_|spm|from|share_|vd_source|buvid|is_story_h5|p_mid|unique_k|si|feature|pp)", RegexOptions.IgnoreCase);
                    });
                builder.Query = string.Join("&", kept);
            }
            builder.Path = builder.Path.TrimEnd('/');
            if (string.IsNullOrEmpty(builder.Path)) builder.Path = "/";
            return builder.Uri.AbsoluteUri;
        }
        catch
        {
            return uri.AbsoluteUri;
        }
    }
}

internal sealed class ClipboardToastForm : Form
{
    private const int WS_EX_TOPMOST = 0x00000008;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int SW_SHOWNOACTIVATE = 4;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_SHOWWINDOW = 0x0040;
    private static readonly IntPtr HWND_TOPMOST = new(-1);
    private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    private const int DWMWCP_ROUND = 2;
    private const int WM_HOTKEY = 0x0312;
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_NOREPEAT = 0x4000;

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll")]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    private readonly ClipboardCaptureItem capture;
    private readonly Func<ClipboardCaptureItem, string, Task<string>> onAction;
    private readonly Action<string> onDismiss;
    private readonly System.Windows.Forms.Timer tickTimer;
    private readonly int totalDurationMs;
    private int elapsedMs;
    private int targetY;
    private int animStep;
    private bool hovered;
    private bool completed;
    private bool hotkeysRegistered;
    private readonly Label titleLabel;
    private readonly Label subLabel;
    private readonly FlowLayoutPanel buttonRow;
    private readonly Panel progressTrack;
    private readonly Panel progressFill;

    protected override bool ShowWithoutActivation => true;

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            return cp;
        }
    }

    public ClipboardToastForm(
        ClipboardCaptureItem item,
        Func<ClipboardCaptureItem, string, Task<string>> actionHandler,
        Action<string> dismissHandler,
        int durationMs = 4500)
    {
        capture = item;
        onAction = actionHandler;
        onDismiss = dismissHandler;
        totalDurationMs = Math.Max(2500, durationMs);

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = Color.FromArgb(255, 255, 255);
        Size = new Size(444, 122);
        Opacity = 0.0;

        var badge = new Label
        {
            Text = item.Label,
            AutoSize = true,
            Font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold),
            ForeColor = Color.White,
            BackColor = item.AccentColor,
            Padding = new Padding(6, 2, 6, 2),
            Location = new Point(14, 13)
        };

        titleLabel = new Label
        {
            Text = item.Kind == "creator" ? "一键加入后台监控？" : item.Kind == "music" ? "一键加入无损音乐？" : "一键后台静默处理？",
            AutoSize = true,
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
            ForeColor = Color.FromArgb(28, 25, 23),
            Location = new Point(badge.Right + 10, 14)
        };

        var shortcutHint = new Label
        {
            Text = item.Actions.Length >= 2 ? "Alt+1/2" : "Alt+1",
            AutoSize = true,
            Font = new Font("Segoe UI", 8f, FontStyle.Regular),
            ForeColor = Color.FromArgb(148, 163, 184),
            Location = new Point(358, 15)
        };

        var closeBtn = new Label
        {
            Text = "✕",
            AutoSize = false,
            Size = new Size(24, 24),
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
            ForeColor = Color.FromArgb(148, 163, 184),
            Location = new Point(Width - 32, 8),
            Cursor = Cursors.Hand
        };
        closeBtn.Click += (_, _) => DismissAndClose("ignore");
        closeBtn.MouseEnter += (_, _) => closeBtn.ForeColor = Color.FromArgb(30, 41, 59);
        closeBtn.MouseLeave += (_, _) => closeBtn.ForeColor = Color.FromArgb(148, 163, 184);

        string preview = string.IsNullOrWhiteSpace(item.TitleHint) ? item.Url : $"{item.TitleHint} · {item.Url}";
        if (preview.Length > 68) preview = preview[..68] + "…";
        subLabel = new Label
        {
            Text = preview,
            AutoSize = false,
            Size = new Size(Width - 28, 22),
            Location = new Point(14, 42),
            Font = new Font("Microsoft YaHei UI", 8.5f),
            ForeColor = Color.FromArgb(100, 116, 139),
            AutoEllipsis = true
        };

        buttonRow = new FlowLayoutPanel
        {
            Location = new Point(12, 68),
            Size = new Size(Width - 24, 38),
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = false,
            BackColor = Color.Transparent,
            Padding = new Padding(0)
        };

        foreach (string action in item.Actions)
        {
            buttonRow.Controls.Add(CreateActionPill(action));
        }
        buttonRow.Controls.Add(CreateActionPill("ignore"));

        progressTrack = new Panel
        {
            Dock = DockStyle.Bottom,
            Height = 4,
            BackColor = Color.FromArgb(241, 245, 249)
        };
        progressFill = new Panel
        {
            Location = new Point(0, 0),
            Size = new Size(Width, 4),
            BackColor = item.AccentColor
        };
        progressTrack.Controls.Add(progressFill);

        Controls.Add(badge);
        Controls.Add(titleLabel);
        Controls.Add(shortcutHint);
        Controls.Add(closeBtn);
        Controls.Add(subLabel);
        Controls.Add(buttonRow);
        Controls.Add(progressTrack);

        // Adjust titleLabel after badge auto-sizes
        Load += (_, _) =>
        {
            titleLabel.Location = new Point(badge.Right + 8, 14);
            try
            {
                int pref = DWMWCP_ROUND;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
            }
            catch { }
            RegisterTransientHotkeys();
        };

        AttachHoverTracking(this);

        tickTimer = new System.Windows.Forms.Timer { Interval = 30 };
        tickTimer.Tick += OnTick;
    }

    private void RegisterTransientHotkeys()
    {
        if (hotkeysRegistered || IsDisposed) return;
        try
        {
            for (int i = 0; i < Math.Min(3, capture.Actions.Length); i++)
            {
                RegisterHotKey(Handle, 9101 + i, MOD_ALT | MOD_NOREPEAT, (uint)('1' + i));
            }
            hotkeysRegistered = true;
        }
        catch { }
    }

    private void UnregisterTransientHotkeys()
    {
        if (!hotkeysRegistered) return;
        hotkeysRegistered = false;
        try
        {
            for (int i = 0; i < 3; i++) UnregisterHotKey(Handle, 9101 + i);
        }
        catch { }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_HOTKEY && !completed)
        {
            int idx = m.WParam.ToInt32() - 9101;
            if (idx >= 0 && idx < capture.Actions.Length)
            {
                _ = ExecuteActionAsync(capture.Actions[idx]);
                return;
            }
        }
        base.WndProc(ref m);
    }

    private Control CreateActionPill(string action)
    {
        var (text, bg, fg) = action switch
        {
            "article" => ("深度长文", Color.FromArgb(194, 65, 12), Color.White),
            "learning" => ("交互学习页", Color.FromArgb(15, 118, 110), Color.White),
            "memo" => ("研报摘要", Color.FromArgb(37, 99, 235), Color.White),
            "music" => ("听音乐", Color.FromArgb(51, 65, 85), Color.White),
            "monitor" => ("加入博主监控", Color.FromArgb(194, 65, 12), Color.White),
            _ => ("忽略", Color.FromArgb(241, 245, 249), Color.FromArgb(71, 85, 105))
        };

        var btn = new Label
        {
            Text = text,
            AutoSize = true,
            MinimumSize = new Size(action == "ignore" ? 48 : 72, 28),
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Microsoft YaHei UI", 8.5f, action == "ignore" ? FontStyle.Regular : FontStyle.Bold),
            BackColor = bg,
            ForeColor = fg,
            Padding = new Padding(9, 4, 9, 4),
            Margin = new Padding(2, 3, 5, 0),
            Cursor = Cursors.Hand
        };
        Color hoverBg = action == "ignore"
            ? Color.FromArgb(226, 232, 240)
            : Color.FromArgb(Math.Max(0, bg.R - 18), Math.Max(0, bg.G - 18), Math.Max(0, bg.B - 18));
        btn.MouseEnter += (_, _) => { hovered = true; btn.BackColor = hoverBg; };
        btn.MouseLeave += (_, _) => { btn.BackColor = bg; };
        btn.Click += (_, _) =>
        {
            if (action == "ignore") DismissAndClose("ignore");
            else _ = ExecuteActionAsync(action);
        };
        return btn;
    }

    private void AttachHoverTracking(Control root)
    {
        root.MouseEnter += (_, _) => hovered = true;
        root.MouseLeave += (_, _) =>
        {
            var pt = PointToClient(Cursor.Position);
            hovered = ClientRectangle.Contains(pt);
        };
        foreach (Control child in root.Controls) AttachHoverTracking(child);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        using var pen = new Pen(Color.FromArgb(226, 232, 240), 1f);
        e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
    }

    public void ShowNoActivate()
    {
        var wa = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1280, 720);
        int x = wa.Right - Width - 16;
        targetY = wa.Bottom - Height - 16;
        Location = new Point(x, targetY + 18);
        ShowWindow(Handle, SW_SHOWNOACTIVATE);
        SetWindowPos(Handle, HWND_TOPMOST, Location.X, Location.Y, Width, Height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        tickTimer.Start();
    }

    private void OnTick(object? sender, EventArgs e)
    {
        if (IsDisposed) { tickTimer.Stop(); return; }
        if (animStep < 6)
        {
            animStep++;
            double ratio = animStep / 6.0;
            Opacity = Math.Min(0.98, ratio);
            int curY = targetY + (int)Math.Round((1.0 - ratio) * 18);
            Location = new Point(Location.X, curY);
        }

        if (completed)
        {
            elapsedMs += tickTimer.Interval;
            if (elapsedMs >= 1500) DismissAndClose("done");
            return;
        }

        if (!hovered)
        {
            elapsedMs += tickTimer.Interval;
            double remain = Math.Max(0.0, 1.0 - (double)elapsedMs / totalDurationMs);
            progressFill.Width = (int)Math.Round(Width * remain);
            if (elapsedMs >= totalDurationMs) DismissAndClose("timeout");
        }
    }

    private async Task ExecuteActionAsync(string action)
    {
        if (completed) return;
        completed = true;
        UnregisterTransientHotkeys();
        elapsedMs = 0;
        buttonRow.Enabled = false;
        titleLabel.Text = "正在静默入队…";
        progressFill.BackColor = Color.FromArgb(16, 185, 129);
        progressFill.Width = Width;
        try
        {
            string summary = await onAction(capture, action);
            if (!IsDisposed)
            {
                titleLabel.Text = "✓ " + summary;
                titleLabel.ForeColor = Color.FromArgb(6, 95, 70);
                subLabel.Text = "后台静默处理中，完成后自动保存到目录并推送飞书";
                buttonRow.Visible = false;
                elapsedMs = 0;
            }
        }
        catch (Exception ex)
        {
            if (!IsDisposed)
            {
                titleLabel.Text = "入队提示";
                titleLabel.ForeColor = Color.FromArgb(185, 28, 28);
                subLabel.Text = ex.Message;
                progressFill.BackColor = Color.FromArgb(239, 68, 68);
                elapsedMs = -1000;
            }
        }
    }

    private void DismissAndClose(string reason)
    {
        tickTimer.Stop();
        UnregisterTransientHotkeys();
        try { onDismiss(reason); } catch { }
        if (!IsDisposed) Close();
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        tickTimer.Stop();
        tickTimer.Dispose();
        UnregisterTransientHotkeys();
        base.OnFormClosed(e);
    }
}
