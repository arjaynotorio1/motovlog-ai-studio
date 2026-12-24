# Architecture — AI-VID Production Suite

**Status:** Current implementation (reconciled 2026-12-24). Local-first, single-machine application.

## System overview

```
Browser (127.0.0.1:8000, or Vite dev at :5173)
  └─ React 19 + TypeScript SPA (Vite build served by FastAPI)
        ├─ Projects / Home / Media Library / Review & Export / Settings
        └─ Project Editor: Media/Audio/Titles/Transitions/Effects + Preview + Timeline + AI Director
              │ HTTP JSON, SSE (/events/stream), local origin + Host validation
FastAPI backend (uvicorn, 127.0.0.1:8000)
  ├─ API routers (app/api/routes_*.py): projects, media, media_ext/library, edit_plan, jobs,
  │   artifacts, settings, system, chat, publish, health
  ├─ Security middleware (app/security.py): loopback Host check, trusted local Origin check,
  │   Sec-Fetch-Site cross-site rejection, Referer check for mutating requests, safe path containment
  ├─ SQLAlchemy 2.x + SQLite (app.db, WAL, PRAGMA foreign_keys=ON) + Alembic migrations
  ├─ Job queue/workers (app/jobs/runner.py): bounded worker pool, stages, cancel events,
  │   per-job logs, startup recovery, validation-before-success
  ├─ Publish scheduler (app/jobs/scheduler.py): 15s scan for due scheduled publish jobs + startup recovery
  ├─ AI Director agent (app/agent/tools.py, inspect.py, jsonutil.py; app/api/routes_chat.py):
  │   bounded tool loop, read tools, auto actions, confirm-first actions, durable execution journal
  ├─ Timeline engine (app/editor/plan.py, ops.py, service.py): PlanDoc schema, revisions/undo/redo,
  │   operations validation, group_clips/ungroup_clips, expected-revision concurrency
  ├─ Deterministic FFmpeg renderer (app/editor/renderer.py): filter graph from PlanDoc/settings,
  │   titles/effects/transitions/audio mix/ducking, output validation, revision-bound artifacts
  ├─ Media pipeline (app/media_probe.py, app/editor/footage.py, app/editor/media_cache.py):
  │   direct ffprobe linked originals, cached thumbnails/waveforms/proxies/analysis, cancellable
  │   proxy jobs, policy/encoder/height/concurrency settings, background analysis jobs
  └─ Providers (app/providers/): Z.ai/OpenAI-compatible and Anthropic clients; OS keyring secrets
        │ subprocess arg arrays (no shell), timeouts, process-tree kill
Motovlog Production Suite tools (external dependency, read-only)
  └─ project_init.py, project_state.py, probe_media.py, run_fast.py, qc_measure.py, validate_artifact.py
        │
Local disk: project root (default E:\Reels\<slug>), linked original paths anywhere, app data under backend/data
```

## Frontend

- `frontend/src/api.ts`: typed HTTP/SSE API client + `ApiError` normalization (HTTP error envelope, network/timeout/abort/parse kinds).
- `frontend/src/pages/`: Projects, Overview/Home, ProjectPage (editor shell), FootageLibraryPage (paginated server-filtered library), ApprovalsPage (review/QC/export), ProductionJobsPage (jobs + render history), SettingsPage, HealthPage, PublishingPage, Agent pages.
- `frontend/src/editor/`:
  - `Timeline.tsx`: real multitrack timeline, drag/move/trim/split/ripple/copy/paste/link/detach/speed/track controls, multi-select + arbitrary clip grouping with keyboard shortcuts, viewport clip/ticks virtualization, snapping, context menu.
  - `PreviewStage.tsx`: synced multi-track preview with proxy/stream fallback, transport, frame step, speed, mute/volume, snapshot, safe guides, 100% view, transition fade preview, effect approximations.
  - `LeftPanel.tsx`: Media/Audio/Titles/Transitions/Effects panels; inline source preview; background analysis status polling with cancel/retry; linked music UI.
  - `DirectorPanel.tsx`: persisted chat history with pagination (“Load older messages”), tool trails, action cards, job progress, execution/recovery status/retry, provider selector, suggestions.
- `frontend/src/lib/aggregate.ts`: multi-project bundle aggregation and derived production states.
- Accessibility/design: `index.css` tokens match finalized dark purple palette + theme/accent variants; focus-visible rings, reduced motion, focus-trapped `ConfirmDialog`, semantic alert/status roles; axe-core tests cover shell/pages/timeline.

