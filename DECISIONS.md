# Decisions — Motovlog AI Studio

Append-only. Do not silently reverse a decision; add a new entry that supersedes it and update the old entry's status.

---

## D1 — App lives in this repo; suite referenced read-only at its existing path
**Date:** 2026-10-22 · **Status:** accepted
The studio is built in `C:\Users\pcuser\Documents\Projects\production suite` (git repo, initialized this session). The suite stays at `C:\Users\pcuser\Documents\Skills\motovlog-production-suite` and is referenced via backend config. No copying, no moving, no modification of the suite — it is shared with the installed OpenCode skills, and its two copied specialists carry correctness patches that exist only in the suite copies (`docs/03-integration.md`). Copying the suite would create drift; modifying it would break the skills' contract.
*Alternatives:* build inside the suite repo (couples unrelated release cycles); new sibling folder (user chose this folder).

## D2 — M1 production workflow is `run_fast.py`
**Date:** 2026-10-22 · **Status:** accepted
Recon found the "Director" loop is an LLM skill, not a program — the only deterministic end-to-end path is `shared/tools/run_fast.py` (probe → grade/LUT → cut → mix → `FINAL/`, clean exit codes, JSON report). M1 wraps exactly this. Director-style orchestration (brief, specialists, QC routing) is deferred to M4 where an LLM backend can drive it through validated schemas.
*Consequences:* M1 jobs have one job_type (`fast_reel`); QC is skipped on this path by design (the UI must say so, as the skill does).

## D3 — Suite tools are invoked as subprocesses with argument arrays
**Date:** 2026-10-22 · **Status:** accepted
`subprocess.run([sys.executable, script, *flags])`, no shell, timeouts, process-tree kill on timeout. The suite's own `run_fast.py` uses the same pattern internally. Importing suite modules would couple the app to their internals (`mvp_lib` assumptions about cwd/paths) and risk state corruption; the CLI contract is stable and documented.
*Consequence:* progress within a stage is log-tail granularity; per-stage boundaries are the checkpoints.

## D4 — SQLite + SQLAlchemy 2.x + Alembic
**Date:** 2026-10-22 · **Status:** accepted
Local single-user MVP; the suite itself deliberately avoided a DB, but the app needs durable job/stage/approval state that survives restarts and browser closure. Repository/service interface keeps PostgreSQL possible. Alembic from the first schema — no create_all drift.
*Alternatives:* plain JSON state files (insufficient for job history/queries), PostgreSQL now (operational cost with no M1 benefit).

## D5 — Install `jsonschema` for the suite's full validator coverage
**Date:** 2026-10-22 · **Status:** accepted (to apply in M1 setup)
Verified absent this session; `validate_artifact.py` currently uses its subset validator, which reports skipped constructs rather than failing. The app gates success on artifact validation, so full draft-2020-12 coverage is worth the one dependency. Offline `$ref` resolution already handled by the tool.

## D6 — Job progress via polling, not SSE/WebSockets
**Date:** 2026-10-22 · **Status:** accepted
The plan requires "the simpler reliable option". Polling `GET /api/jobs/{id}` at 1–2 s during active jobs covers M1; log tailing uses the range endpoint. Revisit only if polling demonstrably lags UX.

## D7 — Default projects root `E:\Reels\`, configurable
**Date:** 2026-10-22 · **Status:** accepted
Matches the established convention in the `motovlog-fast` skill ("create every fast project under `E:\Reels\`"), keeping app-created and manually-created projects in one place. Stored in backend config; validated at startup; overridable.

## D8 — One active job per project
**Date:** 2026-10-22 · **Status:** accepted
Suite project directories have a single-writer discipline (ownership table, `PROJECT.json` cache rules). The app enforces at most one queued/running job per project (partial unique index) and serializes jobs globally through one worker for M1.

## D9 — The app treats `INPUT/` and `REFERENCES/` as read-only, enforced by config + suite guard
**Date:** 2026-10-22 · **Status:** accepted
Media ingest copies files into `INPUT/` (originals untouched, per plan); the app performs no other writes there. The suite's `guard_write()` is the backstop, not the primary safety.

## D10 — No LLM anywhere in M1; providers deferred to M3, chat to M4
**Date:** 2026-10-22 · **Status:** accepted
Keeps the first milestone deterministic and testable. The app's success criterion is mechanical: artifacts exist, validation passes. Provider plan/entitlement research (GLM/Z.ai API access terms) happens before any M3 code.

