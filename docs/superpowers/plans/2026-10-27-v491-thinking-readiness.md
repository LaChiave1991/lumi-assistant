# V4.9.1 Implementation Plan

Solo. Minimal release isolated from V4.9; no subagents, no user task changes.
1. RED tests/v491-gemini.test.cjs for Low/Medium/High and invalid values; settings reopen after lost panel; normalized task dedup; pre/post prepare window lifecycle.
2. Modify lib/gemini-settings.cjs normalizeThinkingLevel; lib/gemini-web.cjs assert/prepare/generate/final verification use expected level; keep ensureHigh wrapper for old callers. Preserve ordinary prompt and video attachment checks.
3. Modify task-adapters envFor, gemini-article child, TaskQueue fingerprint, UI fill/collect/dropdown, native defaults and release identifiers. Reuse existing config/receipts/dirtiness/saved-toast.
4. Add bounded output wake on actual no-progress, bounded diagnostic/close and readiness error summary. No page reload/resend after unknown submission.
5. Full Node tests, offline Playwright UI/fault cases, native .NET build and isolated save roundtrip, manifest preservation audit, ZIP/extracted smoke; publish new sibling release only through authorized file-copy operation.

Verification: local browser Low/Medium/High selected, submitted once and final-verified; UI save roundtrip and separate text/video prompts; native medium save/reload and three options; .NET build 0 warnings/errors. Full node test results in verification/v491-tests.txt. Live Google check stopped on existing-profile busy, no user browser was taken over. Prior default article prompt, media download, transcript and provenance engines unchanged.
