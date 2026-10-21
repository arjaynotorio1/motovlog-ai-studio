# Motovlog AI Studio

Local-first web console around the [Motovlog Production Suite](C:/Users/pcuser/Documents/Skills/motovlog-production-suite). Create projects, import footage, run the suite's `run_fast.py` pipeline (probe → grade/LUT → cut → mix → `FINAL/`), review and approve outputs, run measured QC, chat with an AI assistant that proposes validated actions, and publish approved reels through n8n — including scheduling.

- Plan: `IMPLEMENTATION_PLAN.md` · Recon: `RECON_REPORT.md` · Architecture: `ARCHITECTURE.md`
- API: `API_CONTRACTS.md` · DB: `DATABASE_SCHEMA.md` · Decisions: `DECISIONS.md` · Tasks: `TASKS.md`

## Quick start (recommended)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-studio.ps1
```

Checks/creates the venv, installs requirements, applies migrations, builds the frontend if needed, starts one server on http://127.0.0.1:8000 (UI + API together) and opens your browser. `scripts\stop-studio.ps1` stops it.

## Development mode (hot reload)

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

Open http://localhost:5173 (proxies /api to :8000). API docs: http://127.0.0.1:8000/docs

## Use

1. **Projects** → create (name, platform, target duration) — runs the suite's `project_init.py` under `E:\Reels` by default.
2. Open the project → **Footage** → paste a local clip path → Import (copied into `INPUT/`; original untouched; raw `.insv` rejected).
3. **Production job** → duration/pace/music → *Run fast reel*, or just ask the **Assistant** in plain words and click "Run this" on its proposal.
4. **Artifacts & review** → watch stages, read live logs, preview the render, run a measured **QC check**, then **Approve/Reject** with notes.
5. **Publish (via n8n)** → dry run to test the contract, then publish now or schedule (Asia/Manila). Requires an approved artifact and a configured webhook.

## AI providers

Settings → pick Z.ai GLM / OpenAI / Anthropic → paste a **Standard API key** (pay-as-you-go) → Save → "Test stored key". Keys live only in the Windows Credential Manager; the app never displays, logs, or transmits them to the browser. **GLM Coding Plan keys (the OpenCode/Claude Code kind) are not valid** — Z.ai restricts them to coding tools.

## n8n publishing

Set environment variables before starting:

| Variable | Purpose |
|---|---|
| `STUDIO_N8N_WEBHOOK_URL` | production webhook URL that receives publish payloads |
| `STUDIO_N8N_WEBHOOK_SECRET` | shared secret, sent as `X-Studio-Secret` both ways |
| `STUDIO_PROJECTS_ROOT` | default `E:/Reels` |
| `STUDIO_SUITE_ROOT` | default to the suite in `Documents/Skills` |

The payload carries the local file path (`media_delivery: local_path`), so n8n must run on this machine or see the same drive. The workflow should POST results back to `/api/publish/callback` with the `idempotency_key`, platform, `published`/`failed`, and the platform's external id. Use the UI's **dry run** mode to develop the workflow without calling n8n.

## Operations

- **Update:** `git pull` (if remoted), then re-run `scripts\start-studio.ps1` — migrations and frontend build are applied automatically. Rebuild manually with `-Rebuild`.
- **Backup:** copy `backend\data\` (SQLite DB + job logs). Projects/media live under the projects root and are the suite's own files.
- **Recovery:** all state is durable — restart the app and queued jobs re-enqueue, scheduled publishes fire when due, interrupted submissions are marked failed with an explicit error.
- **Logs:** backend console; per-job logs under `backend\data\logs\`.

## Tests

```powershell
cd backend
.venv\Scripts\python -m pytest tests -q
```

47 tests: units, API flows, a fake provider server and a fake n8n webhook server, plus end-to-end render and publish flows — no real network needed.

## Safety

- Bound to `127.0.0.1`. Suite tools run via argument arrays (no shell), with timeouts and process-tree cancellation.
- `INPUT/` and `REFERENCES/` are read-only; the suite's `guard_write()` enforces it in code.
- Publishing requires an explicit approval of the exact artifact version; duplicates are prevented by database-level idempotency keys.
- The AI assistant can only propose actions — it cannot execute, publish, or delete anything without a click.
