using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace QianwenWebView;

internal sealed class QueueBridge : IDisposable
{
    private readonly Process process;
    private readonly ConcurrentDictionary<long, TaskCompletionSource<JsonElement>> pending = new();
    private readonly ConcurrentDictionary<long, string> submittingRequests = new();
    private readonly SemaphoreSlim writer = new(1, 1);
    private long sequence;
    private readonly TimeSpan callTimeout, reconcileDelay;
    private bool disposed;
    public bool IsAvailable { get { try { return !disposed && !process.HasExited; } catch { return false; } } }
    private sealed class QueueRejectedException(string message) : InvalidOperationException(message);
    public static bool Handles(string channel) => channel == "tasks:get" || channel.StartsWith("task:", StringComparison.Ordinal) || channel.StartsWith("feishu:", StringComparison.Ordinal) || channel.StartsWith("music:", StringComparison.Ordinal) || channel.StartsWith("archive:", StringComparison.Ordinal) || channel.StartsWith("prompt:", StringComparison.Ordinal) || channel.StartsWith("system:", StringComparison.Ordinal);
    public QueueBridge(string root, Action<string, object> sendEvent, TimeSpan? callTimeout = null, TimeSpan? reconcileDelay = null)
    {
        this.callTimeout = callTimeout ?? TimeSpan.FromSeconds(30); this.reconcileDelay = reconcileDelay ?? TimeSpan.FromSeconds(10);
        var start = new ProcessStartInfo("node.exe")
        {
            WorkingDirectory = root, RedirectStandardInput = true, RedirectStandardOutput = true,
            RedirectStandardError = true, CreateNoWindow = true, UseShellExecute = false,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8, StandardInputEncoding = new UTF8Encoding(false)
        };
        start.ArgumentList.Add(Path.Combine(root, "queue-service.cjs"));
        start.ArgumentList.Add("--stdio");
        process = Process.Start(start) ?? throw new InvalidOperationException("Unable to start the V2 task queue.");
        _ = Task.Run(async () =>
        {
            try
            {
                while (await process.StandardOutput.ReadLineAsync() is { } line)
                {
                    using var document = JsonDocument.Parse(line);
                    var message = document.RootElement;
                    if (message.TryGetProperty("event", out var name))
                    {
                        if (message.TryGetProperty("data", out var data)) sendEvent(name.GetString() ?? "", data.Clone());
                    }
                    else if (message.TryGetProperty("id", out var id) && pending.TryRemove(id.GetInt64(), out var completion))
                    {
                        if (message.GetProperty("ok").GetBoolean()) completion.TrySetResult(message.GetProperty("result").Clone());
                        else completion.TrySetException(new QueueRejectedException(message.GetProperty("error").GetString() ?? "[LUMI-SERVICE-CALL] 调用失败"));
                    }
                }
                throw new IOException("V2 task queue exited.");
            }
            catch (Exception error) { foreach (var pair in pending.ToArray()) if (pending.TryRemove(pair.Key, out var request)) request.TrySetException(error); }
        });
        _ = Task.Run(async () => { while (await process.StandardError.ReadLineAsync() is { } line) sendEvent("task-log", new { message = line, type = "error", time = DateTime.Now.ToString("HH:mm:ss") }); });
    }
    public async Task<JsonElement> InvokeAsync(string channel, JsonElement payload, bool internalReconciliation = false)
    {
        if (disposed || process.HasExited) throw new InvalidOperationException("[LUMI-SERVICE-OFFLINE] 任务服务未就绪，请刷新状态后重试。");
        string? requestId = payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("requestId", out var request) ? request.GetString() : null;
        // An external status query must not race ahead of a still-sending request.
        // Internal reconciliation runs only after its original pipe write completed.
        if (channel == "task:request-status" && !internalReconciliation && requestId is not null && submittingRequests.Values.Contains(requestId))
            return JsonSerializer.SerializeToElement(new { status = "pending", requestId });
        bool submitting = requestId is not null && new[] { "task:download", "task:download-transcribe", "task:download-transcribe-ai", "task:transcribe-files", "task:summarize-markdown", "task:transcribe-dir", "task:rerun-ai" }.Contains(channel);
        bool written = false;
        long id = Interlocked.Increment(ref sequence);
        var completion = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending[id] = completion;
        if (submitting) submittingRequests[id] = requestId!;
        try
        {
            string json = JsonSerializer.Serialize(new { id, channel, payload = payload.ValueKind == JsonValueKind.Undefined ? (object)new { } : payload });
            await writer.WaitAsync();
            try { written = true; await process.StandardInput.WriteLineAsync(json); await process.StandardInput.FlushAsync(); written = true; }
            finally { writer.Release(); }
            var effectiveTimeout = channel is "system:update-ytdlp" or "archive:list" or "archive:synthesize"
                ? (callTimeout > TimeSpan.FromSeconds(180) ? callTimeout : TimeSpan.FromSeconds(180))
                : channel is "task:monitor-videos" or "task:monitor-check" or "music:add"
                    ? (callTimeout > TimeSpan.FromSeconds(120) ? callTimeout : TimeSpan.FromSeconds(120))
                    : callTimeout;
            try { return await completion.Task.WaitAsync(effectiveTimeout); }
            catch (TimeoutException) when (submitting)
            {
                // Query the durable receipt; never resend the mutating operation.
                for (int attempt = 0; attempt < 2; attempt++)
                {
                    try
                    {
                        var receipt = await InvokeAsync("task:request-status", JsonSerializer.SerializeToElement(new { requestId }), internalReconciliation: true);
                        if (receipt.TryGetProperty("status", out var status) && status.GetString() == "accepted")
                            return JsonSerializer.SerializeToElement(new { taskIds = receipt.GetProperty("taskIds"), requestId });
                    }
                    catch { }
                    try { return await completion.Task.WaitAsync(reconcileDelay); }
                    catch (QueueRejectedException) { throw; }
                    catch { }
                }
                throw new IOException("[LUMI-REQUEST-UNCERTAIN] 提交状态未确认。请确认提交状态，不要重复添加。");
            }
        }
        catch (QueueRejectedException) { throw; }
        catch (Exception) when (submitting && written)
        { throw new IOException("[LUMI-REQUEST-UNCERTAIN] 已发送请求但未确认回执，请先确认提交状态。"); }
        finally { pending.TryRemove(id, out _); submittingRequests.TryRemove(id, out _); }
    }
    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try
        {
            if (!process.HasExited)
            {
                process.StandardInput.WriteLine("{\"id\":0,\"channel\":\"queue:shutdown\",\"payload\":{}}");
                process.StandardInput.Flush();
                if (!process.WaitForExit(8000)) process.Kill(entireProcessTree: true);
            }
        }
        catch { /* Only this bridge's owned process tree may be stopped. */ }
        foreach (var request in pending.Values) request.TrySetException(new ObjectDisposedException(nameof(QueueBridge)));
        process.Dispose();
    }
}
