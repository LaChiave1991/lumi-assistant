# V3.3 发布验证

## 功能
Gemini 的 Chrome / Edge Dev 可选设置，独立 profile，统一原生登录和任务启动定义。保存设置后非阻塞飘字 2.5 秒；失败不新增成功提示。

## 证据
- 新增浏览器、保存反馈及 renderer 集成测试；首次运行新增测试 8 项失败，实现后通过。
- 完整回归 208 项通过，0 失败；保留 High 异步确认、转写等待、来源校验、飞书和任务排序测试。
- .NET Release 编译 0 错误、0 警告。EXE 版本 3.3.0，DLL 与编译输出 SHA256 一致。
- 隔离 GUI 冒烟 exit 0：标题 V3.3，Gemini browser 保存值 edge-dev；真实保存按钮点击后 toastVisible=true、文案“设置保存成功”；任务中心、成品按钮、暖金图标和飞书间隔检查通过。
- 本机 Edge Dev 157.0.4322.0，真实启动独立临时 profile 成功；CDP 连接成功，contexts=1。该测试不使用私有登录配置、不提交文章。

## 范围与保留
V3.2 不覆盖。真实历史、配置、旧成品未修改。测试使用 verification 下隔离配置且关闭飞书，不发送消息。ZIP 排除 verification、浏览器数据、日志与媒体，逐文件 SHA256 和 ZIP CRC 检查。

Google 登录需要用户在 V3.3 的 Edge Dev 独立窗口完成；未进行登录后的全文生成实测，不宣称已消除所有 Gemini 网络错误。