## D11 — Retry/rerun creates a new job; never mutates history
**Date:** 2026-10-22 · **Status:** accepted
`POST /api/jobs/{id}/retry` clones a finished job's type and options into a fresh queued job. Failed-stage-only retry was rejected: stages share state (a fresh cut invalidates grade/mix), the suite's versioning makes full reruns cheap and safe, and partial reruns would hide which inputs produced an output. One-active-job-per-project still applies to the clone.

## D12 — Versioned outputs: `master_mix` is the durable artifact; `final_video` is a name
**Date:** 2026-10-22 · **Status:** accepted
The suite's `run_fast.py` hardlinks the mix into `FINAL/<platform>/mixed.mp4` and **replaces that name on rerun** (verified in `mvp_lib.link_or_copy`). The mix under `AUDIO/vNNN/` is never overwritten. The app therefore registers both: `master_mix` (durable version, safe to approve) and `final_video` (the deliverable name). Approval snapshots path+size so any later change at an approved path is reported as `file changed`.

## D13 — QC in M2 is measurement-only (`qc_check` job), not the QC agent
**Date:** 2026-10-22 · **Status:** accepted
The suite's `qc_measure.py` gives deterministic scores/issues (the measured half of QC). Composition/hook/taste judgement is the QC agent's job (an LLM skill) and belongs to M4+. The UI labels results accordingly and the fast path itself still skips QC by design.

## D14 — Providers are Z.ai GLM, OpenAI, Anthropic; keys only in the OS credential store
**Date:** 2026-10-22 · **Status:** accepted
Endpoints verified against official docs before implementation (Z.ai docs fetched 2026-10-22): Z.ai standard OpenAI-compatible endpoint `https://api.z.ai/api/paas/v4`; OpenAI `https://api.openai.com/v1`; Anthropic Messages `https://api.anthropic.com/v1`. Secrets are stored via `keyring` (Windows Credential Manager, service `MotovlogAIStudio`) with **no plaintext fallback by design**; a keyring failure is surfaced as an actionable error. Keys never reach the frontend (responses carry only `api_key_set`), are never logged, and provider output is scrubbed with a redaction helper. All provider calls are backend-only.

## D15 — GLM Coding Plan keys are rejected for general use; Standard API key required
**Date:** 2026-10-22 · **Status:** accepted (fact, not preference)
Z.ai's own documentation states the GLM Coding Plan is "strictly limited to use within officially supported tools" (OpenCode, Claude Code, Cursor, ...) with dedicated, non-interchangeable keys and endpoints (`https://api.z.ai/api/coding/paas/v4` etc.). This confirms the implementation plan's §7 warning. The app therefore requires a **Standard API key** (pay-as-you-go) for general API access, and the Settings UI states this explicitly. The connection test's 401 guidance repeats it, since a coding-plan key against the standard endpoint fails with exactly that error.

## D16 — Error responses are always `{"error": {"code", "message"}}`
**Date:** 2026-10-22 · **Status:** accepted
A global HTTPException handler re-shapes FastAPI's default `{"detail": …}` into the contract documented in `API_CONTRACTS.md`, so the frontend has one error shape everywhere (was previously inconsistent between validation errors and route-raised errors).

## D17 — Chat is a proposal system; the model can never execute anything directly
**Date:** 2026-10-22 · **Status:** accepted
The assistant replies with a strict JSON plan (`reply/question/action`); only two action types exist (`create_fast_job`, `qc_check`), and both go through the same backend validation as the manual endpoints before being shown. Non-JSON replies, unknown action types, and invalid options are dropped into visible warnings, and nothing runs until the user clicks "Run this". Job creation for chat actions uses the exact same internal function as `POST /jobs`, so a chat proposal can never bypass the one-active-job rule, media checks, or option validation. Model output is never authoritative state (per plan §8).

## D18 — Publishing requires an approved, unchanged artifact; n8n receives local paths
**Date:** 2026-10-22 · **Status:** accepted
`publish` refuses any artifact without an `approved` review record whose size snapshot still matches (except `dry_run`, which never calls n8n and exists to test the contract). Idempotency keys (sha256 of artifact+platforms+mode+scheduled_at) are UNIQUE in the database, so duplicate submission is impossible, not just discouraged. Because n8n runs on the same machine, the payload delivers media as a local file path (`media_delivery: local_path`) — no public file server is exposed; the app stays bound to 127.0.0.1 and the webhook is authenticated with `X-Studio-Secret` in both directions (submission and result callback). Platform credentials live in the n8n workflow, never in this app.

