# V4.0 发布与验证

## 本次根因
用户提供的控件诊断明确定位 getByRole('button', /^Run\b/) 点击超时。Run 已可见、启用且稳定；ms-right-side-panel 下 Edit JSON schema 拦截指针。模型控件和 Thinking Level 均存在，不是模型控件未加载，也不是本次权限拒绝。

## 修复
Gemini 完整输入及模型/High 核验后关闭明确的运行设置侧栏，等待关闭完成，检查 Run 启用状态，先试点击再正常提交。只有试点击被指针遮挡、未发生真实提交且 Run 仍启用时使用 Ctrl+Enter 一次。真实点击失败不追加提交，避免重复；初次全文和续写共用路径。没有 force click、JS click 或修改网页 CSS。

错误提示清除 ANSI 控制码并保留错误首行，避免根因被尾部重试日志挤掉。诊断存有界错误摘要、相关控件和视口尺寸，不存原文全文。

## 验证结果
- 新增 5 项初始回归均失败，实现后通过；追加 Run 状态变化保护，总计完整回归 226/226，0 失败。
- Edge Dev 157.0.4322.0 本地实际浏览器布局：旧 Run 点击复现指针遮挡；新版侧栏关闭后 normalSubmissions=1；持续遮挡时 keyboardFallbackSubmissions=1。未发 Google 请求。
- .NET Release 编译 0 错误、0 警告。EXE ProductVersion 4.0.0；根目录 DLL 与构建 DLL SHA256 一致。
- 隔离原生 GUI 冒烟 exit 0，标题 V4.0、界面版本 4.0；Edge Dev 选择保存正确、保存成功提示可见、暖金图标加载、任务排序及成品按钮正常。测试关闭飞书，未发送消息。

## 安装与保留
独立目录 lumi助手_V4.0，独立完整包 lumi助手_V4.0.zip；保留 V3.3 及原发布包。沿用 QianwenWebViewV2 配置、.lumi-state-v3 历史和 Gemini 原登录配置。旧版与 V4.0 共用单实例锁，需正常退出旧版后启动。

真实历史、配置、文章文件均未修改；未运行失败任务或补发飞书。ZIP 排除 verification、浏览器配置、日志、测试媒体和私有配置，校验 CRC 及逐文件 SHA256。

本次验证覆盖已确认的 UI 遮挡问题，不等于 Google 真实任务已生成成功。用户启动 V4.0 后只重试 AI 进行实际任务验证。