## Backend data & persistence

- SQLite file at `backend/data/app.db` (or `STUDIO_DB_PATH`/`STUDIO_DB_URL`); Alembic head `e5f6a7b8c9d0`.
- Models live in `backend/app/models.py`; schema details in `DATABASE_SCHEMA.md`.
- Media binaries never stored in DB. Linked originals are referenced by absolute path; uploaded copies live in project `INPUT/`; music uploads in `AUDIO/music/`; linked music in `music_assets`.
- Edit timelines are JSON `PlanDoc` objects in immutable `edit_plan_revisions`; cursor/head tables track per-aspect undo/redo. Every completed gesture/AI action creates a revision. Render jobs snapshot `revision_id` on `Job` and resulting `Artifact`s.
- Chat confirm-first execution is journaled in `chat_executions` + `chat_execution_actions` (per attempt, per action state, result/error). Already-applied actions are skipped on retry; safe DB compensations roll back supportable actions; irreversible actions report `not_possible`/`failed` and remain applied. Frontend surfaces partial/rollback status truthfully.

## Job system

- Types: `fast_reel` (legacy project-local INPUT copies: probe -> fast_run -> validate), `qc_check` (qc_measure -> validate_qc), `timeline` (prepare -> render -> validate), `analysis` (prepare -> analysis -> validate).
- `app/jobs/runner.py` uses a bounded queue and worker pool sized by `performance.max_parallel_jobs` (default 1, restart to apply). One queued/running job per project is enforced by a SQLite partial unique index; creation catches `IntegrityError` and returns `409 job_active` with the standard error envelope. Concurrent first edit-plan creation is race-safe (IntegrityError fallback to existing head).
- Cancellation is cooperative (cancel flag + per-job `threading.Event`); FFmpeg/subprocess helpers kill process trees. Analysis scene detection is cancellable via `cancel_event`; proxy generation tracks subprocess PIDs and supports cancel/retry.
- Startup recovery marks interrupted `running` jobs failed (and fails open stages), re-enqueues `queued` jobs. Job outputs persist in `jobs.outputs_json`; stages keep history. Worker shutdown signals workers and joins threads with a timeout.
- Job logs live in `backend/data/logs/<job_id>.log`; API supports ranged tailing. Service launcher logs are pruned by launcher; per-job logs retained.

## AI Director orchestration

- `POST /api/projects/{id}/chat` runs up to 6 model calls. Strict JSON protocol (`reply/question/action`), tolerant parsing/repair, response_format fallback, and provider timeout/retry from ProviderConfig.
- Read tools (`run_read_tool`) can inspect project state, jobs/logs/app logs, QC/render reports, artifacts, health, timeline, footage analysis, render inspection (`inspect_render`: sampled frames, scene cuts, dHash duplicate pairs, optional vision), and `find_pauses`.
- Auto actions execute immediately with validation: `edit_timeline` (ops engine + expected revision), render/undo/redo/copy aspect, job cancel/retry, `refresh_analysis` (queues background analysis job), `create_fast_job`, `qc_check`, `create_montage`, `set_active_aspect`, captions.
- Confirm-first actions (`approve_artifact`/`reject_artifact`, dry-run-only `publish`, publish retry/cancel, `delete_media`, `delete_project`) are stored as proposals and run through `POST /api/chat/messages/{id}/execute` using the same service functions as the UI. Batch prevalidation happens before any action; failures roll back supportable actions where safe and return truthful partial/failed states.
- Chat history `GET /api/projects/{id}/chat` returns newest pages by default (cursor pagination, chronological display order, `has_more`/`older_cursor`).

## Timeline model & renderer

- `PlanDoc`: aspect (preset or custom W:H; resolution derived), fps, background, framing, tracks (video/overlay/title/audio_camera/audio_music), clips (`media`, `audio`, `title`, `music`) with speed, group_id, link_group, transitions (fade in/out/between with alignment), effects (brightness/contrast/saturation/grayscale/blur/vignette/temperature/sharpen/crop/stabilize), title styling/presets, music/audio fades/volume.
- `ops.py` validates and applies operations atomically to a cloned doc (add/move/trim/split/delete/duplicate, titles, transitions/effects, tracks, music, speed, framing, group_clips/ungroup_clips); invalid ops warn and are skipped.
- Renderer builds a single deterministic FFmpeg filter graph; render options support custom even width/height, 24/25/30/50/60 fps, H.264/HEVC, CRF 14-32, audio bitrate, and safe bare output filename. Outputs `EDIT/timeline/vNNN/cut.mp4` and `FINAL/<filename>`; validator runs ffprobe and checks dimensions/duration; artifacts record revision ID. Successful render is tied to the revision/settings that produced it; later edits do not alter prior artifacts.

