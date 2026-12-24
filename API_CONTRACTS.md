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

## Editor, media cache and AI Director (2026-12-22)

### Edit plan
- `GET /api/projects/{id}/edit-plan?aspect=9:16|16:9` -> `{ aspect, doc, cursor, max_revision }`. First access auto-creates revision 1 from the project's imported media (sequential V1 video clips + linked camera-audio clips).
- `PUT /api/projects/{id}/edit-plan?aspect=` (body = full `PlanDoc`) -> validates schema/references/overlaps, truncates revisions after the cursor, creates revision `cursor+1` (`source=edit`), and marks this aspect as the active version. Returns `{ aspect, doc, revision, cursor, max_revision }`. `422` on invalid plan.
- `POST .../edit-plan/undo` / `redo` -> moves the cursor; returns `{ aspect, doc, revision, cursor, max_revision }`. `409` when nothing to undo/redo.
- `GET .../edit-plan/revisions` -> `{ revisions: [{ id, aspect, revision, source, label, created_at, current }] }`.
- `POST .../edit-plan/copy` body `{from, to}` -> copies one aspect version to the other as a new revision.

### Media cache (cached under `backend/data/cache`, keyed by file size+mtime)
- `GET /api/projects/{id}/media/{asset_id}/thumb?t=<sec>` -> JPEG frame (480w).
- `GET .../media/{asset_id}/waveform` -> `{ peaks: [0..1] (max 600), sample_rate, duration_s }`.
- `GET .../media/{asset_id}/stream` -> byte-range streaming of the source file.
- `GET .../media/{asset_id}/proxy` -> cached 480p H.264/AAC preview MP4 (byte-range streaming); generated on first request.
- `GET .../media/{asset_id}/analysis` -> `{ asset_id, filename, duration_s, keyframes: [{t, url}], has_contact_sheet, contact_sheet_url?, scenes: [cut times], vision: { used, provider?, model?, summary?, scenes?: [{start_s,end_s,description}], reason? }, generated_at }`; `POST .../analysis` forces regeneration (vision is called only when an enabled provider with key exists; failure is cached as `vision.used=false` + reason).
- `GET .../media/{asset_id}/contact` -> contact-sheet JPEG.
- `GET /api/projects/{id}/music` -> `{ files: [{ file, size_bytes }] }`; `GET .../music/{filename}/stream` and `.../waveform`.

### Timeline job
- `POST /api/projects/{id}/jobs` `{ job_type: "timeline", options: { platform, aspect? } }`. `aspect` selects 9:16 or 16:9 (defaults to the active version). `409 timeline_unavailable` when the selected timeline is empty or references missing media; `422` for invalid options. Stages: `prepare`, `render`, `validate`. Outputs `EDIT/timeline/vNNN/cut.mp4` and `FINAL/<platform>/timeline.mp4`; registers `final_video` + `master_mix` artifacts (approval/publish unchanged).

### Chat (AI Director)
- `POST /api/projects/{id}/chat` `{ message, provider_id? }` -> assistant message `{ id, role, content, actions, question, status, warnings, created_at }`.
- New action type `edit_timeline`: `{ "type": "edit_timeline", "operations": [ ... ] }`. Supported ops: `add_clip`, `move_clip`, `trim_clip`, `split_clip`, `delete_clip`, `duplicate_clip`, `add_title`, `update_title`, `set_transition`, `add_effect`, `remove_effect`, `set_track`, `add_track`, `remove_track`, `set_music`, `set_framing` (see `backend/app/editor/ops.py`). Valid operations are applied immediately as one revision and the action is returned as `{ type: "edit_timeline", applied: true, aspect, revision, operations: [descriptions] }` with message `status="executed"`; invalid operations are dropped and returned in `warnings` (persisted with the message in history). `GET /api/projects/{id}/chat` returns the same shape including stored warnings.
- `create_fast_job` options use `music_file` (filename from the music list) instead of `music_path`; `qc_check` unchanged. `music_file` must be a bare filename (path-like values -> `422`); missing file in `AUDIO/music/` -> `400 music_missing`.
- `POST /api/chat/messages/{id}/execute` / `dismiss` apply only to `proposed` messages (`create_fast_job`, `qc_check`); applied `edit_timeline` messages return `409 already_handled`.

