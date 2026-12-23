# Gemini High 异步设置修复

实际网页复现：点击 High 后即时读回控件内容为 `Medium\nLow\nMedium\nHigh`，随后才变为 `High`。旧实现立即检查，误把下拉菜单关闭过程当成设置失败。

修复：自动选择 High 后，每 250 ms 读回一次，最多约 30 秒；只有控件实际值严格为 High 才进入提交。下拉选项包含 High 不代表当前已选 High。支持取消，超时保留实际控件内容用于诊断，不提交原文。

验证：新增三项回归测试；修复前 prepare 测试复现原错误，修复后通过。使用实际 Google AI Studio 独立新对话，先切回 Medium，再由修复后的 ensureHigh 自动切换，最终读回 High。未提交生成请求，未改历史任务或文件。

部署：仅修改外部 JavaScript 模块，不需要重编译 EXE。正常关闭并重新打开程序后，对失败任务只重试 AI。
