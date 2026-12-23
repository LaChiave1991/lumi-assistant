# V3.2 完整发布验证

1. 独立目录 lumi助手_V3.2，保留 V3.1。不复制私人配置、浏览器状态、视频或历史队列。默认仍使用 QianwenWebViewV2 配置/.lumi-state-v3 历史及既有 Gemini profile，单实例锁共享以防双重机器人监听。
2. 193/193 回归通过，0 失败；新编译 .NET 8 原生 EXE/DLL 版本 3.2.0，0 警告 0 错误。完整软件包避免新界面/旧 DLL 混用。
3. 桌面隔离配置 smoke 退出 0：界面/标题 3.2，Gemini 登录按钮存在，实际 bridge 的 openGeminiLogin 函数存在，生成方式选择/保存 gemini 成功；图标、任务排序、成品入口和间隔 8 秒均正常。程序集包含 OpenGeminiLogin，确认之前缺失方法的问题不再存在。
4. Gemini 网页实测沿用此前已授权的非私人短测试：Flash 3.8 + High 可生成完整 HTML。没有在本轮重新生成文章或启动真实业务任务；用户需在独立 Chrome profile 首次登录，Edge 登录不复制。
5. 包校验：ZIP CRC 和 manifest 全文件 SHA256；排除验证日志/缓存/配置/凭据。V3.2 为完整新版本，直接运行新目录 EXE，无需再给 V3.1 打补丁。用户软件不自动重启。