## AI Director agent loop (2026-12-22)

`POST /api/projects/{id}/chat` runs a bounded tool loop (max 6 model calls). Assistant messages add `tool_trail: [{type, ok, summary}]`; `actions[]` entries include `applied`, optional `failed`, `summary` and `result`. Action types are read tools (auto-run; result fed back as a `TOOL RESULT` message), auto actions (executed immediately) or confirm actions (message `status="proposed"`; `POST /api/chat/messages/{id}/execute` runs them).

- Read tools: `get_project_state`; `get_jobs {status?, limit?}`; `get_job {job_id}`; `get_job_log {job_id, tail_bytes? 256..32000}`; `get_app_logs {lines? 10..400}`; `get_qc_report {artifact_id?}`; `get_render_report`; `get_artifacts {limit?}`; `get_publish_jobs {limit?}`; `get_health`; `get_timeline`; `get_analysis {asset_id?}`.
- `inspect_render {artifact_id?, frames? 3..10}` -> `{ok, summary, artifact_id, artifact_type, file, duration_s, scene_cuts_s, sampled_frames_s, duplicate_suspects: [{t1,t2,difference_bits,similarity}], vision: {used, summary, repeated, issues, scenes, reason?}, generated_at, cached}`.
- Auto actions: `edit_timeline`, `undo_timeline {aspect?}`, `redo_timeline {aspect?}`, `copy_aspect {from,to}`, `render_timeline {aspect?,platform?}`, `create_fast_job {options}`, `qc_check {target:"latest_final"}`, `cancel_job {job_id}`, `retry_job {job_id}`, `refresh_analysis {asset_id?}`, `generate_caption`.
  Results: job actions -> `result {job_id, job_type, status, options}`; undo/redo/copy -> `result {revision, aspect, duration_s, ...}`; generate_caption -> `result {title, description, hashtags}`; edit_timeline -> `result {applied, aspect, revision, operations, duration_s}` (also mirrored at the action top level).
- Confirm actions: `approve_artifact {artifact_id?, notes?}`, `reject_artifact {artifact_id?, notes?}`, `publish {artifact_id?, platforms?, title?, description?, hashtags?}` (mode is ALWAYS `dry_run`; `forced_dry_run` + warning when another mode was requested), `retry_publish {publish_job_id}`, `cancel_publish {publish_job_id}`, `delete_media {asset_id}` (removes the clip and its timeline clips; `result.timeline_revisions`), `delete_project {delete_files? bool default false}`.
- `POST /chat/messages/{id}/execute` returns `{message_id, status, jobs: [{job_id, job_type}], results: [{type, ok, summary, result}], project_deleted}`.
- JSON hardening: `response_format: {"type":"json_object"}` is sent for OpenAI-compatible chat/caption calls (retried without it if the provider rejects it); replies wrapped in prose/fences/`<think >`/duplicate JSON are recovered; one format-repair retry happens on a first-step non-JSON reply; plain-text answers after tool steps are accepted without warnings.

## Direct original media references (2026-12-23)

- `POST /api/projects/{project_id}/media` body `{ "source_path": "<absolute path>" }` registers an existing local video **in place** (no copy/move/modify). `201` returns `MediaAsset` with `storage_mode: "linked"`, `linked: true`, `missing: false`, `managed_path`/`original_path` = resolved original path, `probe` from direct ffprobe. Errors: `400 source_missing|source_not_absolute|source_unreadable|missing_source_path`, `415 unsupported_type|raw_insv|invalid_media`.
- `POST /api/projects/{project_id}/media/upload` (browser upload) remains optional: stores a copy under project `INPUT/`, returns `storage_mode: "copy"`, `linked: false`.
- `GET /api/projects/{project_id}/media` returns each asset with `storage_mode`, `linked`, `missing`, `original_path`; missing files are flagged and `missing_since` is persisted.
- `POST /api/projects/{project_id}/media/{asset_id}/relink` body `{ "source_path": "<new absolute path>" }` validates the replacement video (same duration/resolution as registered -> else `409 relink_mismatch`) and updates the reference while keeping the asset id. `409 job_active` while rendering; `404` unknown asset. Response is the updated `MediaAsset` with `missing: false`.
- `DELETE /api/projects/{project_id}/media/{asset_id}`: linked assets delete only the DB row/timeline clips (`original_kept: true`, file untouched); uploaded copies delete their `INPUT` copy as before. Response `{ deleted_id, filename, original_kept }`.
- `DELETE /api/projects/{project_id}?delete_files=true`: refuses with `409 linked_media_protected` if a linked original is located inside the project folder; otherwise removes only the project folder.
- `GET /api/projects/{project_id}/media/{asset_id}/proxy/status` -> `{ needs_proxy, state: "not_needed"|"queued"|"running"|"ready"|"failed"|"missing", progress, error }`. Proxy is prepared in the background (480p H.264 30fps) under the app cache; thumbnails/waveforms/proxies are keyed by source-location hash + size/mtime + settings for cross-project reuse.
- Timeline renderer writes `FINAL/Vertical_9x16.mp4` (9:16) and `FINAL/Landscape_16x9.mp4` (16:9), keeping both aspect finals alongside each other.
- `fast_reel` jobs still require browser-uploaded project `INPUT/` copies; linked-only projects receive `409 linked_media_only` (use timeline editing + Render).