## D19 — Scheduling is Asia/Manila by default; recovery is scan-based, not event-based
**Date:** 2026-10-22 · **Status:** accepted
Scheduled publishes are stored as UTC ISO timestamps; the frontend's `datetime-local` input is interpreted as `+08:00` (Philippine time, no DST) and the backend rejects naive datetimes and past times. A 15-second scan loop (plus the same scan at startup) submits due jobs, so restarts lose nothing: SQLite holds the queue, `submitting` rows found at startup are marked failed with an explicit "interrupted" error, and due scheduled jobs simply fire on the next tick. Health exposes `publish_scheduled / publish_failed / publish_overdue` so anything needing attention is visible without opening the project.

## D20 — M7 ships as launcher scripts, not an .exe; M8 voice/agents deliberately skipped
**Date:** 2026-10-22 · **Status:** accepted
Packaging is `scripts/start-studio.ps1` / `stop-studio.ps1` with startup checks (venv, deps, migrations, frontend build) and the built frontend served by the backend on one port — an .exe (PyInstaller-style) would add fragility for a single-machine local tool and is deferred until a need appears. Voice input/output is not implemented (plan marks it optional; no user demand yet). No additional specialist agents were added: the single-agent design with file-based state has no contention for M4–M7 scope, and the plan requires concrete benefit before adding agents. Both skips are revivable: the validated action interface (chat actions) is exactly the seam a voice layer or new agent would use.

## D21 — M9 unified runtime: everything native, Docker deferred indefinitely
**Date:** 2026-10-28 · **Status:** accepted
The platform runs as two native Windows processes started by one launcher: the studio (venv Python/uvicorn) and n8n (the existing npm installation). Docker is not used at all — keyring credentials are unreachable from containers (D14), GPU passthrough and bind-mount I/O add risk with zero single-machine benefit, and n8n already ran natively. Key mechanics forced by evidence gathered while testing:
- **Detached services start via WMI** (`Win32_Process.Create`) so they hold no caller pipes; therefore the launcher's environment does NOT reach them. Publishing intent travels via a **non-secret marker file** (`backend/data/publish_config.json`, URL only) which a normal start deletes, and the backend reads the **secret itself from the OS credential store** (env override still wins). No secret is ever printed or written to disk.
- **Process ownership** (who may be stopped) = uvicorn signature + studio pidfile (written by the launcher for the exact listening PID) or repo-path ancestry — because the venv `python.exe` is a redirector whose real process image is the base interpreter with no repo path anywhere. A process matching the uvicorn signature without either proof is never touched; foreign processes on our ports are reported, not killed.
- **Safe stop**: studio before n8n (reverse dependency), `taskkill /T` so render children die with their parent, active renders require an explicit y (30 s timeout defaults No), listeners are confirmed gone before proceeding, and incomplete shutdowns exit non-zero with a report.
- **PS 5.1 landmines documented in code**: redirected native stderr under `ErrorActionPreference=Stop` is terminating (pre-flight runs with `Continue`); spaced paths in `-File`/`-ArgumentList` truncate intermittently (children run from the scripts dir with relative names); `.Count` on a scalar pipeline result can be empty (`@()` wrapping).

**Amendment (2026-11-10, user-approved review):** lifecycle hardening, same architecture. (1) Detached services now start with **hidden consoles** via `Win32_ProcessStartup ShowWindow=0` — passed through the `[wmiclass]` COM path because `Invoke-CimMethod` rejects client-only startup instances ("Type mismatch", verified); a fallback starts visibly rather than not at all. (2) Both services capture **all stdout/stderr to per-start logs** (`cmd /c … >> log 2>&1`), so hidden never means silent. (3) stop-platform kills n8n with `taskkill /T` so its task-runner child no longer orphans. (4) The launcher prunes `uvicorn-*.log` / `n8n-*.log` beyond the newest ~20 — patterns deliberately exclude per-job audit logs (32-hex names), which are never deleted. (5) A PID-based **startup mutex** (stale/dead holder auto-takeover, 10-minute freshness) prevents duplicate launcher races. Verified: 35/35 lifecycle assertions, MainWindowHandle=0 on all service processes, 0 orphans after stop, WMI parentage (launcher closable), mutex refusal and retention behavior exercised live.

## D22 — Publishing stays opt-in per launch
**Date:** 2026-10-28 · **Status:** accepted
`-EnablePublishing` is a per-launch switch: it provisions/reads the webhook secret from the credential store and writes the URL marker; a normal start removes the marker so the studio always comes up with publishing refused (`webhook_not_configured`) until explicitly enabled again. Real publishing additionally requires an approved artifact (D18) and a live n8n workflow; a dry run remains available without any of these.

