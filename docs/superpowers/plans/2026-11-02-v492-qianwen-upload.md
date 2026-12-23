# V4.9.2 Qianwen Upload Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline. No subagents per user instruction.

**Goal:** Use normal headed Chrome and safe, resumable upload recovery.
**Architecture:** Reuse owned native-browser launch. Add qianwen-upload.cjs for chooser, retry journal and sanitized network diagnostics. Extend source proof only for validated generated aliases. Keep existing outputs and AI paths.
**Tech Stack:** Node.js node:test, Playwright CDP, C# .NET8 WinForms.

## Global Constraints
- Release 4.9.2 in a new directory; do not mutate 4.9.1 or user task history.
- Three attempts only for confirmed upload failure; no retry for unknown outcome.
- Never refresh during upload. Quiet means headed, minimized only after upload.
- Keep default article prompt unchanged.

### Task 1: Failure reproduction
- [x] Add tests/v492-qianwen.test.cjs for native launch, filechooser validation, bounded retry, journal resume/corruption, provenance aliases and upload refresh exclusion.
- [x] Run `node --test tests/v492-qianwen.test.cjs`, capture expected missing behavior failures.
### Task 2: Upload behavior
- [x] Add lib/qianwen-native-browser.cjs and lib/qianwen-upload.cjs; expose native context for fallback and route transcribe pool to native launcher.
- [x] Update qianwen-audioread-auto.js to call selectUploadFile and runUploadWithRecovery; map retry filenames back to source filenames; no pending-upload refresh; minimize after handoff.
- [x] Extend lib/transcript-provenance.cjs with strict generated retry-alias proof version 2, retaining version 1.
- [x] Run feature tests; update test-only pool injection for native launch.
### Task 3: Verification and release
- [x] Update current version references, native project and README to 4.9.2, retain historical tests/docs versions.
- [x] Run all tests and isolated native build/smoke; compare default prompt and prior manifest.
- [ ] Build clean ZIP and verify every manifest hash; publish new directory and checksum without overwriting any target.
