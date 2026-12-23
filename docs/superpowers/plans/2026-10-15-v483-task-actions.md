# V4.8.3 Implementation Plan

按 Superpowers executing-plans/TDD/verification-before-completion，单人执行。

- [ ] tests/v483-task-actions.test.cjs 先写失败；新增 task-operations-policy.cjs 提供 sourcePath/canRerunAi/verifiedOriginal，task-queue.cjs 增加 remove/rerunAi 与快照/恢复 tombstone 过滤，queue-state-store 校验软删除字段。
- [ ] task-adapters.cjs 在 rerun 元数据阶段使用原标题并发布新目录内的原文快照；queue-service 新只删记录/AI新任务接口，native 桥接新方法与 mutating request 通道；回执守卫测试保持。
- [ ] ui/task-actions.js、CSS及确认 dialog；renderer 小号更多菜单；task-list-view prune 被删除缓存，保留其他卡片/展开状态。浏览器模拟删除及 AI 操作断言当前设置/请求 ID/不覆盖旧文件。
- [ ] 4.8.3 版本、README和发布工具；全量 Node、旧 UI/回执/fs.blog兼容、.NET构建、隔离原生启动、ZIP CRC/manifest；保留所有旧版与用户历史。
