# Gemini 网页接入验证

## 实测

用户同意后，在已登录 AI Studio 的新对话设置 Gemini 3.8 Flash + High，提交一条非私人 HTML 短提示。最终返回包含 title=Lumi Gemini Smoke 和 GEMINI_HIGH_TEST_OK 的完整 HTML。与软件相同的 readOutput/extractHtml 实际模块在 CUA 页面上读取/核验成功，未读取思考内容或旧用户输入。页面实际模型控件/High 值已核对，截图和短 HTML 仅存 verification，不进入发布包。

## 自动化与原生

12 项 Gemini 回归覆盖：固定模型/High/TTS或alias拒绝、完整HTML与残缺拒绝、原文输入不截断、独立profile和端口、流式等待、旧对话拒绝、输入回读、取消、页面配额错误、超时、独立adapter路由和成品发布、续写不重复旧回复。完整回归 193/193 通过，0 项失败（最终日志 gemini-regression.log）。

原生编译 0 错误 0 警告。隔离配置桌面 smoke 退出 0，Gemini 选项存在且实际保存返回 gemini，登录按钮存在，说明可见；V3.1 图标、任务排序和进度间隔 8 秒仍正常。飞书禁用且没有真实历史任务执行。

## 发布边界

运行中的用户 V3.1 PID 87512 未关闭。EXE/DLL 无法在线替换，使用 staging 中新编译二进制制作完整更新包；用户正常退出后解压覆盖再启动。当前业务配置/登录凭据/历史成果不修改，原 V3.1 ZIP 保留。新包使用专用 profile，需要用户首次 Google 登录，没有复制 Edge 凭据。

真实短提示已验证，但独立软件 Chrome profile 尚未登录，没有宣称已经完成用户万字文章或视频全链路。没有重跑失败任务或补发飞书历史文件。页面变化、平台配额和安全阻断会明确失败，不静默换模型、不改变安全设置。
