# Feishu Progress Interval Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans. 用户要求单人完成，禁止子代理。

**Goal:** 默认 5 秒的可配置飞书进度同步，热保存生效，保持即时成品交付。

**Architecture:** 共享纯配置校验函数供 Node 和浏览器使用；FeishuBridge.configure 仅重设 interval，queue-service 在保存后调用它；界面读写配置和显示生效值。

**Tech Stack:** Node.js CJS、HTML/JS、现有 WinForms/WebView2。

## Global Constraints

最小 5 秒整数；最大 2147483 秒为单定时器技术限制；缺失默认 5；不关闭任务/consumer；不覆盖原 ZIP；单代理；不改变网络错误重试退避。

### Task 1: 后端计时和动态文案

Files: lib/feishu-progress-policy.cjs, lib/feishu-bridge.cjs, queue-service.cjs, tests/v3-feishu-interval.test.cjs, tests/v3-feishu.test.cjs。
- [x] 写默认、8 秒、无效值、热更新、重复保存、关闭清理、连接中更新、立即成品通知的测试，运行确认 RED。
- [x] 实现纯校验模块和 bridge.configure，更新 controller 路由及消息文案。
- [x] 跑后端测试确认 GREEN，不增加 consumer，不重新 enqueue。

### Task 2: 设置界面

Files: ui/index.html, ui/renderer.js, host/Program.cs, tests/v2-ui.test.cjs。
- [x] 写 UI 配置往返、输入校验和状态展示测试，确认 RED。
- [x] 增加数字输入和生效值；共享 policy；host 默认 5 秒。
- [x] 保存经现有 config:save/feishu:configure 热更新；确认原 UI 回归全部通过。

### Task 3: 验证及发布

Files: README_V3.0.md, release-tools/package-v3.py, verification。
- [x] 完整回归、编译、隔离 GUI smoke，验证设置可见且可输入 8 秒。
- [x] 更新 README，用新名字打包，验证 manifest、ZIP CRC/SHA256，无凭据/缓存/日志。
- [x] 不关闭用户任务；交付新 ZIP 和原程序路径、设置操作说明。