## D23 — n8n integration ships as an active STUB workflow; secrets stay in the credential store
**Date:** 2026-10-28 · **Status:** accepted
The n8n side is a workflow named "Motovlog Publish (STUB)" created via n8n's public API and activated: webhook (secret-gated) → per-platform items → callback (`published`, `stub-<platform>` ids) → response. The n8n API key used to manage it lives in Windows Credential Manager (`n8n_api_key`), same rule as every other secret. The stub deliberately does NOT post to any platform: replacing the stub branches with real platform nodes requires the user's own OAuth credentials inside n8n plus an explicit authorization for the first real post. Two integration facts learned and encoded: n8n `healthz` can pass before production webhooks register (launcher now polls the endpoint), and fast workflows can callback mid-webhook-call (the studio never downgrades callback-set states).

## D24 — Instagram/Facebook publishing deferred; manual upload instead
**Date:** 2026-10-29 · **Status:** accepted (user decision)
Instagram (and Facebook) automated publishing is shelved after the feasibility study: the no-Page path (Instagram Login API) requires temporarily hosting each reel on a public URL because Meta's resumable binary upload is Facebook-Login-for-Business-only, plus 60-day token refresh and dev-mode tester constraints. Website automation was evaluated and rejected outright (violates Instagram's ToS on automated access; ban risk to the Creator account). The user uploads to Instagram/Facebook manually for now; YouTube remains the only automated publish target. The full analysis and revival path (Approach A: Instagram Login + Cloudinary/B2 temp host) are documented in `external_docs/SETUP_NOTES.md` and the session record, so this can be revived without re-research.

## D25 — AI-VID redesign: bind to real data only; gaps reported, not simulated
**Date:** 2026-12-22 · **Status:** accepted
Phases B–E implemented the AI-VID Production Suite design inside the existing stack without backend feature work. Rules applied wherever the design outpaced the API: timeline editor, specialist-agent runs, global job/publish lists, hardware telemetry, and multi-format renders were omitted or shown as explicit unavailable/planned states instead of fabricated data. The Agent Box contains only real surfaces: the validated-action Director chat, provider configuration state from the providers API, current task/stage state from real jobs (with the real log endpoint), and review-gate state from real artifact approvals. Resource monitor rows say "Unavailable" because no telemetry endpoint exists. The Z.ai provider note was corrected to document both key types/endpoints (Standard vs Coding Plan), matching the working coding-endpoint setup and Z.ai's own docs. Product name user-facing is now AI-VID Production Suite; the repository and backend contracts are unchanged.

## D26 — Delete policy: explicit confirm, folder removal opt-in (default on), originals protected
**Date:** 2026-12-22 · **Status:** accepted
Projects and media clips can be deleted from the app. Project deletion removes DB rows via FK cascade plus job logs; removing the project folder on disk is an explicit checkbox (default on) so users can keep files while clearing the library. File removal is refused unless the resolved path is strictly inside the configured projects root, blocked while a job is active, and a locked folder returns 409 leaving the project intact. Media deletion only unlinks files inside that project's INPUT/ (imported copies) and re-runs rescan so the suite manifest stays consistent; originals outside the project are never touched. Job/chat/publish/approval deletion remains out of scope for now (clearing chat is deferred).

## D27 - NLE editor architecture: revisions as the undo model, autonomous AI applies, filename-only music, cached local derivatives
**Date:** 2026-12-22 -> **Status:** accepted
- Timeline state is a track-based `PlanDoc` stored per aspect version as immutable revisions (`edit_plan_revisions`) with cursor-based heads; one completed user gesture/action = one PUT = one revision, giving undo/redo without a separate op-log diff system. Intermediate drag frames stay client-side.
- The AI Director applies validated `edit_timeline` operations immediately as a `source=ai` revision (no per-change approval). Human approval remains only for final export/publish via the existing artifact approval gate. Invalid ops are dropped with warnings rather than failing the whole reply; all-invalid replies leave the timeline untouched.
- Preview rendering favors cached derived local files (480p proxies, thumbnails, waveform peaks) over browser transcoding; effects/framing are approximated with CSS filters/transforms in the preview while the deterministic FFmpeg renderer remains the source of truth for output.
- Media and music references from the browser/LLM are asset ids and bare filenames resolved inside `AUDIO/music/`; the legacy `music_path` option is removed. Timeline render jobs accept an explicit `aspect` so the version open in the editor is rendered regardless of which version was saved last.
- Linked video + camera audio clips move/trim/split together client-side (matching the server ops engine); moving a video clip to an overlay track unlinks it so B-roll does not drag camera audio or extend the timeline. Overlay adds never create linked audio.

