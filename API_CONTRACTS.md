# API Contracts — Motovlog AI Studio

**Status:** Initial (Milestone 0) — the M1 subset. Confirm against implementation; do not implement all endpoints at once.

Base URL: `http://127.0.0.1:8000`. All bodies are JSON unless noted. All IDs are opaque strings (UUIDv4). Timestamps are ISO-8601 with offset; display timezone `Asia/Manila`.

## Conventions

- Errors: `{"error": {"code": string, "message": string, "details": object|null}}` with proper HTTP status (400 validation, 404 missing, 409 conflict, 500 internal).
- All list endpoints are paginated later; M1 returns full lists (small local data).
- Jobs expose immutable stage history; retries create a new attempt, never overwrite.

## Health

### `GET /api/health`
```json
{
  "status": "ok",
  "version": "0.1.0",
  "suite_tools_path": "C:/Users/pcuser/Documents/Skills/motovlog-production-suite/shared/tools",
  "suite_tools_found": true,
  "ffmpeg_found": true,
  "projects_root": "E:/Reels",
  "db_ok": true
}
```
`503` with the same shape (statuses false) if a required component is missing.

## Projects

### `GET /api/projects`
```json
{ "projects": [ { "id": "…", "name": "Los Banos Night Ride", "status": "ready",
                  "platform": "instagram_reels", "duration_s": 45,
                  "root_path": "E:/Reels/losbanos-night",
                  "created_at": "…", "updated_at": "…" } ] }
```

### `POST /api/projects`
```json
{ "name": "Los Banos Night Ride", "platform": "instagram_reels", "duration_s": 45 }
```
→ `201` with the project object. Backend creates the suite project via `project_init.py` under the configured projects root (slugified directory name; collision → 409) and ingests the resulting `PROJECT.json`.

### `GET /api/projects/{project_id}`
→ project object (as above, plus media/assets/job summary). `404` if unknown.

### `DELETE /api/projects/{project_id}?delete_files=true|false`
Deletes the project from the library — DB rows cascade (media, jobs, stage runs, artifacts, approvals, chat, publish jobs/results) and the project's job logs are removed. `409 job_active` while a job is queued/running. With `delete_files=true` the project folder (`project.root_path`) is also removed, but only after verifying it resolves strictly inside the configured projects root (`409 unsafe_path` otherwise); a locked folder returns `409 file_locked` and leaves the project intact. Default `delete_files=false` keeps the folder on disk. → `{ "deleted_id", "files_deleted" }`.

## Media

### `POST /api/projects/{project_id}/media`
JSON `{ "source_path": "D:/footage/ride.mp4" }` — server-side copy into `INPUT/` (the file is copied, never moved; the original stays untouched).

### `POST /api/projects/{project_id}/media/upload`
Multipart (`file`) upload for footage — streamed to disk in chunks (no size cap beyond available disk). Same validation as path import: video extensions whitelist, raw `.insv` rejected (`415` with the Insta360 reframe message), empty file rejected (`400`). Stored as `INPUT/<safe-name>.<ext>` with `-N` dedupe suffixes, then rescan + probe run and a `MediaAsset` is returned (same shape as path import).
→ `201` with `MediaAsset`:
```json
{ "id": "…", "filename": "ride.mp4", "managed_path": "E:/Reels/losbanos-night/INPUT/ride.mp4",
  "size_bytes": 123456789, "probe": { "duration_s": 492.4, "width": 3384, "height": 1440,
  "fps": 30.0, "codec": "h264", "has_audio": true, "warnings": ["letterboxed …"] } }
```
Probe data comes from running `probe_media.py` after ingest. `415` on unsupported type. Video/audio extensions whitelist mirrors the suite's `VIDEO_EXTS`/`AUDIO_EXTS`; raw `.insv` is rejected with an explanatory message (suite rule: reframe in Insta360 Studio first).

### `GET /api/projects/{project_id}/media`
→ `{ "assets": [MediaAsset…] }`

### `DELETE /api/projects/{project_id}/media/{asset_id}`
Removes one imported clip: deletes the copied file from the project's `INPUT/` (only when `managed_path` resolves inside that `INPUT/`), deletes the `MediaAsset` row, then runs `project_state.py rescan` so the suite source manifest stays consistent. Originals outside the project are untouched. `404` unknown asset / wrong project; `409 job_active` while a job is queued/running; `409 file_locked` if the file is in use. → `{ "deleted_id", "filename" }`.

