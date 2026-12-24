# AI-VID Production Suite

Local-first, single-machine video production console for motorcycle footage. It combines a multi-track timeline editor, a deterministic FFmpeg renderer, review/QC, an AI Director chat, and optional n8n publishing.

- Architecture: `ARCHITECTURE.md`
- API: `API_CONTRACTS.md`
- Database: `DATABASE_SCHEMA.md`
- Decisions: `DECISIONS.md`
- Tasks/status: `TASKS.md`
- Changelog: `CHANGELOG.md`
- Editor details: `EDITOR_ARCHITECTURE.md`

## What it does

- Create projects under a configurable local root (default `E:\Reels`).
- **Link original media in place** (no copy) or optionally upload a project copy into `INPUT/`.
- Edit a persisted multitrack timeline (`PlanDoc` revisions per aspect version): video/overlay tracks, titles, camera audio, music, effects, transitions, speed, framing, grouping, snap, ripple delete, copy/paste, undo/redo.
- Preview with cached thumbnails/waveforms/proxies, proxy cancellation, framing/100% view, snapshot, and sync playback.
- Use the **AI Director** tool-using agent to inspect logs/health/QC/timeline/renders, edit timelines, queue renders, run QC, generate captions, and propose confirm-first actions (approve/reject, dry-run publishing, media/project deletes).
- Render deterministically with FFmpeg using saved timeline revisions and optional render settings (1080p/4K/custom, FPS, codec, CRF, audio bitrate, filename).
- Run measured QC, enforce QC readiness before approval, review/approve/reject a specific artifact, export an approved unchanged render to a chosen folder, and optionally submit a publish request through n8n.
- Track publishing per platform and derive honest job states (`submitted`, `published`, `partially_published`, `failed`, `scheduled`, `cancelled`, `dry_run`).

## Quick start

```powershell
# whole platform: studio + n8n, health-gated, browser opens when ready
start-platform.cmd
# or
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-platform.ps1
```

Safe stop (only platform-owned processes; refuses active renders unless confirmed):

```powershell
stop-platform.cmd
# or
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\stop-platform.ps1
```

- Studio: `http://127.0.0.1:8000` (serves built frontend + API)
- n8n: `http://127.0.0.1:5678`
- Publishing is **disabled by default**. To enable for a session: `start-platform.ps1 -EnablePublishing` (after configuring n8n and testing dry-run).
- Studio/dependency checks, Alembic migration, frontend build if missing, hidden detached startup, health checks, service-log pruning (keeps newest 20 uvicorn/n8n logs; per-job audit logs preserved) are handled by the launchers.
- Studio-only start/stop: `scripts\start-studio.ps1` / `scripts\stop-studio.ps1` (the stop script verifies ownership and active-job state; it never kills an unrelated Python process by port).

### Development mode (hot reload)

```powershell
# terminal 1
cd backend
.venv\Scripts\python -m alembic -c alembic.ini upgrade head
.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# terminal 2
cd frontend
npm run dev   # http://localhost:5173; Vite proxies /api to :8000
```

API docs: `http://127.0.0.1:8000/docs`.

## Workflow

1. **Home / Projects** -> New Project (name, platform, target duration, aspect `9:16`/`16:9`/`1:1`/custom `W:H`, FPS, optional project-data destination, optional starter media linked in place).
2. Open the project editor. Add more linked originals with **Link Local File** / **Add by Path**, or upload an optional copy. Linked originals are never modified, moved, renamed, or deleted.
3. Build the timeline manually (drag assets/music to lanes, trim/move/split/duplicate/delete/ripple, effects/transitions/titles/speed/grouping) or ask the AI Director. Every edit is a saved revision; Undo/Redo works on revisions.
4. **Render** the active/core aspect version from the editor toolbar. Rendered output lands in `EDIT/timeline/vNNN/cut.mp4` and `FINAL/<output filename>`; artifact registration uses the exact timeline revision and settings.
5. Review & Export: run QC if needed (failing/blocker QC blocks approval), approve or request changes, export the approved unchanged file to a destination folder. Local export is separate from external publishing.
6. Optional publishing: dry-run first, then publish/schedule via the opt-in n8n workflow if configured. Overall publish status only becomes `published` after every platform callback reports success; partial failures remain visible.

## Media behavior

- **Linked media (preferred):** absolute path registered in the DB; media is probed/streamed/thumbnailed/rendered directly from the original location.
- **Uploaded copy (optional):** stored under the project's `INPUT/`; deleting the reference deletes only that project-owned copy.
- Missing/offline linked files stay visible with their registered path and can be relinked; inserting a replacement revalidates duration/resolution, preserves asset IDs and timeline references, and warms derivatives.
- Source fingerprints (size + mtime) are checked before edits/renders; changed/missing sources are rejected with instructions to relink/revalidate.
- Music can be uploaded to project `AUDIO/music/` or linked in place by absolute path (`MusicAsset`). No mandatory Music/SFX directory structure is required.
- Cache (thumbnail/waveform/proxy/analysis) lives under the app data/cache root and is keyed by source path + size/mtime + processing settings. Scoped cache clear only removes regenerable app cache files; source media is never touched.
- Fast Reel remains the legacy path for project-local uploaded `INPUT/` copies; linked-only projects use timeline Render.

## AI Director and providers

