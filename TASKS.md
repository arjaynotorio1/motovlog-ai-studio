# Tasks — Motovlog AI Studio

Working task list. Milestone definitions and acceptance criteria live in `IMPLEMENTATION_PLAN.md`; this file tracks execution state. Update at the end of every work session.

## Milestone 0 — Repository reconnaissance ✅ COMPLETE (2026-10-22)

- [x] Environment verified: Python 3.10.4, numpy 2.2.2, pip 22.0.4, ffmpeg/ffprobe 9.0, git 2.44.0, Pillow 11.0.0; **jsonschema not installed**
- [x] Suite inspected at `C:\Users\pcuser\Documents\Skills\motovlog-production-suite` (docs 01/03/04/05/06/08, tool CLIs, schemas, example)
- [x] Baseline check: 7 example artifacts validate via built-in subset validator
- [x] Repo initialized in `production suite/`; plan renamed to `IMPLEMENTATION_PLAN.md`; initial commit `98998ba`
- [x] Produced: `RECON_REPORT.md`, `ARCHITECTURE.md`, `API_CONTRACTS.md`, `DATABASE_SCHEMA.md`, `TASKS.md`, `TESTING_STRATEGY.md`, `DECISIONS.md`

**Key finding:** `run_fast.py` is the only deterministic end-to-end workflow; Director-style production requires an LLM and is deferred to M4.

## Milestone 1 — Local processing proof ✅ COMPLETE (2026-10-22)

**User actions needed:**
- [x] Real ride clip provided: `E:\Reels\x2-009-naka-black\FINAL\instagram_reels\mixed.mp4` (30s, 1080×1920, aac)

**Backend:**
- [x] `backend/` skeleton: FastAPI app, config (suite path, projects root, DB URL), health endpoint
- [x] Deps installed in `backend/.venv`: fastapi, uvicorn, sqlalchemy, alembic, pydantic, python-multipart, pytest, httpx, jsonschema, numpy, Pillow
- [x] Alembic initial migration `90501c2ee5d1` (projects, media_assets, jobs, stage_runs, artifacts + partial unique index)
- [x] `suite_tools.py` adapter: project_init, project_state, probe_media, run_fast, validate_artifact (arg arrays, timeouts, taskkill /T /F cancel)
- [x] Projects router: create/list/get (PROJECT.json ingest)
- [x] Media router: path-based import (copy into `INPUT/`), rescan+probe, `.insv`/extension whitelist
- [x] Job runner: single-worker queue, stages `probe → fast_run → validate`, cooperative cancel + hard kill, per-job log file, startup recovery (queued re-enqueued, running marked failed)
- [x] Jobs router: create/status/log-tail/cancel
- [x] Artifacts: registered from `REPORTS/fast-run.json`, ffprobe validation, range-streaming preview
- [x] 18 tests passing (unit + API + E2E on synthetic fixture) — `pytest tests -q` → 18 passed

**Frontend:**
- [x] Vite + React + TS scaffold; typed API client; `/api` proxy
- [x] Projects page (list + create) · Project page (import, job form, stage timeline, live log, artifacts, preview player)
- [x] Polling (1.5 s) for active job + log tail

**Acceptance evidence (2026-10-22, all commands actually run):**
- Real clip E2E: project `x2-009-e2e-test` (`E:\Reels\x2-009-e2e-test`), job `98d05f04…` → **succeeded in 25.4 s**, stages probe/fast_run/validate all succeeded
- Output: `E:\Reels\x2-009-e2e-test\FINAL\instagram_reels\mixed.mp4` — ffprobe duration exactly **20.000 s**
- Preview endpoint: HTTP 206 `bytes 0-65535/60595802`, `video/mp4`
- Source integrity: original `x2-009-naka-black` file unchanged (91,287,016 bytes, mtime 30/09); `project_state.py check` → "1 source file(s) intact, project is consistent"
- Browser-closed resilience: job ran with no browser open (API-driven)
- Restart recovery: backend killed + restarted; project and suite state intact
- Failure path: silent clip → job fails at probe with "no clip in INPUT/ has an audio track", visible in job error + stage details
- Job ran while browser is closed: yes (no browser involved)