## D28 - AI Director as a bounded tool-using agent; confirm-first for privileged actions; dry-run-only publishing; vision render inspection
**Date:** 2026-12-22 -> **Status:** accepted
- The Director uses a provider-agnostic JSON action protocol in a bounded loop (max 6 model calls) rather than provider-native function calling: read tools and auto actions execute server-side with results fed back as TOOL RESULT messages, so any configured provider gains logs/QC/artifact/render awareness and multi-step execution. A repeated identical action stops the loop to prevent runaway chains.
- Safety split: timeline edits, renders, fast reels, QC, job control, analysis refresh, captions and read tools run automatically; approvals, publishing, publish retries/cancels and any deletion are confirm-first ("Run this" button, existing execute endpoint) and use the same service functions as the UI (approval gate, active-job guards, projects-root checks, INPUT-only unlink). Publishing is disabled by policy in this build: the publish tool forces mode=dry_run even if the model asks for now/schedule, and dry runs never call n8n.
- inspect_render is read-only and cached per artifact stamp: sampled frame thumbnails + scene cuts + perceptual dHash duplicate pairs are deterministic; the vision-model review is best-effort and reported as `vision.used=false` with a reason when the provider does not return a valid JSON description (never fabricated).
- Model-output reliability is enforced at two layers: request `response_format=json_object` where supported (auto-fallback on 400), and tolerant server-side JSON extraction/recovery plus a single format-repair retry; prose answers after a tool step are accepted as the final reply.

## D29 - Confirm-first AI actions use a durable attempt journal with safe compensating rollback (2026-12-24)
**Status:** accepted
A failed multi-action confirm-first execution must not leave the UI/API claiming nothing ran or allow retries to duplicate completed actions. Each `execute` call creates `chat_executions` + per-action `chat_execution_actions` rows; statuses are per-attempt and retries skip already-applied actions. Prevalidation covers the whole unresolved batch before execution. Compensation is explicit and conservative: only known-safe DB reversals (approval removal, dry-run publish job removal) are attempted; irreversible actions are reported as `not_possible` and remain applied. The message status becomes `partial`/`failed`, never stays `proposed`.

## D30 - Expensive footage analysis runs only in background `analysis` jobs (2026-12-24)
**Status:** accepted
Thumbnails/contact sheet, scene detection and optional vision calls are executed by the existing runner as an `analysis` job with progress/cancel/retry and cache reuse. HTTP analysis endpoints enqueue/return pending state instead of blocking; the chat request thread only reads fresh cache or reports active job state. This avoids blocking chat/editor requests and keeps the single-runtime job architecture.

## D31 - Local API browser access is constrained by Host + trusted local Origin, not CORS alone (2026-12-24)
**Status:** accepted
Because loopback binding does not prevent malicious web pages from targeting localhost, `/api/*` middleware rejects non-loopback Host headers, untrusted origins, cross-site `Sec-Fetch-Site`, and cross-origin referers on mutating requests. Same-origin app requests and explicitly configured local Vite dev origins are allowed; non-browser local tool/n8n callbacks without Origin remain valid. CORS remains for dev convenience only.

## D32 - Publish job status is derived from platform outcomes; callback state is monotonic for published (2026-12-24)
**Status:** accepted
Acceptance by n8n is `submitted`, not `published`. The overall job status derives to `published`/`partially_published`/`failed` as platform callbacks resolve, while explicit `scheduled`/`cancelled`/`dry_run` states remain distinct. Duplicate callbacks are idempotent; a platform already `published` cannot be downgraded by a late/out-of-order `failed` callback. UI separates local export from external publishing.

## D33 - Disposable test sessions auto-clean; historical test-run data is removed only by reviewed scoped command (2026-12-24)
**Status:** accepted
Pytest creates one temp session root per run (shared via env to avoid duplicate imports) and removes it on session finish after disposing DB engines unless `STUDIO_KEEP_TEST_RUN=1`. Existing legacy `backend/data/test-run` accumulation is not auto-deleted; a dry-run manifest plus explicit `-Delete` command restricted to 8-hex directories under a `test-run` root protects unrelated data.

## D34 - Legacy unused schema fields retained; new schema changes require tested Alembic migrations (2026-12-24)
**Status:** accepted
`jobs.worker_pid` and `stage_runs.input_refs` are legacy/unused and retained for compatibility (no justified removal migration). New durable execution tables shipped via migration `e5f6a7b8c9d0`; migration tests exercise upgrade/downgrade on disposable DBs and production copies are tested non-destructively.
