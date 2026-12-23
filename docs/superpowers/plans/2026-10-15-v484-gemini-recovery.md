# V4.8.4 Implementation Plan

Solo execution (user explicitly forbids subagents).
Goal: bounded Gemini recovery without duplicate submissions, and discoverable Feishu examples.
Architecture: focused retry coordinator plus existing page/submit helpers. Keep task-queue retry and file publishing semantics unchanged.
Tech: Node CommonJS, node:test, existing Playwright, .NET 8 WinForms.
Constraints: no historical task mutation, no prompt logging, no partial HTML, no new browser dependencies.

## 1. RED and Gemini recovery
- [x] Add tests/v484-gemini-recovery.test.cjs using injected virtual clock/page operations; verify 3 preflight attempts, 3 explicit-error attempts, unknown-send observation, no output-refresh, cancellation and deadline.
- [x] Run node --test tests/v484-gemini-recovery.test.cjs, require assertions failing for absent module/behavior.
- [x] Create lib/gemini-recovery.cjs; modify lib/gemini-web.cjs and lib/gemini-submit.cjs at actual failure boundaries. Mark pre-send versus unknown-send errors explicitly; wait output on same page after ambiguous submission.
- [x] Run feature and existing Gemini tests, fix root causes only.

## 2. RED and Feishu examples
- [x] Add tests/v484-feishu-examples.test.cjs for exact parser, full command coverage and authorized bridge dispatch without queue mutation; run expecting failure.
- [x] Modify lib/feishu-command-policy.cjs examplesText and lib/feishu-bridge.cjs dispatch; both help/examples share complete content.
- [x] Run Feishu suite with no real sends.

## 3. Release verification
- [x] Update VERSION, native/UI/README/packager release identifiers to 4.8.4; preserve old release-specific test fixtures.
- [x] Run node --test tests/*.test.cjs, build host/Lumi.V4.8.4.csproj, isolated native smoke and archive checksum inspection.
- [x] Record actual results and known verification limits. Do not claim real Google uptime guarantees or live Feishu delivery without observed test.

Results: 366/366 node tests; isolated Edge Dev local DOM tests; native build 0 warnings/errors; isolated native smoke 4.8.4 exit 0. Archive checks recorded at packaging. No live Google or Feishu generation/send performed.
