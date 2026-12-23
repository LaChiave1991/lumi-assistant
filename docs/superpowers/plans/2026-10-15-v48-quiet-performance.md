# V4.8 Implementation Plan

> Solo execution using superpowers:executing-plans, TDD and verification-before-completion.

**Goal:** 修复 Gemini 静默模式兼容性差异及任务列表频繁全量重建，独立发布 V4.8。
**Architecture:** 正常浏览器 + CDP 最小化；轻量合并快照 + keyed DOM + 按需日志。
**Tech Stack:** Node.js、Playwright CDP、WebView2、.NET 8、Python ZIP。
**Constraints:** 不操作用户任务、不补发消息、不改历史、不自动重复生成，V4.7 保持原样。

- [x] 1. tests/v48-quiet.test.cjs：验证无 headless、最小化核验、失败中止、原模式不变。先运行 node --test tests/v48-quiet.test.cjs 确认失败，再修改 lib/gemini-native-browser.cjs 与 gemini-article.cjs。静默参数仍用原 deepSeekHeadless，不增加迁移。执行实际 Edge Dev 本地页面探针。
- [x] 2. tests/v48-performance.test.cjs：compactSnapshot 不带日志正文、只读日志可查询、突发 update 仅发送首尾。先失败，再实现 lib/task-update-policy.cjs、queue-service.cjs、task-queue.cjs 的 getTaskLogs(taskId)，native 暴露 getTaskLogs。
- [x] 3. ui/task-list-view.js：createKeyedList 按 ID 复用、createScheduler 合并最新刷新。renderer 把 renderTasks 同步入口与 scheduleTaskRender 事件入口分开；保留轻量测试 DOM fallback。日志 details 仅展开填充，导出前读取完整缓存，错误不清缓存。浏览器用本地合成任务验证焦点、节点复用、计数、输出、实时日志与日志查询竞态。
- [x] 4. 更新 VERSION、native4.8项目、界面、发布工具、README；调整旧版本号断言及明确列出此次管线变动，不改旧 prompt 哈希。运行 node --test tests/*.test.cjs、dotnet build host/Lumi.V4.8.csproj -c Release -o verification/build-v48；隔离原生 smoke 验证版本和桥接。
- [ ] 5. package-v3.py 仅收发布白名单、排除用户数据；核对 ZIP CRC 与每个 manifest hash，生成 sha256。证据放 verification，不打包。交付时区分本地验证与用户 Google 复验。
