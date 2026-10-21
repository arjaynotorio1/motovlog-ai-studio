# Architecture — Motovlog AI Studio

**Status:** Initial (Milestone 0). Revise after Milestone 1 proves the pipeline.

## Principle

The studio is a **control surface and state layer around the existing Motovlog Production Suite**. The suite stays the source of truth for media operations; the app adds project management, job orchestration, persistence, and UI. The suite's own rule applies unchanged:

> AI decides *what* should happen. Deterministic tools perform *how* it happens.

For Milestone 1 there is **no LLM in the loop at all** — the app drives deterministic tools only.

## System boundaries

```
┌──────────────────────────────  this repo  ──────────────────────────────┐
│  React + TypeScript frontend (Vite)                                     │
│    project list/detail · media import · job status · logs · preview     │
│        │  HTTP (localhost only)                                         │
│  FastAPI backend                                                        │
│    · REST API            · validation         · settings                │
│    · SQLite via SQLAlchemy/Alembic   (projects, jobs, stages, artifacts)│
│    · Job runner: background worker, one job at a time, cancellable      │
│    · Tool adapter layer: subprocess, argument arrays, no shell          │
└──────────┬──────────────────────────────────────────────────────────────┘
           │ subprocess (python tool.py --flags)          READ-ONLY reference
┌──────────▼──────────────────────────────────────────────────────────────┐
│  Motovlog Production Suite  (C:\Users\pcuser\Documents\Skills\          │
│                               motovlog-production-suite)                │
│    project_init.py · run_fast.py · probe_media.py · project_state.py    │
│    validate_artifact.py · render_preview.py · export_platform.py …      │
│    plus ffmpeg/ffprobe 9.0 and the copied specialist scripts            │
└─────────────────────────────────────────────────────────────────────────┘
           │ writes
┌──────────▼──────────────────────────────────────────────────────────────┐
│  Production projects on disk (default root: E:\Reels\<project>)         │
│    PROJECT.json · INPUT/ · REFERENCES/ · EDIT/ · AUDIO/ · FINAL/ …      │
│    events.jsonl · REPORTS/fast-run.json                                 │
└─────────────────────────────────────────────────────────────────────────┘
```

**The suite is never modified by the app.** The app creates suite-format projects and invokes suite tools; suite tools own every byte inside a project directory. The app's database holds metadata only, never media.

## Backend layout (planned)

```
backend/
├── requirements.txt
├── alembic/                  migrations
└── app/
    ├── main.py               FastAPI app factory, startup/shutdown
    ├── config.py             paths: suite root, tools dir, projects root, db URL
    ├── db.py                 engine, session, init
    ├── models/               SQLAlchemy ORM models
    ├── schemas/              Pydantic request/response models
    ├── api/                  routers: health, projects, media, jobs, artifacts
    ├── jobs/                 runner thread/process, job queue, cancellation,
    │                         stage tracking, log capture
    └── adapters/
        └── suite_tools.py    typed wrappers around suite CLIs (arg arrays,
                               exit-code checks, timeouts, parsed artifacts)
```

### Tool adapter rules

1. Every invocation is `subprocess.run([sys.executable, script, *args], cwd=project_root)` — never a shell string.
2. Script paths resolve from `config.SUITE_TOOLS`; the config value is validated to exist at startup.
3. Timeouts per tool; on timeout the process tree is killed and the job fails with the captured log.
4. Exit code 0 = success; non-zero = failure with stderr/stdout captured into the job log. Tools print human reasons and exit 1 — no traceback parsing needed.
5. After a tool writes an artifact, the app records its path and (where required) runs `validate_artifact.py` before claiming success.
6. The app never writes inside `INPUT/` or `REFERENCES/`; the suite's `guard_write()` enforces this too, but the app must not even try.

### Job runner rules

- One worker thread processing a queue; one running job at a time per project (suite project dirs are not safe for concurrent writers).
- A `Job` row transitions `queued → running → succeeded | failed | cancelled`, with `StageRun` rows per step (probe, grade, edit, mix, finalize for the fast workflow).
- Logs stream to a per-job log file on disk; the API tails/returns excerpts. The browser closing never affects a running job.
- Cancellation is cooperative: checked between stages, plus hard process-kill on timeout/abort.
- Success is claimed **only** when the expected artifacts exist and validation passes (e.g. `FINAL/<platform>/*.mp4` exists, `REPORTS/fast-run.json` parsed).

## Frontend layout (planned)

```
frontend/  (Vite + React + TypeScript)
└── src/
    ├── api/            typed client generated from API_CONTRACTS.md
    ├── pages/          Projects · ProjectDetail (import, job, stages, logs,
    │                   artifacts, preview) · Settings
    └── components/     JobStatusBadge · LogViewer · StageTimeline · MediaPicker
```

Desktop-first, responsive. Every important action has a button/form; no chat in M1.

## Progress delivery

**Polling first** (`GET /api/jobs/{id}`, every 1–2 s while a job is active). SSE/WebSockets are deferred until polling proves insufficient — per the implementation plan, choose the simpler reliable option.

## Persistence

SQLite (file next to the backend, gitignored). Full model in `DATABASE_SCHEMA.md`. Migrations via Alembic from the first schema. The repository/service interface keeps a later PostgreSQL move possible.

## Security posture

- Bind `127.0.0.1` only.
- All paths validated against configured roots (projects root, suite root); no arbitrary filesystem endpoints.
- No secrets in M1 (no provider integration yet); when providers arrive (M3), keys live in the OS credential store and never reach the frontend or logs.
- Structured logs with token/key redaction hooks ready.

## What is deliberately out of scope for M1

Chat/LLM orchestration (Director-style workflows need an LLM — M4), multi-agent anything, publishing/n8n (M5), scheduler (M6), Windows packaging (M7), voice (M8).
