# Gemini 网页接入实施计划

1. 红绿测试 lib/gemini-web.cjs：固定模型/High 检查、完整 HTML、流式输出等待、空白新会话、未登录/配额诊断、输入不截断、取消和原文保留。
2. 新增 gemini-article.cjs 子进程入口，连接独立 gemini profile/CDP；adapter AI 选择 provider 后路由，保留原文来源校验、隔离输出与发布。
3. 修改 UI provider 选项/说明/登录按钮；C# 登录入口独立 profile，配置兼容，旧 provider 默认不变。网页 AI 并发保持 1。
4. 用 CUA 在已登录页面提交无私人数据短测试，验证模型/High/HTML。独立 profile 尚需用户通过登录按钮登录，不复制 Edge 凭据。
5. 全套 Node 回归、原生编译与隔离 GUI smoke、ZIP CRC/SHA256；运行实例不自动关闭，无法覆盖锁定 EXE 时保留原文件并提供新包。
