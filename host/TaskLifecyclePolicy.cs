namespace QianwenWebView;

internal static class TaskLifecyclePolicy
{
    private static readonly HashSet<string> TerminalStatuses = new(StringComparer.OrdinalIgnoreCase)
    {
        "success",
        "failed",
        "stopped"
    };

    public static bool CanTransition(string? currentStatus, string? nextStatus)
    {
        string current = NormalizeStatus(currentStatus);
        string next = NormalizeStatus(nextStatus);
        if (current == next) return true;
        if (TerminalStatuses.Contains(current)) return false;
        return current switch
        {
            "pending" => next is "running" or "failed" or "stopped",
            "running" => TerminalStatuses.Contains(next),
            _ => next == "running"
        };
    }

    public static int NextProgress(string? status, int currentProgress, int requestedProgress)
    {
        string normalized = NormalizeStatus(status);
        int current = Math.Clamp(currentProgress, 0, 100);
        int requested = Math.Clamp(requestedProgress, 0, 100);
        if (normalized == "success") return 100;
        if (normalized is "failed" or "stopped") return current;
        return Math.Max(current, requested);
    }

    public static string RecoverInterruptedStatus(bool hasVerifiedOutput)
    {
        return hasVerifiedOutput ? "success" : "stopped";
    }

    public static bool HasVerifiedOutput(string? taskType, IEnumerable<string>? outputPaths, DateTime startedAt)
    {
        string type = (taskType ?? string.Empty).Trim().ToLowerInvariant();
        DateTime freshnessFloorUtc = startedAt.ToUniversalTime().AddMinutes(-2);
        HashSet<string> allowedExtensions = type == "download"
            ? MediaExtensions
            : type.Contains("ai", StringComparison.OrdinalIgnoreCase) || type.Contains("markdown", StringComparison.OrdinalIgnoreCase)
                ? HtmlExtensions
                : DocumentExtensions;

        return (outputPaths ?? Array.Empty<string>()).Any(path =>
        {
            if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return false;
            var info = new FileInfo(path);
            return info.Length > 0
                && info.LastWriteTimeUtc >= freshnessFloorUtc
                && allowedExtensions.Contains(info.Extension);
        });
    }

    private static readonly HashSet<string> MediaExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp3", ".wav", ".m4a", ".wma", ".aac", ".ogg", ".amr", ".flac", ".aiff",
        ".mp4", ".wmv", ".m4v", ".flv", ".rmvb", ".dat", ".mov", ".mkv", ".webm", ".avi", ".mpeg", ".3gp"
    };

    private static readonly HashSet<string> DocumentExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".md", ".html", ".docx", ".txt", ".pdf", ".srt"
    };

    private static readonly HashSet<string> HtmlExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".html", ".htm"
    };
    private static string NormalizeStatus(string? status)
    {
        return string.IsNullOrWhiteSpace(status) ? "pending" : status.Trim().ToLowerInvariant();
    }
}
