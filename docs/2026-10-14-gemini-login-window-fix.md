# V3.2 Gemini 登录窗口修复

根因：后台网页 AI 设置为 true。Gemini AI 失败后 pool 的持久浏览器仍可保留为空闲隐藏会话；C# 的打开登录前 release-browsers 条件只包含千问和 DeepSeek，遗漏 Gemini。因此 Process.Start 请求可能交给同 profile 的后台 Chrome，界面不弹出。

修复：将 open:gemini-login 纳入已有 queue:release-browsers 路径。服务检查无活动任务，pool 检查无忙碌 lease，再关闭自身空闲 contexts；保留登录目录、cookies、任务文件。启动登录 Chrome 明确添加 --new-window，无 --headless。外部浏览器不通过进程名杀死。

先写两项失败回归（释放条件包含 Gemini、可见新窗口参数），修复后完整 195/195 通过。原生编译 0 错误 0 警告；隔离桌面 smoke 退出 0，Gemini 按钮/bridge/设置保存正常。用户 V3.2 已退出后安装新版 EXE/DLL，未改私人配置、历史任务或已有成品。

本轮没有输入账号凭据或代替用户登录，也没有实际完成新 AI 文章；窗口显示和账号登录需用户在修复版点击按钮完成。原包保留，新修复包 CRC/逐文件 SHA256 核验。