## Spec completion additions (2026-12-23)

- Projects: `POST /api/projects` accepts optional `aspect` (9:16|16:9), `fps` (24/25/30/50/60), `data_root`, `starter_media_path`; `PATCH /api/projects/{id}` updates name/platform/duration/active_aspect/settings; `POST .../archive` and `.../restore`; `POST .../duplicate` clones metadata, asset references and edit revisions without copying originals.
- Edit plan concurrency: `PUT /api/projects/{id}/edit-plan?aspect=...` accepts `{doc, expected_revision, actor}` (or raw doc) and returns `409 revision_conflict` when stale. Revisions expose `parent_revision`, `actor`, `ops`.
- Jobs: `JobOut` adds `revision_id`, `progress`; `GET /api/projects/{id}/events/stream` is an SSE stream of recent job status/progress (polling remains fallback).
- Review/export: approval accepts `revision_id`/`actor` and returns them; `POST /api/projects/{id}/artifacts/{aid}/export` copies an approved unchanged final to `{destination_dir}` and registers an `exported_video` artifact.
- Media: `POST .../media/{aid}/relink/validate` returns old/new metadata + `matches`/`mismatches`; `POST .../media/{aid}/reveal` opens OS file manager; `MediaAssetOut` includes `fingerprint`.
- System: `GET/PUT /api/settings/app`, `GET /api/cache`, `POST /api/cache/clear` (`scope=all|thumbs|waveforms|proxies|analysis`), `GET /api/health/diagnostics`.
- Settings providers: `timeout_s`, `max_retries`, `supports_vision` exposed and editable.
- Timeline schema: clip `speed` (0.25-4x); track `solo`, `order`, `height`; title style `font`, `align`, `animation`; effects add `temperature`, `sharpen`; ops add `set_speed`; AI auto action `set_active_aspect`.

## Finish gap additions (2026-12-23)