### `POST /api/projects/{project_id}/media/music`
Multipart (`file`) upload of an audio track (mp3/wav/m4a/aac/flac/ogg; ≤ 200 MB). Stored as a copy inside the project at `AUDIO/music/<safe-name>` (duplicates get `-N` suffixes; the original file is untouched). Returns `{ filename, managed_path, size_bytes, original_name }` — pass `managed_path` as `music_path` on a `fast_reel` job. `415` on unsupported types, `413` over the size cap.

## Jobs

### `POST /api/projects/{project_id}/jobs`
Create a production job. Body: `{ "job_type": "fast_reel" | "qc_check", "options": { … } }`.

`fast_reel` options (as shipped in M1):
```json
{ "duration_s": 45, "pace": "medium", "reframe": "fit",
  "music_mode": "none|licensed|commercial",
  "music_path": "D:/music/track.mp3", "preset": null,
  "platform": "instagram_reels" }
```
`qc_check` options: `{ "artifact_id": "…" }` — artifact must be a `final_video`, `master_mix` or `preview` in this project; the job runs the suite's `qc_measure.py` and registers a `qc_report` artifact (stages: `qc_measure → validate_qc`).

Validation: `pace ∈ {slow, medium, fast}`; `music_mode=none` forbids `music_path`; licensed/commercial map to `run_fast.py` flags per the suite's music rule; `409` if the project already has a queued/running job (one writer per project dir).
→ `202` with the Job object (below).

### `GET /api/jobs/{job_id}`
```json
{ "id": "…", "status": "running", "requested_options": {…},
  "started_at": "…", "finished_at": null, "error": null,
  "stages": [ { "name": "probe", "status": "succeeded",
                "started_at": "…", "finished_at": "…", "attempt": 1 },
              { "name": "grade", "status": "running", … } ] }
```
Statuses: `queued | running | succeeded | failed | cancelled`.

### `GET /api/jobs/{job_id}/log?offset=0&max_bytes=65536`
Returns the tail of the job log file:
`{ "job_id": "…", "size_bytes": 48211, "content": "…", "truncated": true }`

### `POST /api/jobs/{job_id}/cancel`
`202` — requests cooperative cancellation; the job transitions to `cancelled` at the next stage boundary (or is hard-killed after the grace timeout). Idempotent.

### `GET /api/projects/{project_id}/jobs`
Job history, newest first: `{ "jobs": [Job…] }` — each Job embeds its `stages`.

### `POST /api/jobs/{job_id}/retry`
`202` — creates a **new** queued job with the same `job_type` and options as a finished (`succeeded | failed | cancelled`) job; the original job is never mutated. `409` if the source job is still active or the project already has an active job.

## Artifacts and preview

### `GET /api/projects/{project_id}/artifacts`
```json
{ "artifacts": [ { "id": "…", "type": "final_video", "path": "E:/Reels/…/FINAL/instagram_reels/mixed.mp4",
                   "job_id": "…", "size_bytes": 60595802, "created_at": "…", "validation": "passed" } ] }
```
Types: `final_video` (FINAL/<platform>/ name — replaced on rerun), `master_mix` (`AUDIO/vNNN/mixed.mp4`, durable version), `fast_run_report`, `qc_report`, `preview`.

## Approvals

### `POST /api/projects/{project_id}/artifacts/{artifact_id}/approve`
```json
{ "decision": "approved" | "rejected", "notes": "why" }
```
→ `201` with the Approval record. Only `final_video | master_mix | preview` artifacts are approvable; the file must exist. The record snapshots the artifact path and size — if the file at that path later changes or disappears, `file_status` reports `changed` / `missing`.

### `GET /api/projects/{project_id}/approvals`
`{ "approvals": [Approval…] }` newest first, each with `file_status: intact | changed | missing | unknown`.

### `GET /api/artifacts/{artifact_id}/preview`
Streams the artifact with `Content-Type` inferred; **only** for artifacts inside a registered project directory and of a media type. Range requests supported so `<video>` can seek. `404` otherwise.

## Explicitly out of scope for M1

`/api/artifacts/{id}/approve`, publish/schedule endpoints, chat endpoints. They are defined in later milestones and must not be stubbed into M1.

## Settings — AI providers (M3)

Base: `/api/settings/providers`. Provider definitions are fixed in the backend registry: `zai_glm` (OpenAI Chat protocol, `https://api.z.ai/api/paas/v4`), `openai` (`https://api.openai.com/v1`), `anthropic` (Messages protocol, `https://api.anthropic.com/v1`). API keys live **only** in the OS credential store (Windows Credential Manager via keyring); the database stores configuration metadata only.

