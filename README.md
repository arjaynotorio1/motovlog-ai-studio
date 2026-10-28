# Motovlog AI Studio

Local-first web console around the [Motovlog Production Suite](C:/Users/pcuser/Documents/Skills/motovlog-production-suite). Create projects, import footage, run the suite's `run_fast.py` pipeline (probe → grade/LUT → cut → mix → `FINAL/`), review and approve outputs, run measured QC, chat with an AI assistant that proposes validated actions, and publish approved reels through n8n — including scheduling.

- Plan: `IMPLEMENTATION_PLAN.md` · Recon: `RECON_REPORT.md` · Architecture: `ARCHITECTURE.md`
- API: `API_CONTRACTS.md` · DB: `DATABASE_SCHEMA.md` · Decisions: `DECISIONS.md` · Tasks: `TASKS.md`

## Quick start (recommended) — the whole platform

```powershell
double-click  start-platform.cmd      (or: powershell -File scripts\start-platform.ps1)
```

One command, in order: venv/deps/migrations check → **studio** started detached (http://127.0.0.1:8000, UI + API) → **n8n** started detached (http://127.0.0.1:5678) → both health-gated → browser opens the studio. Re-running it is safe: running services are detected and reused, nothing is duplicated.

```powershell
double-click  stop-platform.cmd       (or: powershell -File scripts\stop-platform.ps1)
```

Stops only processes the platform demonstrably owns (pidfile + signature + ancestry — never by port alone), studio before n8n. If a render is running it **asks first** (30 s timeout defaults to No; `-Force` skips the question). Scheduled publishes stay stored and resume on next start.

**Publishing is disabled by default.** To enable it for a session (after your n8n workflow exists and a dry-run succeeded): `start-platform.ps1 -EnablePublishing` — the webhook URL is passed via a non-secret marker file and the secret is read by the backend from the Windows Credential Store; it is never printed or written to disk.

Studio-only start (no n8n): `start-studio.cmd` as before. Lifecycle self-test: `scripts\test-platform.ps1` (stops and restarts everything; ~6 min).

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

- **Update:** `git pull`, then re-run `start-platform.cmd` — migrations and the frontend build are applied automatically (`-Rebuild` to force).
- **Backup:** copy `backend\data\` (SQLite + job logs + studio.pid). Projects/media live under the projects root (`E:\Reels`); n8n workflows/credentials live in `~\.n8n`; provider/publishing secrets live in Windows Credential Manager.
- **Recovery:** all state is durable. Restart the platform and queued render jobs re-enqueue, interrupted ones are marked failed explicitly, scheduled publishes fire when due. SQLite runs in WAL mode; `PRAGMA integrity_check` is exercised by the lifecycle tests.
- **Logs:** per-service logs under `backend\data\logs\` (`uvicorn-*.log`, `n8n-*.log`, per-job logs) — never deleted by start/stop.
- **Browser independence:** renders run in the backend worker, not the browser — close the tab any time.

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