**Deferred within M1:** multipart upload endpoint (path-based import shipped), chat/providers/publishing (later milestones).

## Milestone 2 — Dashboard and review ✅ COMPLETE (2026-10-22)

- [x] Job history endpoint + UI table (all jobs, statuses, per-stage pills, errors)
- [x] Safe retry/rerun: `POST /api/jobs/{id}/retry` (new job, same validated options; refuses while a job is active; "Run again" for succeeded, "Retry" for failed/cancelled)
- [x] Version outputs: every run registers `master_mix` (`AUDIO/vNNN/mixed.mp4`, never overwritten) alongside `final_video` (FINAL name); rerun verified to leave versioned bytes intact
- [x] Approvals: `approvals` table + migration `f260907ebf08`; approve/reject with notes bound to a specific artifact id, snapshotting path+size so later file changes surface as `file changed` on the approval record
- [x] QC display: `qc_check` job type runs the suite's `qc_measure.py` on any final/master/preview artifact, registers `qc_report`, UI shows status/scores/issues with route_to
- [x] Live verification on `x2-009-e2e-test`: rerun → succeeded (AUDIO/v002 registered); QC → REVISION_REQUIRED overall 91 (visual 71: crushed blacks — the suite's QC failing a real reel, i.e. working); approve/reject recorded with notes

**Acceptance:** a user can inspect and approve a specific output version without editing files manually — demonstrated.

## Milestone 4 — AI-assisted production and text chat ✅ COMPLETE (2026-10-22)

- [x] `chat_messages` table (migration `e301bd8f8a1a`); provider-agnostic `complete()` client
- [x] `POST /api/projects/{id}/chat`: project context → provider → strict JSON plan (`reply/question/action`) → validation → stored assistant message with proposed actions
- [x] Action whitelist: `create_fast_job`, `qc_check` only; invalid output (non-JSON, unknown type, bad options) is dropped into warnings and executes nothing (D17)
- [x] Execute/dismiss endpoints; job creation via the same internal function as the manual endpoint
- [x] Frontend Assistant panel: history, optimistic send, proposed-action cards with Run/Dismiss, executed badges
- [x] 5 M4 tests incl. "invalid model output cannot trigger arbitrary commands"; **47 total passing**
- Note: live chat requires an enabled provider with a working key (Settings). Acceptance ("a creative request can create a reviewable production job") is covered by tests against the fake provider.

## Milestone 5 — Publishing through n8n ✅ COMPLETE (2026-10-22)

- [x] `publish_jobs` / `publish_results` tables (migration `3aa010f6caa5`) with UNIQUE idempotency key
- [x] Approval gate: publish (non-dry-run) requires an `approved` review whose size snapshot still matches (D18)
- [x] Modes: `now` (immediate submit), `schedule` (future, tz-aware), `dry_run` (full payload build, no n8n call)
- [x] Webhook client: `X-Studio-Secret` header, `media_delivery: local_path`, 2xx acceptance, failures → `failed` with actionable `last_error`
- [x] Callback endpoint for n8n result reporting (`published`/`failed` + external id), secret-checked
- [x] Retry (bounded attempts) and cancel; per-platform state machine pending→submitted→published/failed
- [x] Publish panel: platform checkboxes, metadata, mode selector, per-platform results, retry/cancel
- [x] 8 M5/M6 tests with a fake n8n server (approval refusal, duplicate 409, secret, failure+retry, callback, not-configured)

## Milestone 6 — Background scheduler and restart recovery ✅ COMPLETE (2026-10-22)

- [x] 15 s scheduler scan submits due scheduled publishes; same scan runs at startup, so restarts lose nothing (D19)
- [x] Startup recovery marks interrupted `submitting` rows failed with explicit errors; queued render jobs re-enqueue automatically (M1 behavior)
- [x] Asia/Manila default: `datetime-local` input interpreted as `+08:00`; naive and past datetimes rejected
- [x] Health exposes `publish_scheduled / publish_failed / publish_overdue`
- [x] Tests: due-job submission via `scheduler.submit_due()`, restart recovery marking, cancel

## Milestone 7 — Windows launcher and packaging ✅ COMPLETE (2026-10-22)

- [x] Backend serves the built frontend (`frontend/dist`) with SPA fallback — one server, one port
- [x] `scripts/start-studio.ps1`: venv/deps checks, migrations, frontend build if missing, start + open browser; `scripts/stop-studio.ps1`
- [x] Live verification: launcher start → health ok → `/` and `/settings` served (SPA) → API + projects accessible
- [x] README: install / run / update / backup / recovery operations
- [x] Deliberate: no .exe packaging yet (D20)

## Milestone 8 — Optional voice and specialist agents ✅ CLOSED (2026-10-22)

- Voice: not implemented — optional per plan, no current demand (D20)
- Specialist agents: none added — single-agent design suffices; the chat action interface is the future seam (D20)

## Milestone 3 — AI provider foundation ✅ COMPLETE (2026-10-22)

- [x] Provider usage verified against official docs before coding: Z.ai standard endpoint `https://api.z.ai/api/paas/v4` (OpenAI-compatible); **GLM Coding Plan keys documented by Z.ai as limited to supported coding tools — not valid for this app** (Standard API key required)
- [x] `app/providers/`: registry (zai_glm, openai, anthropic), keyring-backed secrets (Windows Credential Manager, no plaintext fallback), test clients for openai_chat + anthropic protocols with error classification and key redaction
- [x] `provider_configs` table (migration `8f67fafddbc6`) — metadata only, never secrets
- [x] Settings API: list (masked), save config + key, delete key, connection test (`409 no_api_key`, one-shot key support)
- [x] Global error shape `{"error": {code, message}}` (D16)
- [x] Frontend Settings page: per-provider form, masked key handling, Test typed/stored key, Remove key, coding-plan warning banner
- [x] 11 M3 tests incl. local fake provider server (no real network in tests); **34 total passing**
- [x] Live verification: real request to api.z.ai with a dummy key → HTTP 401 in 188 ms, Z.ai's message + actionable hint, key not present in the response

**User action to finish the acceptance line "test succeeds":** obtain a Standard API key (pay-as-you-go) from https://z.ai/manage-apikey/apikey-list (or OpenAI/Anthropic console), paste it in Settings → Save → "Test stored key". ~~Until then the accurate failure path is demonstrated.~~ **RESOLVED 2026-10-22:** the provider was switched to the GLM Coding endpoint (`https://api.z.ai/api/coding/paas/v4`) with a working key; connection test now returns **HTTP 200 in ~1.5 s** (verified through the app's test endpoint). Diagnosis trail for 429/1113: standard endpoint rejects coding keys with "no resource package"; error codes distinguish entitlement (1113) from quota (1308/1310/1316+) and model gaps (1311) — see the investigation in session notes of 2026-10-22.

**Acceptance:** configured provider test succeeds **or** provides an accurate actionable failure — demonstrated both in tests (fake server: success + 401) and live (Z.ai 401 with hint); secrets never appear in frontend responses or logs — asserted in tests.

## Milestone 9 — Unified runtime & lifecycle management ✅ COMPLETE (2026-10-28)

- [x] `start-platform.cmd/.ps1` + `stop-platform.cmd/.ps1`: one shortcut starts studio + n8n natively, health-gated, browser after readiness, `-NoBrowser`/`-Rebuild` supported; studio-only scripts unchanged and still working
- [x] Idempotent startup: owned running services are reused; foreign processes on our ports are reported, never killed
- [x] Safe shutdown: ownership via pidfile + uvicorn signature + repo ancestry (venv redirector discovery, D21); reverse order (studio → n8n); active renders require explicit confirmation (timeout defaults No); listeners confirmed gone; incomplete stops exit non-zero
- [x] Publishing integration without secrets in files: `-EnablePublishing` writes a URL-only marker + secret stays in Windows Credential Manager; normal start removes the marker (D22); secret never printed (asserted in tests)
- [x] Docker: not a dependency; native n8n via existing npm install; no logon auto-start; no .exe (per requirements)
- [x] `scripts/test-platform.ps1` lifecycle suite — **35/35 passing**: cold start, repeated start, publishing flag on/off + secret redaction, foreign-port conflict, active-work protection, render completion with platform up, graceful + repeated stop, restart recovery, data preservation (E:\Reels, suite untouched, SQLite integrity, credential present)
- [x] Backend: `active_jobs` in /api/health; publish config file fallback (env wins) with unit test; conftest create_all fix for order-independent tests — **50/50 pytest passing**
- [x] Test-project artifacts cleaned from E:\Reels and app.db after each verification run

## n8n publishing integration (M9 follow-up) ✅ COMPLETE (2026-10-28)

- [x] n8n API key stored in Windows Credential Manager (never printed/logged/committed)
- [x] Workflow "Motovlog Publish (STUB)" created + activated via n8n public API: secret-gated webhook → per-platform items → callback → response
- [x] Launcher waits for webhook registration after n8n health (404 race fixed)
- [x] Callback race fixed: submission never downgrades callback-set states
- [x] Live verification: dry run ✓ · end-to-end publish → `published ext=stub-youtube_shorts` ✓ · duplicate 409 ✓ · retry refusal on non-failed ✓ · backend 50/50 ✓
- [ ] **User actions for real posting:** add Instagram/YouTube OAuth credentials in n8n, replace the STUB branches, authorize the first real post (then start with `-EnablePublishing`)

## AI-VID Production Suite redesign (Phases B–E) ✅ COMPLETE (2026-12-22)

- [x] Phase B: rebrand (AI-VID mark, title, favicon), sidebar deduplicated (MAIN: Dashboard/Projects; SYSTEM: System Health/Settings), Projects page restyle (search, real status filter, sort, grid/list, create panel)
- [x] Phase C: cinematic Project Workspace (header chips + review controls, overview metadata, footage library tiles, preview with display-only 16:9/9:16 frame, pipeline from real stages, measured QC card, job form/history/log, artifacts & approvals preserved)
- [x] Phase D: persistent Agent Box — real Director chat, provider configured state, current task + stages + log link, review-gate from real approvals; specialists shown as planned/unimplemented
- [x] Phase E: Settings (Enabled/Key stored/Active/Reachable states, application + secret storage facts) and System Health (live checks; hardware telemetry shown as Unavailable)
- [x] Z.ai provider notes corrected (Standard vs Coding endpoints)
- [x] Verified: 53/53 backend tests, `test_m3.py` 11/11, frontend build clean, 1920×1080 screenshots in `external_docs/screenshots-ai-vid/`
- [x] Phase F: polish & regression — loading/error states (projects + workspace), a11y (aria-current, aria-expanded, video label, aria-live chat, focus-visible rings, reduced motion), narrow-width checks at 1366×768 and 1180×800; `npm run build` clean, 53/53 pytest, 35/35 lifecycle suite
- [ ] Optional follow-ups: client-side global views (Production Jobs / Review / Publishing Schedule), hardware telemetry endpoint, AI Studio page, real YouTube OAuth posting

## AI-VID PDF visual alignment ✅ COMPLETE (2026-12-22)

- [x] Rendered and reviewed all 7 PDF pages; closed visual gaps vs the rendered design (earlier phases followed the text + PNG mockup only)
- [x] Sidebar groups per PDF (MAIN/AGENTS/MANAGE/SYSTEM) + System Status block; toolbar AI Provider / Model pills
- [x] Workspace hero bar, stacked Production details card, Timeline/edit-decision clip-strip card
- [x] Projects 3-col cards with real first-frame previews (VideoThumb canvas), derived states, clip counts, dots
- [x] Aggregate pages: Renders (Production jobs), Approvals (Review & approval), Footage Library, Agent Activity, Agent Logs, Publishing; planned-state pages for Timelines and Assets / Templates
- [x] Settings per PDF p6 (application settings subcards, provider summary rows, system monitor) + config forms retained
- [x] Agent Box specialist icon tiles (planned)
- [x] Fixed SQLite pool exhaustion (`QueuePool limit reached`) exposed by aggregate bursts: pool 20+40, health reuses request session; 42 concurrent reqs all 200
- [x] Verified: 54/54 backend tests, clean build, 1920×1080 CDP screenshots

## AI-VID Simplified UI (Filmora-style editor + Director chat) ✅ COMPLETE (2026-12-22)

- [x] Navigation simplified to 5 rail destinations (Home, Projects, Media, Review & Export, Settings); old pages consolidated under Settings → Advanced (nothing deleted)
- [x] Filmora-style editor: top bar (breadcrumb, Synced, 16:9/9:16 frame, Export), left tabs (Media / Audio / Titles / Transitions / Effects), large preview, render-options strip, labelled read-only timeline preview, collapsible advanced details
- [x] Persistent AI Director chat: real chat + provider selector + suggested command chips (prefill only) + collapsed production details (task, review gate, planned specialists)
- [x] Review & Export page: review list, preview, notes, Request Changes / Approve & Export, compact real QC checklist, export options from real metadata, PublishPanel moved here
- [x] Home restyle (real stats + recent projects), Media tabs + search, Projects `?new=1`, Settings tabs (General / AI Providers / System Health / Advanced)
- [x] Verified: 54/54 backend tests, clean build, 1920×1080 CDP screenshots in `external_docs/screenshots-simplified/`

## Delete support (projects + media) ✅ COMPLETE (2026-12-22)

- [x] `DELETE /api/projects/{id}?delete_files` (active-job guard, projects-root containment, rmtree retries, log cleanup, cascade) + `DELETE /api/projects/{id}/media/{asset_id}` (INPUT-only unlink, row delete, rescan)
- [x] Frontend: ConfirmDialog, card/list delete, editor top-bar delete, clip remove `×`, folder checkbox default on
- [x] Verified: 63/63 backend tests (9 new), clean build, live scratch-project checks, real projects untouched

## NLE Editor + Autonomous AI Director - COMPLETE (2026-12-22)

- [x] Backend: media cache endpoints (thumb/waveform/stream/proxy/music), edit-plan schema/ops/revisions API, deterministic timeline renderer + `timeline` job (explicit aspect support), footage analysis (keyframes/contact sheet/scenes/vision), autonomous `edit_timeline` Director action with warnings/undo, `music_file` filename-only security
- [x] Frontend: mockup-style editor (top bar, left tabs Media/Audio/Titles/Transitions/Effects, synchronized multi-track preview with framing + transport, interactive timeline with drag/trim/split/snap/collision/linked clips/track controls/zoom, Director panel with applied-change summary + Undo + suggestions)
- [x] Docs: `EDITOR_ARCHITECTURE.md` (design, API, schema, acceptance, benchmark, delivery status), README editor + Insta360 camera workflow, CHANGELOG, API_CONTRACTS, DATABASE_SCHEMA, DECISIONS
- [x] Verified: 77/77 backend tests, clean frontend build, two headless-Chrome E2E suites against the live app (editing + render), live Director call with Z.ai GLM, benchmark on RTX 3060 Ti / i7-10700F / 32 GB
- [ ] Real dashcam (Insta360 X2 360 reframed / Ace Pro) footage pass - pending user's clips

## AI Director v2 (tool agent) - COMPLETE (2026-12-22)
- [x] Tolerant JSON parsing + response_format=json_object + repair retry + post-tool prose acceptance
- [x] Agent loop + read tools (job logs, app logs, QC, artifacts, publish jobs, health, timeline, analysis) + inspect_render (frames, scene cuts, dHash duplicates, vision)
- [x] Auto actions (render/undo/redo/copy/job control/caption/analysis) + confirm-first actions (approve/reject, dry-run-only publish, publish retry/cancel, delete media/project)
- [x] Frontend Director panel: tool trail, multi-action cards, caption box, confirm block, job/plan refresh, project-delete navigation
- [x] Verified: 85 backend tests, clean frontend build, live Z.ai GLM checks (logs, trim 30s, render 30s, inspect, caption, approve, dry-run publish, delete flows), browser UI check

## Standing chores

- [x] `CHANGELOG.md` maintained per milestone (M0–M9 + AI-VID redesign)
- [ ] Session notes at the end of substantial sessions (`docs/session-notes/`) — optional, deferred
- [x] Milestone status updated here and in `IMPLEMENTATION_PLAN.md` at each close

## Engineering remediation pass (2026-12-24) - COMPLETE (see final report for verification details)

### Completed
- [x] AI Director durable execution journal + prevalidation + partial retry skipping completed actions + safe compensation/rollback reporting + frontend recovery UI
- [x] Job creation concurrency race -> `IntegrityError` rollback -> `409 job_active`; edit-plan head race also fixed
- [x] Background `analysis` jobs (cancellable, cached, progress, retry) replacing sync analysis in media/chat paths; UI status/cancel/retry; chat context reports state without blocking
- [x] Worker pool shutdown joins threads; recovery/stage/cancellation tests
- [x] Local Host/Origin/Sec-Fetch/Referer guard on `/api/*`, security headers, security tests
- [x] Filesystem containment hardening (`security.is_within`) + boundary/original protection tests
- [x] OAuth client secret JSON relocated outside repository + gitignore + setup note update (no secret committed/logged)
- [x] Legacy `stop-studio.ps1` rewritten to verify ownership/active jobs/force; foreign listener safety tested
- [x] Chat history cursor pagination (newest page, Load older, stable chronological order); tests >200 messages
- [x] `api.jobLog` and shared API error handling normalized; frontend tests for logs/network/errors
- [x] Publishing terminal status derivation + idempotent/out-of-order callbacks + UI statuses/separation; tests
- [x] Test-run session auto-cleanup + restricted cleanup CLI/wrapper; existing 28.88 GB historical sessions left for reviewed cleanup
- [x] Documentation reconciled: README, ARCHITECTURE, DATABASE_SCHEMA, API_CONTRACTS, TASKS, CHANGELOG, DECISIONS
- [x] Regression: backend 126 tests, frontend 19 tests, lifecycle 35 assertions (see CHANGELOG final verification)

### Known issues / deferred
- [ ] Raw Insta360 `.insv` 360 reframing + render-time audio stream selection intentionally deferred (excluded scope R081)
- [ ] Existing historical `backend/data/test-run` session directories (28.88 GB / 120 dirs at audit) require user-reviewed cleanup; run `scripts\clean-test-run.ps1` (dry-run manifest) then `-Delete` after approval
- [ ] Real YouTube posting still requires user-side n8n OAuth/owner setup and explicit first-post authorization
- [ ] Legacy columns `jobs.worker_pid`, `stage_runs.input_refs` retained (unused; no removal migration)
- [ ] Full browser-driver Playwright E2E suite not added; coverage uses backend API/E2E, Vitest jsdom interaction/a11y/API tests and platform lifecycle suite