## Media & cache

- Linked originals resolved from DB path; uploads copied to project INPUT; deletion of linked media only removes DB row/timeline clips (`original_kept`), uploaded copies delete only project-owned INPUT file. Project deletion refuses to remove files unless inside configured projects root and blocks active jobs; no unrelated originals touched.
- `media_cache.py`: source-keyed cache for thumbs, waveforms, proxies, analysis; proxy policy (`auto`/`always`/`never`), encoder preference (`auto`/`nvenc`/`cpu`), height, max proxy jobs applied; cancellable subprocesses; dynamic cache root setting.
- `footage.py`: thumbnails/contact sheet, scene cuts, optional vision; `cached_analysis` validates source size/mtime; `ensure_analysis` runs in `analysis` jobs asynchronously. First-hit media analysis request enqueues a job and returns pending/job id; UI polls with progress/cancel/retry. Chat context only reads cached analysis/active job state and never blocks on analysis.

## Review, QC, export, publishing

- `routes_artifacts.py`: approve/reject snapshots artifact path+size+revision+actor; QC normalized reports (blockers/warnings/evidence/captions_qc + deterministic frame inspection); approval API rejects failed/blocked QC (`409 qc_blocked`). Export copies approved unchanged artifact to explicit absolute destination and registers `exported_video` with source artifact/revision. Artifact probe returns ffprobe metadata. Render history endpoint unifies jobs/QC/approval/export states per project.
- `routes_publish.py`: idempotency key uniqueness, approval/file-size gate, dry_run never calls n8n, scheduled job scanner, callback secret validation. Platform result states are `pending/submitted/published/failed/dry_run/cancelled`; overall `PublishJob.status` is derived: all published -> `published`; published + failed -> `partially_published`; all failed -> `failed`; accepted with pending outcomes -> `submitted`; explicit `scheduled`/`cancelled`/`dry_run` preserved. Published platform state is terminal and cannot be downgraded by late/duplicate failed callbacks. UI distinguishes local export from external publication.

## Security boundaries

- Host must be loopback (`localhost`, `127.0.0.1`, `[::1]`, plus `testserver` only when `STUDIO_ALLOW_TEST_HOST=1` in tests). Origin must be same-origin with a valid local Host or an explicitly configured `STUDIO_CORS_ORIGINS` origin (defaults include local Vite dev ports). Cross-site `Sec-Fetch-Site`, `Origin: null`, and bad referer on mutations are rejected with standardized JSON errors. Non-browser local tool/n8n callbacks without Origin remain allowed. Security headers (`X-Content-Type-Options`, `Referrer-Policy`) added.
- Filesystem operations normalize/resolve paths and use `security.is_within` (follows symlinks/junctions; case-normalized on Windows) for project/media/cache containment. Export destinations require explicit absolute paths; linked originals are protected from all delete/move/rename operations.
- Provider/n8n secrets stored only in Windows Credential Manager via keyring; redaction in provider errors/logs; no secret columns or config files. OAuth client JSON relocated outside repo; `client_secret_*.json` gitignored.
- Process scripts (`scripts/common.ps1`, `start/stop-platform.ps1`, `stop-studio.ps1`, `test-platform.ps1`): ownership verified before stopping; active jobs require confirmation; foreign listeners on ports are never killed; safe timeout/force/exit codes.

## Test infrastructure

- Backend tests in `backend/tests` use isolated `backend/data/test-run/<session>` created once per pytest session via shared env marker; `pytest_sessionfinish` disposes DB engine and deletes the session unless `STUDIO_KEEP_TEST_RUN=1`. `app/test_cleanup.py` / `backend/scripts/clean_test_run.py` only remove 8-hex session dirs under a `test-run` root (dry-run manifest by default; `--delete`/`--keep-latest`).
- Frontend Vitest jsdom tests in `frontend/tests`: UI interactions, API/jobLog errors, design token/contrast QA, axe-core accessibility, grouping.
- Lifecycle suite `scripts/test-platform.ps1` exercises real Windows start/stop/recovery behavior.
