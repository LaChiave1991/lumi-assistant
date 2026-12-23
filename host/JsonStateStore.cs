using System.Text;
using System.Text.Json;

namespace QianwenWebView;
internal static class JsonStateStore
{
    public static (JsonElement Value, string? Notice) Read(string file)
    {
        if (!File.Exists(file) && !File.Exists(file + ".bak")) return (Parse("{}"), null);
        try { return (Parse(File.ReadAllText(file, Encoding.UTF8)), null); } catch { }
        JsonElement saved;
        try { saved = Parse(File.ReadAllText(file + ".bak", Encoding.UTF8)); }
        catch { throw new InvalidOperationException("[LUMI-STATE-CORRUPT] 设置主记录与备份均无法验证，原文件保留；请恢复备份。"); }
        if (File.Exists(file)) File.Copy(file, file + ".corrupt-" + Guid.NewGuid().ToString("N"));
        try { Atomic(file, saved.GetRawText()); }
        catch { throw new IOException("[LUMI-STATE-WRITE] 备份有效，但恢复写入失败，原件已保留。"); }
        return (saved, "[LUMI-STATE-RECOVERED] 设置已从验证通过的备份恢复，损坏原件已保留。");
    }
    public static string? Write(string file, JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object) throw new InvalidOperationException("[LUMI-STATE-SCHEMA] 设置必须为 JSON 对象。");
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file))!);
        if (File.Exists(file) || File.Exists(file + ".bak")) Read(file);
        string text = value.GetRawText();
        try { Atomic(file, text); }
        catch { throw new IOException("[LUMI-STATE-WRITE] 设置写入失败，旧记录保留。请检查空间、权限与占用。"); }
        try { Atomic(file + ".bak", text); return null; }
        catch { return "[LUMI-STATE-BACKUP] 设置已保存，但备份写入失败。请检查磁盘与占用。"; }
    }
    private static JsonElement Parse(string text)
    {
        using var doc = JsonDocument.Parse(text.TrimStart('\uFEFF'));
        if (doc.RootElement.ValueKind != JsonValueKind.Object) throw new InvalidDataException("Object expected");
        return doc.RootElement.Clone();
    }
    private static void Atomic(string file, string text)
    {
        string temporary = file + ".tmp-" + Guid.NewGuid().ToString("N");
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            { byte[] bytes = new UTF8Encoding(false).GetBytes(text); stream.Write(bytes); stream.Flush(true); }
            for (int attempt = 0; ; attempt++)
            {
                try { File.Move(temporary, file, true); break; }
                catch (IOException) when (attempt < 3) { Thread.Sleep(30); }
                catch (UnauthorizedAccessException) when (attempt < 3) { Thread.Sleep(30); }
            }
        }
        finally { try { if (File.Exists(temporary)) File.Delete(temporary); } catch { } }
    }
}
