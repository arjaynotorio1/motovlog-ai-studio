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

## Media

### `POST /api/projects/{project_id}/media`
M1 (as built): JSON `{ "source_path": "D:/footage/ride.mp4" }` — server-side copy into `INPUT/` (the file is copied, never moved; the original stays untouched). Multipart upload is deferred to a later M1 revision.
→ `201` with `MediaAsset`:
```json
{ "id": "…", "filename": "ride.mp4", "managed_path": "E:/Reels/losbanos-night/INPUT/ride.mp4",
  "size_bytes": 123456789, "probe": { "duration_s": 492.4, "width": 3384, "height": 1440,
  "fps": 30.0, "codec": "h264", "has_audio": true, "warnings": ["letterboxed …"] } }
```
Probe data comes from running `probe_media.py` after ingest. `415` on unsupported type. Video/audio extensions whitelist mirrors the suite's `VIDEO_EXTS`/`AUDIO_EXTS`; raw `.insv` is rejected with an explanatory message (suite rule: reframe in Insta360 Studio first).

### `GET /api/projects/{project_id}/media`
→ `{ "assets": [MediaAsset…] }`

## Jobs

### `POST /api/projects/{project_id}/jobs`
Create a production job. M1 supports exactly one `job_type`:
```json
{ "job_type": "fast_reel",
  "options": { "duration_s": 45, "pace": "fast", "reframe": "fit",
               "music_mode": "none|licensed|commercial",
               "music_path": "D:/music/track.mp3", "preset": null,
               "platform": "instagram_reels" } }
```
Validation: `pace ∈ {slow, medium, fast}`; `music_mode=none` forbids `music_path`; licensed/commercial map to `run_fast.py` flags per the suite's music rule; `409` if the project already has a queued/running job (one writer per project dir).
→ `202` with:
```json
{ "id": "…", "project_id": "…", "job_type": "fast_reel", "status": "queued",
  "created_at": "…", "stages": [] }
```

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

## Artifacts and preview

### `GET /api/projects/{project_id}/artifacts`
```json
{ "artifacts": [ { "id": "…", "type": "final_video", "path": "E:/Reels/…/FINAL/instagram_reels/mixed.mp4",
                   "job_id": "…", "created_at": "…", "validation": "passed" } ] }
```
M1 artifact types: `fast_run_report` (REPORTS/fast-run.json), `final_video` (FINAL/<platform>/*.mp4), `probe_report`, `preview` when produced.

### `GET /api/artifacts/{artifact_id}/preview`
Streams the artifact with `Content-Type` inferred; **only** for artifacts inside a registered project directory and of a media type. Range requests supported so `<video>` can seek. `404` otherwise.

## Explicitly out of scope for M1

`/api/settings/providers`, `/api/artifacts/{id}/approve`, publish/schedule endpoints, chat endpoints. They are defined in later milestones and must not be stubbed into M1.
