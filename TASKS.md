# Tasks — Motovlog AI Studio

Working task list. Milestone definitions and acceptance criteria live in `IMPLEMENTATION_PLAN.md`; this file tracks execution state. Update at the end of every work session.

## Milestone 0 — Repository reconnaissance ✅ COMPLETE (2026-10-22)

- [x] Environment verified: Python 3.10.4, numpy 2.2.2, pip 22.0.4, ffmpeg/ffprobe 9.0, git 2.44.0, Pillow 11.0.0; **jsonschema not installed**
- [x] Suite inspected at `C:\Users\pcuser\Documents\Skills\motovlog-production-suite` (docs 01/03/04/05/06/08, tool CLIs, schemas, example)
- [x] Baseline check: 7 example artifacts validate via built-in subset validator
- [x] Repo initialized in `production suite/`; plan renamed to `IMPLEMENTATION_PLAN.md`; initial commit `98998ba`
- [x] Produced: `RECON_REPORT.md`, `ARCHITECTURE.md`, `API_CONTRACTS.md`, `DATABASE_SCHEMA.md`, `TASKS.md`, `TESTING_STRATEGY.md`, `DECISIONS.md`

**Key finding:** `run_fast.py` is the only deterministic end-to-end workflow; Director-style production requires an LLM and is deferred to M4.

## Milestone 1 — Local processing proof (next)

**User actions needed:**
- [ ] Provide a short real ride clip (flat MP4, has audio; not raw `.insv`) for the E2E test
- [ ] (Optional) a reference still, and a music track + licensed/commercial answer

**Backend:**
- [ ] `backend/` skeleton: FastAPI app, config (suite path, projects root, DB URL), health endpoint
- [ ] Install deps: fastapi, uvicorn, sqlalchemy, alembic, pydantic, python-multipart, pytest, httpx; plus `jsonschema` for the suite validator
- [ ] Alembic initial migration for M1 tables (projects, media_assets, jobs, stage_runs, artifacts)
- [ ] `suite_tools.py` adapter: `project_init`, `probe_media`, `run_fast`, `validate_artifact` wrappers (arg arrays, timeouts, log capture)
- [ ] Projects router: create (runs `project_init.py`), list, get
- [ ] Media router: upload/copy into `INPUT/`, probe, list; extension whitelist, `.insv` rejection
- [ ] Job runner: single-worker queue, stage tracking (probe → grade → edit → mix → finalize), cooperative cancel, per-job log file
- [ ] Jobs router: create fast_reel job, status, log tail, cancel
- [ ] Artifacts: record from `REPORTS/fast-run.json` + `FINAL/`, validation pass, preview streaming endpoint
- [ ] Unit tests: path validation, options validation, state transitions; API tests; adapter tests with a tiny ffmpeg-generated fixture clip

**Frontend:**
- [ ] Vite + React + TS scaffold; typed API client
- [ ] Projects page (list + create) · Project detail (media import, job launch, stage timeline, live log, artifact list, preview player)
- [ ] Polling refresh (1–2 s) for active jobs

**Acceptance (from IMPLEMENTATION_PLAN.md §M1):**
- [ ] App starts with documented commands
- [ ] Create project → import the real test video → run job → output in `FINAL/`, success only after artifacts exist and validate
- [ ] Job runs while browser is closed; status survives refresh
- [ ] Failure path visible with useful logs
- [ ] One recorded E2E run with actual output
- [ ] Source media untouched (`project_state.py check` passes after runs)

**Explicitly not in M1:** chat, providers, publishing, scheduling, packaging.

## Milestone 2 — Dashboard and review (pending M1)

- [ ] Job history, QC display, approval/rejection with notes (approvals table)
- [ ] Safe retry/rerun; artifact versioning view
- [ ] `render_preview.py compare` surfaced in UI (stretch)

## Milestone 3 — AI provider foundation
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
