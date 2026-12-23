# Lumi V2.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 作者原标题批量流水线、任务即时交付与可验证加速，独立发布 V2.0。

**Architecture:** Node queue EventEmitter 按 metadata/download/transcribe/ai 调度，C# WebView2 宿主通过 JSON-lines 转发请求和事件。业务适配器复用已修复的脚本，独立目录、受限浏览器资源、输出原子发布。

**Tech Stack:** Node.js、PowerShell、Playwright、.NET 8 WinForms/WebView2。

## Global Constraints

- 作者标题准确；不可用 AI/BV 兜底冒充。每个任务和阶段结果即时可用。
- 下载 2/转写 1/网页 AI 1；API AI 可独立并发。输出按任务隔离，取消仅影响所属进程。
- 不覆盖 V1，不破坏其登录与用户配置。禁止按名字杀进程。
- 不牺牲成品质量换速度；20% 需要比较基准，否则报告未达目标。

### Task 1: 持久化队列与服务（主代理）
- [ ] 写 RED 测试：阶段重叠、并发上限、单任务完成早于整批、即时产物、错误隔离、取消、去重、重启恢复与秘密不进快照。
- [ ] 实现 `lib/task-queue.cjs` 与 `queue-service.cjs`。
- [ ] 与适配器契约集成，审查并验证。

### Task 2: 作者元数据与生产适配器（独立代理）
- [ ] 写 RED：作者标题原样、分 P 标识、非法字符、无标题失败、文件归属和产物即时发布。
- [ ] 实现 `lib/source-metadata.cjs`、`lib/task-adapters.cjs`、`lib/browser-pool.cjs`，不编辑其他任务文件。
- [ ] 正式函数：`resolveSource(input, options)`；`createAdapters({rootDir,...})` 返回 `{metadata,download,transcribe,ai,close}`，每阶段 `(task, ctx)`；ctx 包含 signal/log/publishOutput/update。
- [ ] self-review + task review。

### Task 3: 批量即时 UI（独立代理）
- [ ] RED 测试：运行时允许添加、active 多任务呈现、作者title、已有成品按钮不受busy禁用、取消按 taskId。
- [ ] 修改 ui 三文件 + `lib/task-view-policy.cjs`；兼容 snapshot `{tasks,active,current,history}`，旧 bridge 方法名不变。
- [ ] 增加下载并发设置；网页转写/AI 默认固定1说明，避免共享profile。self-review + task review。

### Task 4: 宿主、性能与发布（主代理）
- [ ] 构建兼容 C# 宿主 `host/Program.cs` + `host/QueueBridge.cs`，保持现有 config/dialog/login 接口；新任务接口提交后即返回。
- [ ] 对 fast mode 和 CDP 清理先测再改，保持 V1 31 个回归。
- [ ] GUI smoke、真实案例、队列吞吐对比，报告 20% 测试范围。
- [ ] 最终独立审查，保存说明、版本、图标、校验清单与不含私密状态的 ZIP。

当前安装目录不是 Git 仓库；隔离新版本并保留源码/测试/差异作为回溯，不改动无关 F 盘仓库。
