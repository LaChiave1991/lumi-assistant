# V4.4 Interaction and Feishu Implementation Plan

Single-person executing-plans; user approved full interaction and Feishu commands with <=6 digit numbers. No subagents.

**Goal:** 独立 V4.4，任务交互、设置草稿保护与飞书控制完整可用。
**Architecture:** UI interaction policy + persistent DOM controller; minimal renderer hooks. Persistent append-only task number registry shared by service and Feishu, strict command parser and owner checks, durable dedup and attachment retries. Existing pipeline unchanged.
**Tech Stack:** JavaScript, Node tests, Playwright local Chrome, .NET WebView2.

- [x] 1. Test first: add number/parser/command and UI policy tests; confirm failure before production changes. Write numeric design addendum: 1..999999, never reused, stable across restart; registry invalid or exhausted refuses controls instead of guessing.
- [x] 2. Implement registry + command policy and bridge integration: help/list/progress/stop/retry/results. Map UI and Feishu numbers from one registry; exact owner P2P; dedup; invalid number help; bounded replies and safe diagnostics; no real messages during tests.
- [x] 3. UI source tabs, stage descriptions, validation/submission lock, status/search filter, clear recovery, draft state and leave dialog, async save protection. Add actual browser checks for all three leave choices, failures and delayed bridge actions.
- [x] 4. Full tests, compile and native isolated smoke, extracted ZIP smoke, CRC/hash/privacy audit, screenshots and README. Preserve V4.3, config, history and login.
