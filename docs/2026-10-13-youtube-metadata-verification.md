# YouTube 元数据截断：修复与验证

## 根因

用户链接 https://www.youtube.com/watch?v=PoDop1H64-s 在任务 39f13796eb894d79 的 metadata 阶段失败：yt-dlp 未返回有效来源元数据。yt-dlp 退出 0，完整 JSON 可解析，含 188 个格式和 177 个自动字幕语言，输出 11676791 字节。runProcess 仅保留 stdout 最后 4194304 字符，JSON 开头被丢失；该任务日志累计约 10220853 字符。另一个同链接任务为用户已停止。

## 修复

- source-metadata 用 --print 的字段选择 JSON 模板，只取 title/id/extractor_key/extractor/uploader/channel，保留作者原标题。默认 execFile 最大缓冲同步缩至 256 KiB。
- runProcess 增加 captureStdout/maxStdoutBytes/logStdout 选项；结构化输出完整捕获，按 UTF-8 字节检查，超限以 ESTDOUTLIMIT 明确拒绝，不静默截断。普通进度日志仍按原策略保留尾部。
- metadata 标准输出不分发到日志，标准错误仍可见。对队列执行路径与独立解析路径均生效。

## 验证

先写并观察 4 项回归失败，再实施修复，4 项全部转绿。完整测试 150/150，0 失败；两处改动模块 Node 语法检查通过。测试包含 6 MiB 完整 JSON、512 KiB 输出超过 256 KiB 限制、保留 stderr、紧凑字段查询与原始标题保留。

真实同一 YouTube 链接调用 Lumi adapters.metadata（隔离 verification 目录）和默认 resolveSource 均成功，得到 The Case for a ‘Normal’ A.I. Future  | The Ezra Klein Show，ID PoDop1H64-s。stdout 224 字节，日志 110 字符（Python 3.10 弃用提示）。没有自动下载媒体、转写、AI 或飞书回传，历史状态未修改。验证日志留 verification，不打入包。

当前用户程序保持运行，不重启它；用户下次正常退出并打开后加载新模块。独立 ZIP 合并现有进度设置和任务防串修复；原发布 ZIP 保留不变。发布脚本执行逐文件 SHA256 与 ZIP CRC 校验，排除私有配置、队列和浏览器状态。