- Configure providers in **Settings -> AI Providers**. API keys are stored only in the Windows Credential Manager via keyring (service `MotovlogAIStudio`) and are never returned to the frontend or written to config/logs. Responses expose only `api_key_set` and provider/model metadata.
- Each provider supports configurable base URL, model, enabled state, timeout, max retries, and a per-provider vision-capable override. Z.ai / OpenAI / Anthropic protocol adapters are built in; use an endpoint/key pair your provider actually supports.
- The Director runs a bounded tool loop against project data (jobs/logs, artifacts, QC, renders, analysis, timeline, health, captions). Read tools inspect; auto actions perform validated edits/jobs; confirm-first actions are stored as proposals and execute through `POST /api/chat/messages/{id}/execute`.
- Confirm-first execution has a durable attempt journal (`chat_executions`, `chat_execution_actions`): per-action states, retry that skips already-applied actions, safe compensating rollback where possible, and explicit rollback failure reporting. Never assumes rollback succeeded.
- Footage analysis (thumbnails/contact sheet, scene detection, optional vision) runs as a cancellable background `analysis` job, not inside chat/HTTP request threads. Cached results are reused.

## Publishing (n8n, optional)

- Publishing requires an approved artifact whose size snapshot still matches the file; dry-run never calls n8n.
- The n8n integration is configured per `external_docs/SETUP_NOTES.md`; real YouTube posting still requires user OAuth/account setup in n8n and an explicit first-post authorization. The STUB workflow does not post externally.
- The publish payload carries a local file path (`media_delivery: local_path`), so n8n must run on the same machine or share the drive.
- Callbacks go to `POST /api/publish/callback` with `idempotency_key`, `platform`, `state` (`published`/`failed`) and optional `external_id`/`detail`, protected by `X-Studio-Secret`. Callbacks are idempotent and cannot downgrade a platform already reported `published`.

## Local security model

- Backend binds to `127.0.0.1`. API requests must have a loopback `Host` header; cross-origin browser requests are rejected unless from the same local origin or an explicitly configured local dev origin (`STUDIO_CORS_ORIGINS`, default Vite localhost/127.0.0.1:5173). Browser `Sec-Fetch-Site: cross-site` requests are rejected. Non-browser local/tool callbacks without `Origin` remain supported.
- Filesystem operations use normalized resolved-path containment; linked originals are protected; project folder deletion is opt-in and limited to the configured projects root; export destinations require explicit absolute paths.
- Process management verifies ownership (pidfile/signature/repo ancestry) before stopping studio/n8n; foreign processes on target ports are reported, never killed. Active jobs block/confirm shutdown.
- The downloaded Google OAuth client JSON was moved out of the repository to `%USERPROFILE%\.motovlog-production-suite\oauth\`; never commit `client_secret_*.json` (also ignored globally). Rotate the credential if it may have been exposed.

## Tests

```powershell
# backend (uses disposable temp data under backend\data\test-run; cleaned at session end)
cd backend
.venv\Scripts\python -m pytest tests -q

# frontend
cd ..\frontend
npm run build
npm test
```

- Backend: **126 tests** covering unit/API flows, media linked/copy/relink/missing/cache, editor timeline/ops/render/grouping, AI Director execution journal/rollback/retry, analysis jobs/cancellation, chat pagination, local-origin security, filesystem boundaries, publishing callbacks/terminal states, migrations upgrade/downgrade, deterministic golden-frame render, and fake provider/n8n servers (no real network).
- Frontend: **19 Vitest tests** across 5 files (UI interaction, API errors/jobLog handling, design tokens/contrast, axe-core accessibility audit, clip grouping).
- Platform lifecycle: `scripts\test-platform.ps1` (35 assertions: cold/repeated start, publishing flag/secret handling, port conflict safety, active-render stop protection, stop/repeat stop, restart recovery/data preservation, SQLite integrity, credential presence).
- Test-run housekeeping: `backend\scripts\clean_test_run.py` (dry-run manifest by default; `--delete` after review; path-restricted to `...\data\test-run\<8-hex>`), wrapped by `scripts\clean-test-run.ps1`. Existing old test-run sessions are **not** auto-deleted; review the manifest before deleting. Set `STUDIO_KEEP_TEST_RUN=1` to preserve a future failing test session.

## Operational notes

- Logs: `backend\data\logs\` (service logs pruned to newest 20; per-job audit logs retained). Job logs are accessible via API/UI.
- Database: `backend\data\app.db` (SQLite, WAL, foreign keys on). Always back up `backend\data\` before schema changes; migrations run on start.
- Publishing marker: `backend\data\publish_config.json` stores only webhook URL (never secret); normal start removes it.
- Restart recovery: queued jobs re-enqueue, interrupted running jobs/stages are marked failed with explicit errors, scheduled publishes resume via scan. Job worker pool size follows `performance.max_parallel_jobs` (restart required); proxy concurrency follows `max_proxy_jobs`.
- Known limits: raw Insta360 `.insv` 360 reframing is intentionally external (Insta360 Studio -> flat MP4); no confirmed Instagram automated publishing (manual upload; D24); n8n real YouTube OAuth is a user-side setup step; browser E2E automation is covered by API/component/jsdom/a11y suites plus lifecycle testing rather than a full Playwright suite.

## Camera footage

- **Insta360 X2 raw `.insv`**: rejected with explicit guidance to reframe/export a flat H.264 MP4 in Insta360 Studio first; paired `.insv` metadata may be detected for guidance only. Raw 360 reframing/SDK integration is intentionally out of scope.
- **Insta360 Ace Pro / standard MP4/MOV**: link/import directly; probe reports resolution/FPS/codec/rotation/audio streams; use per-aspect Framing (fill/fit/zoom/offset) in the editor.
