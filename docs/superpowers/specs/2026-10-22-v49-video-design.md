# V4.9 视频保存与直接分析

沿用用户“出方案后直接开始”授权；独立新版本，旧版不改。独立个人任务实施，不派子代理。

范围：新增 videoFormat(mp4/mkv/webm)、videoResolution(0/480/720/1080/1440/2160)、videoFps(0/24/25/30/50/60)、videoBitrateMbps(0=自动，0.1..100) 和 videoAnalysisPrompt。分辨率/帧率是上限，不升采样；码率是目标值，不假称精确恒定。用既有 yt-dlp+FFmpeg，不增加依赖。
下载先保存任务私有原始流，再按设置封装/必要转码，ffprobe 校验视频轨、时长、尺寸/帧率后原子发布。取消和失败不得发布残缺视频。不改变 MP3 路径。文件参数独立验证，不拼 shell 字符串。
新任务类型 download-video-ai 与 video-ai：明确视频模式，跳过 transcribe，强制使用 Gemini 独占会话；本地视频只读。保留原转写→文章入口。独立视频提示词只用于附件视频分析，输出完整 HTML。仅重试 AI 不下载；AI 重做新目录不覆盖。
沿用网页登录，不接 API，不用 YouTube 链接代替用户下载的视频。实际观察到 input[type=file][data-test-upload-file-input] 支持 video/*，上传前新建独立聊天，上传后必须确认附件名称/处理完成/Run 可用。无法确认不提交。已提交回执不明时不重发；新对话恢复时重新附加同一完整视频。
UI：常用设置增加视频参数，AI设置增加独立视频提示词；链接视频模式显示直接分析开关；本地文件增加直接分析按钮。既有按钮、草稿、保存提示、错误恢复兼容。飞书仍默认音频任务，视频任务的既有状态/结果命令正常。
涉及：ui/index.html, renderer.js, task-actions.js, interaction helpers；host/Program.cs 默认设置；queue-service.cjs 入参映射；task-queue.cjs 阶段/去重/重试；task-operations-policy.cjs 重做；task-adapters.cjs 下载与AI；gemini-article.cjs, gemini-web.cjs 附件准备；新增 lib/video-policy.cjs、video-media.cjs、gemini-video.cjs。测试、基线豁免、发布脚本版本同步。
备选仅限定下载源流无法满足固定封装/码率；全部强制转码浪费时间，故采用“源流优选，必要时转换”。
验证：node:test 覆盖格式白名单、参数注入、真实小视频 FFmpeg、队列跳过转写/重试/重做、附件延迟/失败/错误文件及恢复；隔离浏览器UI、真实网页附件小样本、原生隔离启动、ZIP校验。Google真实提交若未验证必须明确报告，不宣称云端稳定性保证。

实测补充：Edge Dev 最小化会导致视频 token 计算失败，正常窗口处理成功。视频静默上传时恢复 normal 窗口，处理和全文输入核验后恢复 minimized，再提交；每次新对话恢复均重新执行，日志明确短暂可见窗口。
