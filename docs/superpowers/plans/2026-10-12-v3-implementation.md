# Lumi V3.0 Implementation Plan

此文记录初版 10 秒同步的实现过程。当前发布已按用户批准改为默认 5 秒的可设置间隔，后续计划见 `2026-10-12-feishu-interval.md`。

> **For agentic workers:** Use superpowers:executing-plans task-by-task. User explicitly requires solo execution; no subagents.

**Goal:** 飞书链接驱动现有队列，每 10 秒返回进度和即时文档成品，独立 V3.0。

**Architecture:** `lib/feishu-cli.cjs` 管 CLI 进程、NDJSON 就绪与 bot 发送；`lib/feishu-bridge.cjs` 管受控事件入队、去重、10 秒通知、文档外发；queue-service 同一个 TaskQueue 接入，GUI 开关状态经原 C#桥接转发。

**Tech Stack:** Node.js、现有 .NET8/WebView2、lark-cli。

## Constraints
- 保留 V2，不启用缩短等待/20%加速。
- 当前 CLI bot；凭据留在 CLI；默认私聊+当前账号白名单。
- 全文作者标题与单任务产物即时交付不变；bot同步每10秒，失败不阻塞生产。
- 全部自己实现与审核。

### Task 1: CLI transport
- [ ] RED：shell false 参数安全、bot身份、ready marker、预解码事件、相对附件、shutdown EOF。
- [ ] GREEN：发现 Node CLI shim，超时 JSON envelope 解析，监听和发送封装。

### Task 2: event/notification bridge
- [ ] RED：owner链接自动三阶段、self/unknown/duplicate过滤、10秒tick、不等整批、附件去重、重连/发送失败隔离。
- [ ] GREEN：持久化 message/task映射和送达状态、幂等键、bounded重试。

### Task 3: integration and UI
- [ ] 新service通道 feishu:status/start/stop/configure；CLI状态与设置持久化不含secret。
- [ ] C#转发与GUI飞书状态/开关/说明；版本3.0和原图标。

### Task 4: real verification and package
- [ ] 全回归、GUI smoke、CLI真实收发和10秒tick；用用户测试链接检验真实入队。
- [ ] 原生EXE图标、版本、无私密状态ZIP、使用说明与校验。
- [ ] 本机权限/用户测试未满足时明确记录，不声称端到端通过。
