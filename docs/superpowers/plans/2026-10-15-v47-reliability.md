# V4.7 Reliability Implementation Plan

Solo executing-plans, no subagents.
**Goal:** 可靠配置/飞书记录、提交回执确认、稳定错误编号和脱敏诊断。
**Architecture:** Node json-state-store and C# JsonStateStore enforce same persistence contract; TaskQueue stores submission receipts in the existing atomic queue state; service status query and native bridge reconcile without re-executing. UI pending-submission controller locks only new submissions while unknown. Diagnostic allowlist excludes all free-text user content.

- [x] 1. Write failing storage/receipt/error/diagnostic tests; implement verified primary/backup storage and native config integration, Feishu journal and Node config fail-closed.
- [x] 2. Durable request receipt with atomic enqueue; validate batch before changes; native late-ACK handling and receipt queries; UI persistent unknown-state protection and explicit confirmation.
- [x] 3. Error codes and allowlisted diagnostics ZIP, native/helper tests, failure injection and actual UI tests. Preserve compact UI and original prompt.
- [x] 4. Full regression, isolated native smoke, compile, release ZIP, hash/privacy/extracted startup and previous-version audit; delivery.