- Aspect support: project `aspect`/`active_aspect` accept any valid `W:H` (1:1 and custom ratios included; presets `9:16`=1080x1920, `16:9`=1920x1080, `1:1`=1080x1080; custom keeps 1080px short edge, even dimensions up to 7680). `PlanDoc.aspect` accepts `W:H`; dimensions are derived server-side.
- Media library: `GET /api/media/library?project_id=&q=&codec=&resolution=&source=linked|copy&missing_only=&min_duration=&max_duration=&limit=&offset=` -> `{items:[{asset,project}], total, limit, offset, next_offset, facets:{codecs,resolutions,projects,missing,linked,copy}}`; `POST /api/media/availability/scan` -> `{scanned,missing,restored}`.
- Music link: `POST /api/projects/{id}/media/music/link` body `{source_path}` -> `201 {filename,file,managed_path,size_bytes,duration_s,linked:true}`; `GET /api/projects/{id}/music` includes linked rows with `linked`, `duration_s`, `source_path`, `missing`.
- Proxy controls: `POST /api/projects/{id}/media/{aid}/proxy/cancel` -> `{cancelled,status}`; `POST .../proxy/retry` -> proxy status.
- Render options for `timeline` jobs: optional `width`/`height` (even 240..7680), `fps` (24/25/30/50/60), `codec` (`h264`|`hevc`), `crf` (14..32), `audio_bitrate` (96/128/192/256), `output_filename` (bare `.mp4`); JobOut exposes `outputs` and `revision_id`.
- Render history: `GET /api/projects/{id}/render-history` -> `{project_id,renders:[{artifact_id,revision_id,created_at,path,job,qc,approval,exported,lifecycle}]}`.
- Artifact probe: `GET /api/artifacts/{id}/probe` -> container/codec/pix_fmt/width/height/fps/duration/bitrate/audio metadata.
- QC approval gate: approving an artifact with a matching failed/non-PASS or blocker-bearing QC report returns `409 qc_blocked`; QC normalized reports include `blockers`, `warnings`, `evidence`, `captions_qc`, plus deterministic inspection findings.
- Settings additions: `storage.cache_dir` (absolute path, dynamic cache root), applied `storage.proxy_policy`, `performance.{encoder,proxy_height,max_proxy_jobs,max_parallel_jobs}`; `advanced.{debug_mode,feature_flags}` exposed in diagnostics; provider `supports_vision` override accepted in `PUT /api/settings/providers/{id}`.
- Typed request models now cover edit-plan PUT (`{doc?, expected_revision?, actor?}` or raw doc), copy plan, artifact export, cache clear, app settings and media/music link/relink.
- Paired `.insv` metadata: probe entries include `audio_streams` and `insta360 {paired_insv, recording_prefix, requires_external_reframe}`; raw `.insv` import remains `415 raw_insv` with paired-file guidance.

## Accessibility + clip grouping additions (2026-12-24)

- Clip schema: every clip type accepts optional `group_id` (`<=64 chars`, `null` when ungrouped). Grouped clips move/trim/delete/ripple/split as a unit; split right-side clips get a new group id; duplicated clips get a fresh group id; pasted clips clear `group_id`.
- Edit operations: `{"op":"group_clips","clip_ids":[id,id,...]}` (2+ valid clips) assigns a new `group_id`; `{"op":"ungroup_clips","clip_ids":[...]}` or `{"op":"ungroup_clips","group_id":"grp_..."}` clears `group_id` for the full group. Both accepted by AI `edit_timeline` allowlist.
- UI: Ctrl/Cmd/Shift-click multi-select, Group / Ungroup toolbar buttons, context menu entries, Ctrl+G / Ctrl+Shift+G, grouped outline + `G` badge.
- Accessibility: ConfirmDialog traps Tab focus, closes on Escape, restores focus; errors use `role="alert"`, notices `role="status" aria-live="polite"`; automated axe-core coverage added for shell, Projects/modal, Media Library, Settings tabs and Timeline.

## Remediation additions (2026-12-24)

