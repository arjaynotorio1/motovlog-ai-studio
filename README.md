# Motovlog AI Studio

Local-first web console around the [Motovlog Production Suite](C:/Users/pcuser/Documents/Skills/motovlog-production-suite). Milestone 1: create a project, import footage, and run the suite's `run_fast.py` pipeline (probe → grade/LUT → cut → mix → `FINAL/`) with visible stages, live logs, and artifact previews.

- Plan: `IMPLEMENTATION_PLAN.md` · Recon: `RECON_REPORT.md` · Architecture: `ARCHITECTURE.md`
- API: `API_CONTRACTS.md` · DB: `DATABASE_SCHEMA.md` · Decisions: `DECISIONS.md` · Tasks: `TASKS.md`

## Requirements

- Python 3.10+ (suite tools run under the backend venv; numpy + Pillow included)
- ffmpeg/ffprobe on PATH
- Node 18+ for the frontend dev server

## Start (development)

Backend (terminal 1):

```powershell
cd backend
python -m venv .venv                      # first time only
.venv\Scripts\python -m pip install -r requirements.txt   # first time only
.venv\Scripts\python -m alembic -c alembic.ini upgrade head   # first time only
.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Frontend (terminal 2):

```powershell
cd frontend
npm install          # first time only
npm run dev
```

Open http://localhost:5173. API and docs: http://127.0.0.1:8000/docs

## Use

1. **Projects** → create (name, platform, target duration). This runs the suite's `project_init.py` under the projects root (default `E:\Reels`).
2. Open the project → **Footage** → paste a local clip path → Import. The clip is *copied* into `INPUT/` and probed; the original is never touched. Raw `.insv` is rejected.
3. **Production job** → set duration/pace/music → *Run fast reel*. Stages: probe → fast_run → validate. Logs stream live; the browser can be closed while it runs.
4. On success the deliverable appears under **Artifacts** with an inline preview. This fast path skips QC by design — review before posting.

Failure example: a clip with no audio track fails at the probe stage with "no clip in INPUT/ has an audio track".

## Configuration (environment variables, all optional)

| Variable | Default |
|---|---|
| `STUDIO_SUITE_ROOT` | `C:/Users/pcuser/Documents/Skills/motovlog-production-suite` |
| `STUDIO_PROJECTS_ROOT` | `E:/Reels` |
| `STUDIO_DB_PATH` | `backend/data/app.db` |
| `STUDIO_TIMEOUT_RUN` | `3600` s |

## Tests

```powershell
cd backend
.venv\Scripts\python -m pytest tests -q
```

18 tests: unit (validation, state transitions, partial unique index), API flow, and one end-to-end job on a synthetic ffmpeg-generated clip.

## Safety

- Bound to `127.0.0.1`. Suite tools are invoked with argument arrays (no shell), with timeouts and process-tree cancellation.
- `INPUT/` and `REFERENCES/` are read-only; the suite's `guard_write()` enforces it in code.
- No secrets, no cloud calls, no LLM in M1.