### `GET /api/settings/providers`
`{ "providers": [Provider], "secret_backend": "keyring.backends.Windows.WinVaultKeyring" }` where Provider includes `id, display, protocol, default_base_url, default_model, key_url, notes, base_url, model, enabled, configured, api_key_set, updated_at`. **No key material is ever returned.**

### `PUT /api/settings/providers/{provider_id}`
`{ base_url?, model?, enabled?, api_key?, clear_key? }` → updated masked Provider. `api_key` is stored via keyring (min length 8) and never echoed; `clear_key: true` deletes the stored secret. Unknown provider → 404; bad base_url/model/key → 422.

### `DELETE /api/settings/providers/{provider_id}/key`
Removes the stored secret → `{ …Provider, key_removed: bool }`.

### `POST /api/settings/providers/{provider_id}/test`
`{ api_key?: string, timeout?: float }` — uses the one-shot key if supplied, otherwise the stored key (`409 no_api_key` if neither). Performs one minimal chat request against the configured endpoint.
→ `{ ok, protocol, base_url, model, http_status, latency_ms, reply_preview, error: {code, message} | null }`.
Errors are classified (`unreachable | timeout | http_401 | http_403 | http_404 | http_429 | http_400 | http_error`) with actionable messages; any occurrence of the key in provider output is replaced with `***REDACTED***`.

## Chat (M4)

### `POST /api/projects/{project_id}/generate-caption`
Drafts a caption using the enabled AI provider (one short request). Returns `{ title, description, hashtags: [...] }` — nothing is stored; the draft is meant to prefill the publish form for user review/editing. Hashtags are sanitized (`#`, lowercase, underscores; deduplicated; max 8). `409 no_provider` if no provider is enabled; `502 provider_error` if the model reply is unusable (the reply parser tolerates fences and surrounding prose).

### `POST /api/projects/{project_id}/chat`
`{ "message": string, "provider_id"?: string }` → assistant message:
`{ id, role: "assistant", content, actions: [{type, options?, target?}], question, status, warnings, created_at }`.
`provider_id` (optional) selects a specific enabled provider with a stored key (the Agent Box dropdown sends it); when omitted the first enabled provider with a key is used. Unknown id → `404 unknown_provider`; provider not enabled / no key → `409 provider_not_ready`.
Only `create_fast_job` and `qc_check` actions exist; they are validated before being shown. Invalid model output appears in `warnings` with empty `actions`. Requires an enabled provider with a stored key (`409 no_provider`); provider failures surface as `502 provider_error`.

### `GET /api/projects/{project_id}/chat`
Message history (oldest first, cap 200).

### `POST /api/chat/messages/{message_id}/execute`
`202` — runs the proposed actions through the same validation/creation path as `POST /jobs`. Returns `{status: "executed", jobs: [{job_id, job_type}]}`. `409` unless status is `proposed`.

### `POST /api/chat/messages/{message_id}/dismiss`
Marks a proposed message dismissed without running anything.

## Publishing (M5/M6)

### `POST /api/projects/{project_id}/publish`
`{ artifact_id, platforms: [...], mode: "now" | "schedule" | "dry_run", scheduled_at?: ISO-with-offset, title?, description?, hashtags? }`
Rules: artifact must be a `final_video`/`master_mix` in this project with the file present; non-dry-run requires an `approved` review with matching size snapshot (`403 not_approved`, `409 file_changed`); `schedule` requires a future, tz-aware timestamp (`422 bad_schedule / schedule_past`); duplicates return `409 duplicate_publish` (UNIQUE idempotency key).
→ PublishJob: `{ id, mode, platforms, status (scheduled|submitting|submitted|failed|dry_run|cancelled), scheduled_at, submitted_at, attempts, last_error, idempotency_key, results: [{platform, state, external_id, detail}] }`.

### `GET /api/projects/{project_id}/publish-jobs` · `POST /api/publish-jobs/{id}/retry` · `POST /api/publish-jobs/{id}/cancel`

### `POST /api/publish/callback`
n8n reports results: `{ idempotency_key, platform, state: "published"|"failed", external_id?, detail? }` with header `X-Studio-Secret` when configured. Idempotency key is the correlation id in both directions.

Webhook submission payload (app → n8n): `{ idempotency_key, publish_job_id, project, artifact (path, filename, size_bytes, approved_at), media_delivery: "local_path", platforms, mode, metadata, scheduled_at, created_at }` with header `X-Studio-Secret`. n8n must run on the same machine (or share the volume) to read the file.

## Chat/publish readiness signal

`GET /api/health` includes `n8n_webhook_configured`, `timezone`, `publish_scheduled`, `publish_failed`, `publish_overdue`.