### Local request security
- All `/api/*` requests validate `Host`: loopback hosts only (`localhost`, `127.0.0.1`, `[::1]`; `testserver` only with `STUDIO_ALLOW_TEST_HOST=1`). Invalid -> `400 {"error":{"code":"bad_host",...}}`.
- Browser `Origin` must be same-origin with a valid local Host or an explicitly configured `STUDIO_CORS_ORIGINS` local origin; otherwise `403 bad_origin`. `Sec-Fetch-Site: cross-site` -> `403 cross_site_blocked`; cross-origin Referer on mutating methods -> `403 bad_referer`. Non-browser local/tool callbacks without Origin remain allowed. CORS remains enabled for configured local dev origins only.
- Responses include `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.

### Jobs
- Active-job race: job creation catches the partial unique index `IntegrityError`, rolls back, and returns `409 job_active` (never a raw 500). First edit-plan head/revision creation is also race-safe.
- New job type `analysis`: options `{"asset_id": optional string, "force": bool = false}`; stages `prepare`, `analysis`, `validate`; analyzes one/all project assets, reuses fresh cached analysis, cancellable/retryable through normal job endpoints, outputs `{"analyses":[{asset_id,path,filename,scenes,vision_used}]}` in `Job.outputs`. `refresh_analysis` AI action queues this job.

### Footage analysis (async)
- `GET /api/projects/{id}/media/{asset_id}/analysis`: if fresh cached analysis exists returns full analysis with `status:"ready"`, `analysis_pending:false`, `job_id:null`; otherwise queues an `analysis` job and returns pending shape `{asset_id,filename,status,job_id,analysis_pending:true,reason,keyframes:[],scenes:[],vision:{used:false,reason}}`. If another job is active, returns pending with `job_id:null` and an explanatory `reason` (does not block editing).
- `POST /api/projects/{id}/media/{asset_id}/analysis`: queues force-refresh analysis job, returns the same pending shape.
- `GET`/`POST` never run ffprobe/FFmpeg/vision synchronously inside the HTTP request. UI polls job status (progress/cancel/retry), and chat context reports cached analysis or active analysis job state without blocking.

### Chat pagination
- `GET /api/projects/{id}/chat?limit=60&before=<cursor>` -> `{messages:[...chronological...], has_more, older_cursor, next_cursor, limit}`. Default newest page (limit 1..200, default 60) instead of oldest 200; pass `older_cursor` as `before` to load older messages. Invalid cursor -> `400 bad_cursor`.
- Existing message fields preserved; adds `execution` summary when present.

### AI Director confirm-first execution journal
- Models/tables `chat_executions` (attempt, status, rollback_status, error, timestamps) and `chat_execution_actions` (action_index, action_type, action_json, status pending/running/succeeded/failed/skipped/rolled_back, result_json, error).
- `POST /api/chat/messages/{id}/execute` accepts messages in `proposed`, `partial` or `failed` (retry/recovery); `executing` -> `409 execution_in_progress`; `executed`/`dismissed` -> `409 already_handled`. All unresolved proposed actions are prevalidated first; invalid batch -> `409 invalid_actions` with no actions run (journal marked failed/skipped).
- Response `202`: `{message_id, status: "executed"|"partial"|"failed", jobs, results:[{type,ok,summary?,error?,result?,action_index?}], project_deleted, execution:{id,attempt,status,rollback_status,error,actions[]}, failure_index?, rollback_status?}`.
- On failure, batch stops; later actions in that attempt are journaled `skipped` and remain pending for retry. Completed actions are rolled back in reverse where safe (currently approval removal and dry-run publish job removal); irreversible actions report `not_possible`/`failed` transparently and remain applied. Retry skips already-applied actions and reruns failed/rolled-back/pending ones. Message status reflects partial/failed; UI shows completed/failed/pending/rolled_back states, rollback outcome and Retry/Dismiss controls.
- `POST /api/chat/messages/{id}/dismiss` now also accepts `partial`/`failed` messages to abandon recovery.

### Publishing terminal states
- `PublishJob.status` derived from per-platform results: all requested `published` -> `published`; at least one `published` + one `failed` -> `partially_published`; all `failed` -> `failed`; accepted/pending or mixed unknown -> `submitted`; explicit `scheduled`/`cancelled`/`dry_run` preserved. Webhook acceptance is never reported as published.
- `POST /api/publish/callback`: validates secret/platform/state; duplicate callbacks idempotent; `published` platform state cannot be downgraded by late/out-of-order `failed` callback (`ignored:true`); a failed result may be upgraded to published if a later callback confirms it. Response adds `status` (derived overall) and `ignored`.
- `POST /api/publish-jobs/{id}/cancel` also marks pending/submitted platform results `cancelled`.

### Frontend API reliability
- `api.ts` normalizes errors to `ApiError {status, code, message, kind: http|network|timeout|aborted|parse}`; parses standard error envelope and safe fallbacks for non-JSON/404/403/5xx; `api.jobLog` checks `response.ok` and throws instead of returning error JSON as log text; empty 200 log returns `{text:"",size:0}`. Upload/network failures normalized. Shared request helper preserves success/204/JSON behavior.

### Test-run cleanup
- `backend/scripts/clean_test_run.py` / `scripts/clean-test-run.ps1`: dry-run manifest by default; `--delete` / `-Delete` removes only 8-hex session folders directly under `backend/data/test-run`; `--keep-latest` / `-KeepLatest`; refuses any root not named `test-run`; never touches projects, originals, DB, logs, or export folders. Pytest session teardown auto-removes its own session dir unless `STUDIO_KEEP_TEST_RUN=1`.
