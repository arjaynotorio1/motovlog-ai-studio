# Changelog

## 2026-10-22 — Milestone 1: local processing proof

**Added**
- `backend/` — FastAPI app (health, projects, media, jobs, artifacts), SQLite via SQLAlchemy + Alembic migration `90501c2ee5d1`, suite tool adapter (argument-array subprocess, timeouts, process-tree cancel), background job runner (stages `probe → fast_run → validate`, per-job logs, cooperative cancel, startup recovery), range-streaming artifact preview.
- `frontend/` — React + TypeScript console (Vite): project list/create, footage import by path, job launch (duration/pace/music mode), stage timeline, live log viewer, artifact table with inline video preview.
- `README.md` — start commands, usage, configuration, tests.
- 18 backend tests (unit, API flow, end-to-end on synthetic clip) — all passing.

**Verified (real run)**
- User clip `x2-009-naka-black` → project `x2-009-e2e-test` → 20 s `fast_reel` job **succeeded in 25.4 s**; output in `FINAL/instagram_reels/` (ffprobe: exactly 20.000 s); original source untouched; `project_state.py check` consistent; preview streamed with HTTP 206 range requests.
- Job ran with no browser open; backend restart preserved all state.
- Failure path: silent clip fails at probe with a clear, routed message.

**Notes**
- Multipart media upload deferred (path-based import shipped).
- Suite stage names in the app DB are `probe | fast_run | validate` (coarse); tool-level detail lives in the job log.

## 2026-10-22 — Milestone 0: repository reconnaissance

**Added**
- `RECON_REPORT.md` — verified map of the Motovlog Production Suite: tool CLI contracts, state/artifact model, `run_fast.py` workflow analysis, environment audit, limitations, blockers.
- `ARCHITECTURE.md`, `API_CONTRACTS.md`, `DATABASE_SCHEMA.md`, `TESTING_STRATEGY.md`, `DECISIONS.md` (D1–D10), `TASKS.md` — planning docs per implementation plan rule.
- `.gitignore` (excludes media, secrets, build artifacts, runtime data).

**Changed**
- `IMPLEMENTATION_PLAN_UPDATED.md` renamed to `IMPLEMENTATION_PLAN.md` (plan requires that exact filename in repo root).

**Verified**
- Environment: Python 3.10.4, numpy 2.2.2, ffmpeg/ffprobe 9.0, git 2.44.0; `jsonschema` absent (D5).
- All 7 example artifacts validate via the suite's built-in subset validator.
- No application code written; suite untouched.

**Key finding:** the Director workflow is an LLM skill, not a script; `run_fast.py` is the sole deterministic end-to-end path and becomes the M1 target (D2).
