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

## Milestone 3 — AI provider foundation ✅ COMPLETE (2026-10-22)

- [x] Provider usage verified against official docs before coding: Z.ai standard endpoint `https://api.z.ai/api/paas/v4` (OpenAI-compatible); **GLM Coding Plan keys documented by Z.ai as limited to supported coding tools — not valid for this app** (Standard API key required)
- [x] `app/providers/`: registry (zai_glm, openai, anthropic), keyring-backed secrets (Windows Credential Manager, no plaintext fallback), test clients for openai_chat + anthropic protocols with error classification and key redaction
- [x] `provider_configs` table (migration `8f67fafddbc6`) — metadata only, never secrets
- [x] Settings API: list (masked), save config + key, delete key, connection test (`409 no_api_key`, one-shot key support)
- [x] Global error shape `{"error": {code, message}}` (D16)
- [x] Frontend Settings page: per-provider form, masked key handling, Test typed/stored key, Remove key, coding-plan warning banner
- [x] 11 M3 tests incl. local fake provider server (no real network in tests); **34 total passing**
- [x] Live verification: real request to api.z.ai with a dummy key → HTTP 401 in 188 ms, Z.ai's message + actionable hint, key not present in the response

**User action to finish the acceptance line "test succeeds":** obtain a Standard API key (pay-as-you-go) from https://z.ai/manage-apikey/apikey-list (or OpenAI/Anthropic console), paste it in Settings → Save → "Test stored key". Until then the accurate failure path is demonstrated.

**Acceptance:** configured provider test succeeds **or** provides an accurate actionable failure — demonstrated both in tests (fake server: success + 401) and live (Z.ai 401 with hint); secrets never appear in frontend responses or logs — asserted in tests.
## Milestone 4 — AI-assisted production and text chat
## Milestone 5 — Publishing through n8n
## Milestone 6 — Scheduler and restart recovery
## Milestone 7 — Windows launcher and packaging
## Milestone 8 — Voice and specialist agents

(Not yet broken down — per plan, keep later milestones coarse until their predecessors land.)

## Standing chores

- [ ] Keep `CHANGELOG.md` from M1 onward
- [ ] Session notes at the end of substantial sessions (`docs/session-notes/`)
- [ ] Update milestone status here and in `IMPLEMENTATION_PLAN.md` at each milestone close
