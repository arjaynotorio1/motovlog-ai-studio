# Changelog

## 2026-12-24 - Engineering remediation: reliability, security, frontend robustness, publishing lifecycle, test hygiene

**Backend reliability**
- AI Director confirm-first execution moved to durable journal (`chat_executions`, `chat_execution_actions`, migration `e5f6a7b8c9d0`): whole-batch prevalidation, per-action states, retry skipping completed actions, safe compensating rollback (approval/dry-run publish job) with truthful `rollback_status`, partial/failed message status, structured response, no duplicate completed actions. `dismiss` accepts partial/failed.
- Job creation race: `_create_job_internal` catches active-job partial-unique `IntegrityError`, rolls back and returns `409 job_active`; edit-plan head/revision first-hit creation race also handled (IntegrityError fallback).
- Background `analysis` job type (`prepare`/`analysis`/`validate`) with cache reuse, progress, cancellation (`detect_scene_cuts` cancel-aware), outputs; async media analysis endpoints return pending/job_id; LeftPanel polls with progress/cancel/retry; chat context no longer runs analysis inline.
- Worker shutdown joins threads; job outputs/stage validation unchanged. `refresh_analysis` AI action queues analysis job.

**Security & operations**
- `/api/*` local request guard: loopback Host validation, same-origin/configured local Origin validation, `Sec-Fetch-Site` cross-site rejection, mutating Referer check, security headers; tests for legitimate/malicious origins/hosts. CORS alone no longer the defense.
- `security.is_within` normalized containment used by `helpers.is_inside`; boundary+junction/linked-original protection tests.
- OAuth client secret JSON moved from `external_docs/` to `%USERPROFILE%\.motovlog-production-suite\oauth\`; global `client_secret_*.json` ignore; setup notes updated without exposing secret.
- `scripts/stop-studio.ps1` rewritten to use pidfile/signature/ancestry ownership verification, active-job confirmation/`-Force`, listener confirmation, meaningful exit codes; foreign listener safety tested.

**Frontend**
- Chat history pagination: newest page default, stable cursor, chronological response, `has_more`/`older_cursor`; DirectorPanel ?Load older messages? preserves existing messages; >200-message test.
- `api.jobLog` checks HTTP status/parses error envelope; shared request helper normalizes `ApiError` kinds (http/network/timeout/aborted/parse) and safe fallbacks; tests for success/empty/403/404/500/malformed/network/abort.
- DirectorPanel shows execution progress, success/failed/pending/rolled_back actions, rollback status, Retry remaining/Dismiss recovery controls; analysis UI shows queued/running/cancel/retry; added `AppSettings` and `PublishStatus` typings (incremental strictness; global strict-mode cleanup remains future work).
- PublishingPanel/PublishingPage badge/status handling for published/partially_published/failed/submitted and explicit separation of local export vs external publishing.

**Publishing lifecycle**
- `PublishJob.status` derived from per-platform results; callbacks idempotent/order-safe, never downgrade `published`; cancel marks pending results cancelled. Tests cover partial, all-failed, out-of-order, duplicate downgrade prevention, recovery to published.

**Test infrastructure**
- Pytest session root shared safely via env; session finish disposes engine and removes its own disposable test-run dir unless `STUDIO_KEEP_TEST_RUN=1`.
- `app/test_cleanup.py`, `backend/scripts/clean_test_run.py`, `scripts/clean-test-run.ps1`: dry-run manifest by default; scoped delete only 8-hex dirs under a `test-run` root; safety tests prove projects/originals/DB/logs/exports untouched. Historical 28.88 GB test-run data left for reviewed cleanup.
- New `backend/tests/test_remediation.py` (18 tests): execution journal failure/rollback/retry/precheck/duplicate, job concurrency+IntegrityError, chat pagination, analysis job/cancel/refresh, local security, fs boundaries/cleanup, publishing terminal states, source fingerprint protection.
- Frontend new `tests/api.test.ts` (8 tests) + existing suites -> **19 tests** across 5 files.
- Full regression: backend **126 passed** (`pytest backend/tests -q`, 305.95s, no failures); frontend build clean; `npm test` **19 passed**; platform lifecycle suite **35/35 passed** (304s); live platform smoke passed (health/SPA, security 403/400/200 checks, background analysis job complete, chat pagination shape, custom 360x450 24fps timeline render with revision-bound artifact/probe, scratch cleanup with linked original untouched); copied production DB migration check `d4e5f6a7b8c9 -> e5f6a7b8c9d0` -> integrity `ok`, FK violations `0`, new execution tables present.

## 2026-12-24 - Finish remaining R005 accessibility + R050 arbitrary multi-clip grouping

**R050 ? arbitrary multi-clip grouping**
- Timeline model/API: `ClipBase.group_id` persisted in `PlanDoc` revisions; Python ops `group_clips` / `ungroup_clips` (CLI/AI allowlist + prompt updated); delete/duplicate/ripple/split/paste semantics handle custom groups safely.
- Timeline UI: Ctrl/Cmd/Shift-click multi-select, Group/Ungroup toolbar buttons, context-menu actions, Ctrl+G / Ctrl+Shift+G shortcuts, grouped clip outline + `G` badge. Grouped clips move/trim/delete/ripple/split together; split assigns a fresh group id to right-side clips; duplicate clones a new group; paste clears group membership.
- Tests: backend grouping ops + API persistence + AI schema validation; frontend interaction test (Ctrl-click, Group, Ungroup) plus `linkedClips` group awareness.

**R005 ? control states, confirmations, keyboard + automated a11y audit**
- ConfirmDialog: keyboard focus trap (Tab/Shift+Tab), Escape close, focus restore to trigger on close, initial focus management, `role="alert"` for errors. Global page error messages use `role="alert"`; notices use `role="status" aria-live="polite"`.
- Automated `axe-core` audit suite (Vitest + jsdom) covering AppShell navigation, Projects page + New Project modal, Media Library, all Settings tabs and Timeline toolbar/clip controls. Added `axe-core` dev dependency.

**Verification**
- Backend: `pytest backend/tests -q` -> **108 passed**.
- Frontend: `npm run build` clean; `npm test` -> **11 passed** (4 files: UI, design tokens/contrast, a11y axe audit, clip grouping).
- Gap audit: **116 Have ? 1 Partial ? 0 Missing (99.6% weighted)**; only R081 (external Insta360 raw `.insv` 360 reframing / render-time audio stream choice) remains Partial intentionally.

## 2026-12-23 - Finish gap pass: spec closure, pagination/virtualization, render settings, QC gate, tests

**Media + library**
- New paginated server-side library `GET /api/media/library` with search/project/codec/resolution/source/missing/duration filters, facets, `limit/offset/total`, and availability scan `POST /api/media/availability/scan`; UI loads 24-item pages with Load more, server-side filters and periodic availability refresh.
- Music direct-reference: `POST /api/projects/{id}/media/music/link` registers an existing audio file in place (`MusicAsset` table, no copy, no mandatory AUDIO/music folder); list/stream/waveform/edit validation/renderer/AI context resolve linked music; Audio tab has Link Music File UI and linked/missing status.
- Missing media remains visible with path/offline state; periodic availability scan + editor polling update status; paired Insta360 `.insv` files are detected as metadata with explicit external reframe guidance (raw `.insv` still rejected).
- Editor Media tab now has an inline source-preview player; proxy preparation can be cancelled and retried from preview overlay (`POST .../proxy/cancel|retry`).

**Editor / timeline / preview**
- New Project modal with 1:1 and custom W:H aspect ratios (`aspect_resolution`), output dimensions derived for any valid ratio; plan/copy/render/AI tool validations updated.
- Timeline viewport virtualization renders only visible clips/ticks; edge-aligned/between-adjacent fade transitions (`Transition.alignment`); effects now include temperature, sharpen, centered crop and stabilization (renderer + UI; preview approximations).
- Preview 100% view toggle, fade transition preview, improved quality/effect preview; saved editor defaults applied (aspect/FPS, zoom, snap, track height, title defaults, preview quality).
- Autosave preference honored: when disabled edits stay unsaved with clickable Save/unsaved state; render/undo/redo flush pending save. General theme/accent/startup behavior wired in AppShell + CSS variants.

**Render settings, history, QC, review**
- Timeline render job options: 1080p/4K/custom even width/height, FPS 24/25/30/50/60, H.264/HEVC, CRF 14-32, audio bitrate 96-256, safe output filename; renderer/runner honor settings and expose outputs; Render settings modal in editor.
- Unified render history `GET /api/projects/{id}/render-history` + Production jobs page history table across revisions/jobs/QC/approval/export.
- QC normalized report adds blockers/warnings/evidence, deterministic inspect_render scene-cut/duplicate-frame checks and captions_qc status; `/api/artifacts/{id}/probe` metadata shown on Review with fullscreen/snapshot controls.
- QC gate before Approve: Review disables approval until PASS with no blockers; approval API rejects failed/blocked QC reports (`409 qc_blocked`).
- Render failure bar adds Open Media/Relink, Job log/history and Encoder/proxy settings links; relink warms derivatives eagerly and editor relink modal shows old vs new compare.

**Settings / providers / system**
- Proxy policy/height/encoder/max_proxy_jobs applied to media cache; editable dynamic cache root; max_parallel_jobs sizes render worker pool (restart); diagnostics report GPU/providers/errors/migration/feature flags.
- Provider retry loop honors max_retries; per-provider supports_vision override enforced by footage analysis/inspect; feature-flag toggles + debug mode in Advanced persisted and exposed in diagnostics.
- Typed Pydantic request bodies for edit-plan/copy/export/cache clear/app settings/media/music link; migration `d4e5f6a7b8c9` adds `music_assets`, `jobs.outputs_json`, `provider_configs.supports_vision`.

**Tests / verification**
- `backend/tests/test_finish_gap.py` (7 tests): aspect math/custom project, linked music, paginated/filter library + availability scan, paired `.insv` guidance, custom render settings + probe + render history + deterministic golden frame, effects/transitions/find_pauses/create_montage, QC normalization/gate/provider vision/cache dir validation.
- `backend/tests/test_migrations.py`: Alembic upgrade head + downgrade base against temp DB.
- Frontend Vitest (jsdom): startup/theme, New Project modal defaults + custom aspect submit, paginated library filters/Load more, design token/WCAG contrast QA (5 tests).
- Full verification: `pytest backend/tests -q` -> **107 passed**; `npm run build` clean; `npm test` -> **5 passed**.
- Platform lifecycle (`scripts/test-platform.ps1`, updated T5 to use a timeline render for linked media): **35 passed / 0 failed** - cold start, repeat-start idempotence, publishing enable/disable + secret redaction, foreign port conflict safety, active-render stop refusal + completion, graceful/repeated stop, restart recovery, data preservation, SQLite integrity, credential key retained.
- Live platform smoke on the running server: SPA/JS 200, custom 4:5 project, linked music, custom 360x450 24fps timeline render, artifact probe, render history, paginated media library, diagnostics (alembic `d4e5f6a7b8c9`), availability scan, clean project delete with linked original untouched.


## 2026-12-23 - Spec completion pass: project lifecycle, editor shell, timeline tools, review/export, settings/cache/health, concurrency + SSE

**Project + Home + Projects**
- New project options: aspect (9:16/16:9), FPS (24/25/30/50/60), optional project-data destination, optional starter media linked in place.
- Project API: `PATCH /api/projects/{id}` (rename/platform/duration/active aspect/settings), `POST .../archive`, `POST .../restore`, `POST .../duplicate` (clones asset references and edit revisions without copying originals; rewrites timeline asset ids). New columns `archived_at`, `settings_json`, `active_aspect`; ProjectOut exposes them.
- Home status strip now includes active AI provider/model and links to Settings/Renders/Publishing; stat cards link to filtered Projects views; empty state offers New Project and New Project & Link Footage.
- Projects: canonical states (Draft, In Progress, For Review, Changes Requested, Approved, Exported, Archived, with dynamic bundle-derived state), Newest-created sort, per-card/list actions Rename, Duplicate, Archive/Restore, Delete.

**Editor shell + preview + timeline**
- Resizable left/right panels with persisted widths and drag splitters; collapsible AI Director panel; project menu (Rename, Project settings, Duplicate project, Close); project settings modal; model name shown in Director header.
- New project-wide settings/cache features and UI.
- PreviewStage: start/end buttons, frame-step, speed selector 0.5-2x, mute toggle, snapshot PNG, safe-margins/center guides toggle, 100% zoom label in timeline, track solo/mute logic; proxies respect real speed.
- Timeline: clip context menu (Copy, Paste, Duplicate, Split, Delete/lift, Ripple delete, Detach/Link audio, Speed, Volume, Add effect/Transform, Add transition, Properties), copy/paste clipboard + ripple delete + detach/link + speed + volume handlers, snapping toggle, zoom percentage, track controls lock/solo/rename/reorder/height, track height/order fields.
- Timeline model/renderer: clip `speed` (0.25-4x) with renderer trim/setpts/atempo and preview scaling; track `solo`, `order`, `height`; Python ops `set_speed`, extended `set_track`; title style `font`, `align`, `animation`; new deterministic effects `temperature` and `sharpen`; reset-all-effects.
- Title presets (Basic, Lower third, Intro, Outro) + font/serif/mono, alignment, animation (fade/none); Audio tab music audition play/stop + selected-music volume/fade-in/fade-out controls; media tile metadata line + richer details.
- Expected-revision concurrency: `PUT edit-plan` accepts `{doc, expected_revision}` and returns `409 revision_conflict`; UI reloads latest revision on conflict. Revisions store `parent_revision`, `actor`, `ops_json`; service/AI save populate them; AI edit_timeline accepts optional `expected_revision` and returns structured completed/failed ops + duration/clip/track counts.
- Jobs: `revision_id`/`progress` columns; timeline jobs record revision; runner updates progress through stages; JobOut includes them; new SSE endpoint `GET /api/projects/{id}/events/stream` with polling fallback used by editor render progress. Render bar adds Cancel/Retry and progress %.

**AI Director + review/export + media**
- AI actions: `set_active_aspect` (switch active variant); prompt updated for set_speed/temperature/sharpen/set_track fields/expected_revision; action card summary includes duration/clip count; remove-media summary distinguishes linked vs uploaded.
- Review & Export: lifecycle status labels (Queued/Rendering/QC/Ready for Review/Changes Requested/Approved/Exported), explicit confirmation dialog for Approve & Export, approval stores `revision_id`/`actor`, revision shown; QC issues split into Blockers vs Warnings; rejected items deep-link to editor with review notes preloaded into the Director composer; export-to-folder flow (`POST .../artifacts/{id}/export`) validates approval + unchanged size, copies file, registers `exported_video` with source artifact/revision, shows Exported state.
- Media Library page overhaul: real thumbnails, codec/resolution/fps/audio/size/date metadata, filters by project/codec/missing/min-max duration, details modal with full stream/probe/path/cache info and add-to-another-project, Relink with validation comparison (old vs new metadata, mismatch reasons, confirm only on match), Reveal source, Remove reference/Delete copy with safe dialog; missing/offline badges and paths.
- Relink validation endpoint `POST .../media/{aid}/relink/validate` returning side-by-side old/new metadata + mismatches; `POST .../reveal` opens the OS file manager at the original. Media import records `fingerprint` (size+mtime stamp); render validation rejects changed/missing source; cache keys remain source-based.

**Settings + health + system**
- App settings JSON (`GET/PUT /api/settings/app`) persisted to data dir; new Settings tabs: Editor Defaults, Storage & Cache, Performance, Camera & Media; General gains editable preferences (theme/accent/autosave/startup/project-data folder/confirm-destructive). Provider settings gain timeout/max-retries fields and vision-capability chip (chat passes provider timeout).
- Cache management: `GET /api/cache` stats (thumbs/waveforms/proxies/analysis, disk free), `POST /api/cache/clear` scoped clearing.
- Health diagnostics: `GET /api/health/diagnostics` with GPU/NVENC/hwaccel checks, providers/vision, recent job errors, cache usage, alembic version, app settings, feature flags; HealthPage shows GPU/diagnostics and exports JSON; Advanced adds API diagnostics/settings JSON links.
- Design tokens aligned to spec (#0D1018 canvas, #171B27 panels, #2B3142 borders).

**Tests**
- New `backend/tests/test_completion.py` (7 tests): project options/rename/archive/duplicate, expected-revision 409 + revision metadata, relink validation compare, app settings/cache/diagnostics, approval revision/export, provider tuning fields, speed/track ops.
- Full regression: `pytest backend/tests -q` -> **99 passed** (1 Starlette deprecation warning, 288.2s). Frontend `npm run build` clean.
## 2026-12-23 - Direct original media references (no copies), relink + missing media, aspect final names

**Storage architecture**
- `POST /api/projects/{id}/media` ("Link Local File" / Add by Path) now registers the existing original video in place: validates the absolute path + extension, probes it directly with ffprobe (`backend/app/media_probe.py`), stores the absolute path/metadata in SQLite and returns `storage_mode="linked"`, `linked=true`. It never copies, moves, renames or modifies the original and creates no project `INPUT/` folder. Multiple projects can link the same original.
- New projects only keep project data/output folders (`PROJECT.json`, `ANALYSIS`, `EDIT`, `REPORTS`, `FINAL`, plus `events.jsonl`); template `INPUT`, `AUDIO`, `REFERENCES`, `BRIEF`, `COLOR`, `PREVIEW`, `QC`, `REVISIONS`, `status` folders are pruned and optional ones are created only when used. Existing projects are untouched.
- Browser upload (`/media/upload`) remains an optional alternative: it stores an uploaded copy in project `INPUT/` with `storage_mode="copy"`.
- New `MediaAsset.storage_mode` (`linked` / `copy`, default `copy` for existing rows) and `missing_since`, migration `9c4e2f1a7b10`. Asset output adds `storage_mode`, `linked`, `missing`, `original_path`.
- Thumbnails, waveforms and preview proxies are cached by source-location hash + size/mtime stamp + processing settings, so projects sharing the same original reuse derivatives. Analysis cache meta now includes the source path.
- All media endpoints resolve the registered original path directly (no `INPUT/` containment requirement): thumb, waveform, stream, analysis, contact sheet, proxy. FFmpeg timeline rendering and the fast path resolve originals from the DB/cache; timeline renderer never reads the preview proxy.
- `FINAL/` now keeps aspect-specific outputs side by side: `FINAL/Vertical_9x16.mp4` and `FINAL/Landscape_16x9.mp4` (rendering one no longer overwrites the other).

**Missing media + relink**
- `GET /media` marks missing originals (`missing: true`, sets `missing_since`), keeps showing the registered location, and the Media panel shows an "Original missing" card with the registered path and a **Relink Media** action.
- New `POST /api/projects/{id}/media/{asset_id}/relink` body `{source_path}` validates the new file (exists, absolute, allowed video, real ffprobe video, duration/resolution match -> `409 relink_mismatch`; `400 source_missing/source_not_absolute`; `415 invalid_media/unsupported_type`; `409 job_active`), updates the path/metadata while keeping the asset id and timeline references, warms the proxy and clears missing state. Preview blocks playback and shows "Original media is missing" until relinked.
- Removing a linked asset only deletes the DB row/timeline clips (`original_kept=true`) and never touches the original; uploaded copies still delete their project copy. Deleting a project folder (`delete_files=true`) returns `409 linked_media_protected` if any linked original lives inside that folder.
- UI distinguishes **Upload Video** vs **Link Local File**, shows `LINKED` / `UPLOAD` badges, paths in tooltips, linked-safe delete dialogs, and a relink path modal.
- Fast Reel (`fast_reel` job) remains the legacy browser-upload path (requires project-local copies; linked-only projects get `409 linked_media_only` explaining to use timeline Render). AI Director context marks linked/copy/missing media; no filesystem paths are accepted from the model.

**Verified**
- Full regression: `pytest backend/tests -q` -> **92 passed** (1 Starlette deprecation warning, 281.7s). Frontend `npm run build` clean.

## 2026-12-22 - AI Director v2: tool-using agent (logs, QC, renders, full action set)

**Fixed**
- Prose-wrapped model replies no longer drop actions: `_parse_model_output` recovers the JSON contract from leading/trailing prose, ```json fences, `<think >` blocks, duplicated concatenated objects and truncation; `clients._extract_reply` joins OpenAI content blocks; `json_mode` (`response_format: json_object`) is sent to OpenAI-compatible providers with automatic fallback if rejected; a first-step format-repair retry re-asks once for the JSON object; plain-text final answers after a tool step are accepted without a false "not valid JSON" warning.
- Real incident fixed: "Tighten the edit to 30 seconds" on the 199.6s project had been dropped by the old strict parser; the project edit-plan is now at revision 2 with the video + linked camera audio trimmed to 0-30s and a fresh 30s 9:16 timeline render (job 2e134aef, 1080x1920, 30.00s).

**Added**
- Agent loop in `POST /api/projects/{id}/chat` (up to 6 steps): read tools run automatically and feed a `TOOL RESULT` back to the model; auto actions execute and can be chained (trim -> render -> get_job -> reply); confirm-first actions stop and wait for the "Run this" click. One assistant message stores the final reply, action results and `tool_trail`.
- Read tools (`backend/app/agent/tools.py`): get_project_state, get_jobs, get_job, get_job_log (project-scoped, tail capped 32 KB, key-redacted), get_app_logs (project events.jsonl tail, REPORTS json, recent uvicorn/n8n log tails), get_qc_report, get_render_report, get_artifacts, get_publish_jobs, get_health, get_timeline, get_analysis, inspect_render.
- `inspect_render` (`backend/app/agent/inspect.py`): samples frames of the latest final artifact (cached thumbs), scene-cut detection, perceptual dHash near-duplicate frame pairs, and a vision-model review (JSON summary/repeated/issues/scenes); cached per artifact stamp. When the provider does not return valid vision JSON the result says vision unavailable and still returns structural findings.
- Auto actions: existing edit_timeline/create_fast_job/qc_check plus render_timeline (aspect/platform), undo_timeline, redo_timeline, copy_aspect, cancel_job, retry_job, refresh_analysis, generate_caption. create_fast_job and qc_check now run directly when requested.
- Confirm-first actions: approve_artifact, reject_artifact, publish (ALWAYS forced to dry_run; requested now/schedule converted with a warning; no n8n call), retry_publish, cancel_publish, delete_media (also strips the asset's clips from timeline revisions), delete_project (delete_files optional, default false). `POST /chat/messages/{id}/execute` runs them through the same dispatcher and returns `results`/`jobs`/`project_deleted`.
- Richer Director context: job ids/status/current stage/log availability, latest final artifact + approval state, latest QC scores, recent publish jobs, "publishing disabled - dry-run only" rule. New prompt lists every capability and tells the model to call tools instead of refusing.
- Frontend Director panel: tool-trail lines ("Read job log ...", "Inspected final_video ..."), multiple action cards per message (executed/failed/proposed badges, job ids, revisions, caption box), confirm block with Run this/Dismiss, updated suggested commands; editor reloads timeline/jobs when the Director acts and navigates home when the project is deleted.

**Verified**
- `pytest backend/tests -q` -> **85 passed** (new `test_chat_agent.py`: parser recovery, repair retry, plain-text final after tool, live job/log tools + project scoping, trim->render chain + undo, confirm-first dry-run publish/approve/delete_media/delete_project, precheck error round-trip, inspect_render vision+duplicate+cache; updated `test_m4.py`).
- Live on the running app with the real Z.ai GLM provider: job-log summary for job 5487efd5; 30s trim applied as revision 2 (video + camera audio 0-30s); render_timeline queued -> job 2e134aef succeeded in 8.1s -> final 30.00s 1080x1920; inspect_render structural check (0 duplicate pairs, 0 cuts; vision unavailable from GLM) flagged the older QC report; scratch project one-shot trim+render, caption, confirm-first approve, dry-run publish (mode dry_run, state dry_run, no n8n), delete_media (timeline clip stripped), delete_project with files removed; browser check confirmed tool trails + action cards render and a composer message returned real QC scores/defects (overall 93, visual 71) while noting the QC was for the older mixed.mp4.


## 2026-12-22 - NLE editor, footage understanding, autonomous AI Director

**Added**
- Track-based multitrack editor (schema v1) per aspect version (9:16 / 16:9 independent): tracks video/overlay/title/audio_camera/audio_music, clips media/audio/title/music, per-clip effects (brightness, contrast, saturation, grayscale, blur, vignette), fade transitions, per-version framing (fill/fit, zoom, offsets). Stored in `edit_plan_*` tables (migration `17b607b04012`), revision history with server-side undo/redo/copy-aspect.
- Deterministic FFmpeg timeline renderer and `timeline` job (stages prepare/render/validate; options `{platform, aspect?}`): multi-track compositing, titles, audio mix with ducking/sidechain, fade in/out, effects, framing; output `EDIT/timeline/vNNN/cut.mp4` + `FINAL/<platform>/timeline.mp4`; registers `final_video`/`master_mix` artifacts; approval/publish flow unchanged.
- Media cache endpoints: thumbnails (`thumb?t=`), waveforms, range stream, 480p preview proxy, music list/stream/waveform, contact sheet; cached under `backend/data/cache`.
- Footage understanding: keyframes, contact sheet, scene cuts, optional vision summary via provider image input; cached per asset; surfaced in the Media panel and in the Director context (with explicit "vision unavailable" state when no image-capable provider).
- Autonomous AI Director: `edit_timeline` action with validated operations applied immediately as one `source=ai` revision (summary + Undo shown in chat); follow-ups see the updated timeline; invalid ops produce warnings; `create_fast_job`/`qc_check` proposals unchanged. Ops engine in `backend/app/editor/ops.py`.
- Music security: `music_file` (bare filename in project `AUDIO/music/`) replaces `music_path` in job options, timeline clips, chat prompt and UI; path-like values rejected.
- Frontend editor overhaul (mockup-style): top bar (project breadcrumb, undo/redo, save state, 16:9/9:16 versions, Render + live job/stage status, link to Review & Export); Media panel (upload/path import, search, thumbnails, drag-to-timeline, add at playhead, analysis panel); Audio panel (upload, waveform preview, drag/add); Titles/Transitions/Effects panels; synchronized preview player (proxies with stream fallback, titles as overlays, camera/music audio with ducking, master volume, transport, framing popover, fullscreen); interactive timeline (drag/move/reorder, edge trim, split, duplicate, delete, snapping with guide, collision resolution, linked A/V clips, cross-track move to overlay, track hide/mute/volume/duck/add/remove, zoom/fit, filmstrips, waveforms, ruler/playhead, keyboard shortcuts); Director panel (applied-change checklists, Undo on the latest AI revision, warnings, suggested commands, provider selector).
- Backend tests: `test_media_ext.py` (3), `test_editor.py` (6 including multi-track render E2E both aspects + explicit-aspect render), `test_director_editor.py` (4: vision analysis, autonomous edit_timeline apply/undo, invalid-op warnings persisted, music filename flow), update of existing music tests.
- Live browser E2E (headless Chrome CDP, two suites) and a live Director test with the configured Z.ai GLM provider; benchmark recorded in `EDITOR_ARCHITECTURE.md` section 8.

**Verified**
- `pytest backend/tests -q` -> **77 passed**.
- `npm run build` -> clean (`tsc -b` + vite).
- Browser E2E #1: title add/edit/drag/trim, effects, fade, split at playhead with linked audio, undo/redo, music add, media drag to overlay lane, aspect independence, timeline render 1080x1920 / 26 s succeeded with artifacts.
- Browser E2E #2: Space play/pause, move with collision resolution, linked trims (left in_s / right), cross-track move to overlay, toolbar/keyboard delete, Ctrl+Z / Ctrl+Shift+Z.
- Live Director: trim + title + music request applied as revision 2 with a follow-up question.

**Measured on RTX 3060 Ti 8 GB / i7-10700F / 32 GB RAM** (1080p30 15 s source): cached thumb 5.2 ms, waveform 5.4 ms, proxy generation 0.99 s (0.066x realtime), proxy 256 KB range 5.8 ms, source range 4.1 ms, timeline render 15 s output in 3.33 s (0.22x realtime).

## 2026-12-22 — Delete support: projects (optional folder removal) and media clips

**Added**
- `DELETE /api/projects/{id}?delete_files=true|false` — removes the project (DB rows cascade: media, jobs, stages, artifacts, approvals, chat, publish jobs/results; job logs removed). `409 job_active` while a job runs. With `delete_files=true` the project folder is removed only after confirming it is strictly inside the configured projects root (`409 unsafe_path` otherwise; `409 file_locked` leaves the project intact). Default `false` keeps files.
- `DELETE /api/projects/{id}/media/{asset_id}` — removes one imported clip from `INPUT/` + its row + rescan (suite source manifest stays consistent); originals outside the project untouched; blocked while a job is active.
- UI: `ConfirmDialog` modal; delete `×` on project cards + Delete in list view; delete-project button in the editor top bar; hover `×` on editor Media clip tiles; checkbox "Also delete the project folder on disk" (checked by default) with the exact folder path shown.

**Verified**
- `pytest backend/tests` → **63 passed** (9 new delete tests: both folder modes, cascade counts, active-job guard, unsafe-path refusal, 404s, media file+row removal, rescan check).
- Live scratch run: delete-with-files removed folder; DB-only kept it; clip delete removed the INPUT copy and kept the source; real project folders untouched.
- `npm run build` → clean; Projects screenshot shows the delete controls.

## 2026-12-22 — Fix: render failing on locked FINAL file; chat messages disappearing; Director context gaps

**Symptoms reported:** every fast_reel render on `test02-22-12-2026` failed; sent chat messages vanished; the Director could not see the job errors or the uploaded music.

**Root causes + fixes**
- **Render `PermissionError [WinError 32]` on `FINAL\instagram_reels\mixed.mp4`** — the suite's `link_or_copy` unlinks the old final before relinking; the editor/review preview streams that same file and Python's plain `open()` on Windows lacks `FILE_SHARE_DELETE`, so the unlink was refused while a preview was loaded. Fixed in `routes_artifacts._open_shared` (CreateFileW with READ/WRITE/DELETE sharing on Windows) and the editor now unloads the preview `<video>` before starting/retrying a render and reloads it when the job ends.
- **Chat messages vanished after sending** — `ChatPanel` removed the optimistic user bubble once the reply arrived (the message only reappeared after a page reload). Now the user bubble stays; failed sends stay visible marked "Not delivered".
- **Director didn't know what was happening** — `_project_context` now includes the real failed-job error line (e.g. the PermissionError) and the project's uploaded music files from `AUDIO/music/` (absolute paths usable as `music_path`); the system prompt now tells the Director to use them and to explain real job errors. Also renamed the prompt identity to AI-VID Production Suite.

**Verified**
- Live repro: held an open preview stream on the latest final while running the user's exact job (30s, fast, licensed music with the uploaded track) → **succeeded** (probe/fast_run/validate); new FINAL is exactly 30.000s.
- `pytest backend/tests` → **54 passed**; `npm run build` → clean.

## 2026-12-22 — Simplified UI: Filmora-style editor + persistent AI Director chat

Following `external_docs/AI-VID-Simplified-UI-Reference-Pack` (implementation guide + editor & overview mockups).

**Navigation simplified to five sections** (icon rail, `components/AppShell.tsx`): Home (`/overview`), Projects (`/`), Media (`/footage`), Review & Export (`/approvals`), Settings (`/settings`). The old secondary pages (Production jobs, Agent Activity, Agent Logs, Publishing, Timelines, Assets/Templates, System Health) remain fully available under **Settings → Advanced** — nothing deleted.

**Editor rebuild (`pages/ProjectPage.tsx`, `components/DirectorChat.tsx`, `components/TimelinePreview.tsx`)**
- Top bar: `Projects › {project} › state`, real **Synced** status (all actions persist immediately — no fake Save/undo), 16:9 / 9:16 preview-frame toggle, **Export** → Review & Export for this project.
- Left panel with tabs: **Media** (import file/path, search, real clip tiles with probe metadata, selected-clip info), **Audio** (music mode + upload/path), **Titles / Transitions / Effects** → truthful "not available in this build".
- Center: large preview of the latest final render; **Render preview** strip (length, pace, music summary, Run/Cancel, live stage pills); **Timeline preview** — read-only labelled prototype: ruler + V1 video clip blocks + A1 natural audio, proportional to real clip durations; explicit note that trimming/sequencing/titles/effects are not implemented.
- Collapsible **Advanced details** drawer: job history (cancel/retry/log), artifacts, approval record, live log (View log in chat opens it).
- Persistent right **AI Director** panel: real chat via existing API, provider selector, Online/Offline from configured provider state, suggested command chips (prefill composer only), collapsed "Production details" (current task + stages + log, review gate, planned specialists labelled) — no specialist/log clutter in the main chat.

**Review & Export (`pages/ApprovalsPage.tsx`)**: review list with real preview thumbs, selected preview, review notes, Request Changes / Approve & Export (existing approval API), compact **Validation checklist** from real QC report (scores + issues; Run QC check when none yet), real export options (format MP4 H.264, resolution/aspect/runtime from loaded video metadata) and the existing **PublishPanel** (dry-run/publish/schedule + caption draft) moved here from the editor.

**Home / Projects / Media / Settings**: Home restyled (Production Overview stats from real bundles + active jobs, recent projects with real previews, + New Project); Projects opens create panel via `/?new=1`; Media has All/Video/Audio/Image tabs + search (only video assets exist as media records — Audio/Image show truthful empty states); Settings tabs — General (read-only facts + real "Default preview aspect" preference), AI Providers (state rows + config forms), System Health (embedded live checks), Advanced (links to consolidated pages).

**Not fabricated:** timeline editing, source-clip playback/thumbnails (INPUT media is not streamed), recording, undo/redo, titles/transitions/effects, specialist agents, telemetry.

**Verified:** `pytest backend/tests` → **54 passed**; `npm run build` → clean; CDP screenshots at 1920×1080 saved in `external_docs/screenshots-simplified/` (editor, home, review, media, settings). Fixed a PowerShell encoding corruption introduced while patching `ProjectPage.tsx` (verified clean scan).

## 2026-12-22 — AI-VID PDF visual alignment (following the real PDF pages) + pool fix

**Context:** the earlier Phases B–F followed the PDF's *text* (extracted via pypdf) and the PNG mockup, but never its rendered visuals. After rendering the 7 PDF pages and reviewing them, the following gaps were closed.

**Shell (PDF p1/p3)**
- Sidebar now mirrors the PDF groups: MAIN (Dashboard, Projects, Footage Library, Timelines, Renders, Approvals), AGENTS (Agent Activity, Agent Logs), MANAGE (Assets / Templates, Publishing, Settings), SYSTEM (System Health); new bottom **System Status** block (real online/jobs/publishing; telemetry marked unavailable).
- Toolbar shows real **AI Provider** and **Model** pills from the configured providers list.

**Project workspace (PDF p2 + p1 mockup)**
- Project header is now the PDF hero bar (title + chips + state chip + count/platform/runtime line + Request changes / Approve).
- Left card is the stacked **Production details** layout (STATUS / PIPELINE / SOURCE FOOTAGE / RUNTIME TARGET / OUTPUTS / LATEST OUTPUT / LAST UPDATED / FOLDER, label-over-value with dividers).
- New **Timeline / edit decision preview** card: horizontal strip of real source clips with an explicit note that no timeline editor exists in this build.

**Projects (PDF p3)**
- 3-column card grid with media previews: real first-frame canvas grabs of the latest final render (`VideoThumb`), clip-collage tiles when no render exists, or "No footage yet"; name + state dot + "state / N clips" + Updated; search matches clip filenames; filter over derived states (Draft · In review · Approved · Changes requested).

**New real aggregate pages (PDF p4 targets, client-side over existing per-project APIs — no global API exists)**
- **Renders** (`/renders`): Production jobs — Queued/Running/Completed stat cards, job table, latest job's real pipeline stages.
- **Approvals** (`/approvals`): Review & approval queue — preview frame, state chip, review notes, Request changes / Approve (real approval API).
- **Footage Library** (`/footage`): all clips across projects with real probe metadata.
- **Agent Activity** (`/agent-activity`) and **Agent Logs** (`/agent-logs`): real job runs and per-job log viewer.
- **Publishing** (`/publishing`): aggregated publish requests with per-platform state.
- **Timelines** and **Assets / Templates**: truthful "not implemented in this build" pages (no fake editors).

**Settings (PDF p6)**
- Two-column target layout: Application settings subcards (Appearance / Workspace / Local AI / Production / Security), compact AI-provider state rows (Active / Key stored · disabled / Not configured + n8n row), System monitor (Unavailable rows), then the full provider configuration forms below.

**Agent Box (PDF p5)**
- Specialist roles render as icon tiles (Vision, Story, Audio, Color, Editor, QC) still clearly marked as planned.

**Fixed**
- SQLite connection pool exhaustion under aggregate-page bursts (`QueuePool limit of size 5 overflow 10 reached`): pool raised to 20+40, `scheduler.pending_counts` reuses the request session so `/api/health` no longer opens a second connection per request. Verified: 42 concurrent requests → all 200 in 0.45 s.

**Verified**
- `pytest backend/tests` → **54 passed**; `npm run build` → clean.
- Screenshots re-captured at 1920×1080 (CDP-driven with real wait time) in `external_docs/screenshots-ai-vid/` (`workspace-cdp.png`, `projects-cdp.png`, `approvals-cdp.png`, `renders.png`, `settings.png`, `footage.png`).

## 2026-12-22 — Providers: DeepSeek + OpenCode Console; per-chat provider selector in Agent Box

**Added**
- Provider registry: `deepseek` (OpenAI-compatible, `https://api.deepseek.com`, model `deepseek-flash`) and `opencode` (OpenCode Console, `https://opencode.ai/inference/openai/v1`, model `glm-5.3-flash`) — endpoints verified against `api-docs.deepseek.com` and `opencode.ai/docs/zen` before adding. Both appear in Settings with the existing test/masking flow.
- Chat API accepts an optional `provider_id` (`POST /projects/{id}/chat`); invalid/not-ready selections return `404 unknown_provider` / `409 provider_not_ready`.
- Agent Box: **Provider** dropdown listing enabled providers with a stored key, persisted per browser (`studio.agent.provider`); selected provider + model shown and used for Director chat messages.

**Not added (reported gap):** Cursor — no standalone chat/inference API exists (Cursor's API/SDKs are agent-shaped: "not a standalone model-inference or chat-completions API"). Cursor is a code editor that can consume other providers; it cannot serve as one for this app.

**Verified**
- `pytest backend/tests` → **54 passed** (new `test_chat_provider_selection` proves selection routing + error codes; test_m3 provider set updated).
- `npm run build` → clean.
- Live: provider list via API shows all 5; dummy-key tests: DeepSeek → HTTP 401 ("Authentication Fails…"), OpenCode → HTTP 401 ("Invalid credential").
- Screenshots refreshed in `external_docs/screenshots-ai-vid/` (workspace shows the Agent Box Provider dropdown).

## 2026-12-22 — AI-VID Phase F: polish & regression

**Changed (frontend only)**
- Loading/error states: Projects page shows "Loading projects…" until the first fetch resolves and no longer shows the empty state when the request failed; the project workspace shows the error (with a back link) instead of an endless "Loading…" when a project cannot be loaded.
- Accessibility: `aria-current="page"` on the active sidebar link, `aria-expanded` on "+ New project", `aria-label` on the preview video, `aria-live="polite"` on the chat transcript; consistent `:focus-visible` ring for links, buttons, inputs, selects and segmented controls; `prefers-reduced-motion` support.
- Narrow desktop widths (≤1100px): reduced content padding and header spacing; verified 1920×1080, 1366×768 and 1180×800 (workspace collapses to two columns with the Agent Box below 1520px).

**Verified**
- `npm run build` → clean.
- `pytest backend/tests` → **53 passed**.
- `scripts/test-platform.ps1` lifecycle suite → **35 passed, 0 failed** (294 s) — cold start, repeated start, publishing flag + secret redaction, port conflict, active-render protection, graceful/repeated stop, restart recovery, data preservation.
- Fresh 1920×1080 workspace screenshot saved (`external_docs/screenshots-ai-vid/workspace-final.png`, gitignored folder).

## 2026-12-22 — AI-VID Production Suite redesign (Phases B–E)

**Rebrand + Phase B (Projects & navigation)**
- Product identity is now **AI-VID Production Suite** (brand mark, sidebar, page title, favicon); old user-facing name removed.
- Sidebar deduplicated: MAIN (Dashboard, Projects) and SYSTEM (System Health, Settings) only — no two entries pointing at the same page, no placeholder routes.
- Projects page redesigned: "+ New project" panel, search, status filter (real `project.status` values), sort (recently updated / name), grid/list toggle, empty states.

**Phase C (cinematic Project Workspace)**
- `ProjectPage` rebuilt into the workspace layout: project header with chips + Approve / Request changes review controls; Project overview metadata panel (real record fields); Footage library with clip tiles (real probe metadata, no fabricated thumbnails) and both import paths preserved; Cinematic preview with a display-only 16:9 / 9:16 frame toggle and "Run QC check"; Production pipeline derived from real job stages + QC report + approval state; measured QC card; New production job, Job history + live log, Artifacts & review, Approval record all preserved.
- No fake timelines, renders, QC scores, or export actions — the timeline editor does not exist, so none was simulated.

**Phase D (persistent Agent Box)**
- Persistent right-side Agent Box on the workspace: "AI Director" chat (existing validated-action chat API), provider configuration state (`Configured`/`Not configured` from real provider records), current task from real jobs with stage pills and "View log", review-gate status from real approvals.
- Specialist roles (Vision, Story, Audio, Color, Editor, QC) are shown as **planned/unimplemented** (dashed chips + explicit note) — not simulated as active agents. "Review mode" reflects the real approval gate.

**Phase E (Settings & System Health)**
- Settings redesigned: Application facts (real policy/state), Secret storage panel (real backend + active provider), provider cards with Enabled / Key stored / Active / Reachable(chip from real Test) states and all existing controls preserved.
- System Health redesigned around live `/api/health` + providers: component checks, environment, AI runtime; Resource monitor rows show **Unavailable** (no telemetry endpoint exists — nothing hard-coded).
- Z.ai provider notes corrected: both key types + matching endpoints documented (previous note claimed coding keys were invalid here, which contradicted the working coding-endpoint setup).

**Verified**
- `pytest backend/tests` → **53 passed** (API/contracts untouched); `test_m3.py` → 11 passed after the notes fix.
- `npm run build` → clean (tsc + vite).
- Live screenshots at 1920×1080 saved under `external_docs/screenshots-ai-vid/` (overview, projects, workspace, settings, health).

**Remaining gaps (documented, not faked):** global jobs/publishing lists (no API — workspace stays per-project), timeline editor, specialist agent runs, hardware telemetry, real YouTube posting (stub workflow).

## 2026-11-10 — Windows deployment hardening (approved review)

**Changed (launcher/lifecycle files only; no production logic touched)**
- Services start with hidden consoles (`Win32_ProcessStartup ShowWindow=0` via the `[wmiclass]` path; visible-console fallback if hidden start ever fails). No more desktop python.exe window that could kill the studio when closed.
- Studio and n8n stdout/stderr fully captured to per-start logs (`uvicorn-<stamp>.log`, `n8n-<stamp>.log`) — hidden no longer means silent (first run already wrote 81 KB of server logs).
- `stop-platform` kills n8n's whole tree (`taskkill /T`) — task-runner child no longer orphaned (0 orphans verified after stop).
- Launcher prunes service logs beyond the newest ~20; per-job audit logs never match the prune patterns and are never deleted (verified live).
- PID-based startup mutex with stale-holder takeover prevents duplicate launcher races (refusal verified live).

**Verified**: full lifecycle suite **35/35** (cold start, idempotency, publishing flag, port conflict, active-render protection, graceful/repeated stop, restart recovery, data preservation); plus MainWindowHandle=0 on all services, WMI parentage (launcher safely closable), orphan-free shutdown, mutex and retention exercised live. Pre-change backups kept under `scripts/_backup/` (git-ignored).

## 2026-10-29 — Instagram/Facebook publishing deferred (D24)

**Decision**
- After the feasibility study (official Meta docs verified), Instagram/Facebook auto-publishing is shelved: the no-Page API path requires temporary public video hosting (Meta pulls by URL; resumable binary upload is Facebook-Login-only), plus 60-day token maintenance. Website automation was rejected as a ToS violation with account-ban risk.
- Instagram/Facebook uploads are manual from now on; YouTube remains the only automated publish target. Full revival path documented in `DECISIONS.md` D24 and `external_docs/SETUP_NOTES.md`.

## 2026-10-29 — AI caption drafting

**Added**
- `POST /api/projects/{id}/generate-caption`: provider-backed draft of title + description + hashtags from project context (footage/QC-aware), returned for the form only — never stored, never auto-published. Hashtags sanitized and deduplicated; reply parser tolerates fences/prose.
- Publish panel: "Generate draft" button fills the three fields; **manual input remains the primary path** and always wins — the draft is just a starting point to review and edit.

**Fixed**
- Test race: the app's background scheduler thread could submit a due publish job before the deterministic scheduler test's manual call — the test now stops the loop first (product behavior unchanged).
- Recovered `test_m4.py` corrupted by an abrupt PC restart from git before continuing.

**Verified**
- Backend suite **53/53** (3 new caption tests via fake provider: happy path with messy hashtags sanitized, invalid model output, no provider).
- Live: real GLM draft generated for the demo project ("Mixed Streets, Full Send" + 5 hashtags).

## 2026-10-28 — n8n publishing integration live (stub workflow)

**Added**
- n8n workflow **"Motovlog Publish (STUB)"** (id `4TKoORFPkDzndff9`, active): webhook `motovlog-publish` with `X-Studio-Secret` check, per-platform item build, callback to `/api/publish/callback` (`published` + `stub-<platform>` external id), JSON response. Built and activated programmatically via the n8n public API; the n8n **API key is stored in Windows Credential Manager** (`n8n_api_key`) and never in files or logs.
- `start-platform.ps1 -EnablePublishing` now also waits for the webhook endpoint to register (n8n `healthz` can be green before registration; publishing would 404).

**Fixed**
- Callback race: a fast workflow reports its callback while the webhook call is still in flight; submission no longer downgrades callback-set states (`published`/`failed` stick).

**Verified (live, real services)**
- Dry run: payload built, `instagram_reels: dry_run`.
- End-to-end: approve → publish now → n8n execution success → callback → **`youtube_shorts: published ext=stub-youtube_shorts`**; earlier stuck jobs completed via the documented callback replay.
- Duplicate protection live: identical publish → **409 duplicate_publish**; retry refuses non-failed jobs (`not_retryable`).
- Backend suite still **50/50**.
- Real platform posting remains deliberately unimplemented in the workflow (stub branches) — requires the user's OAuth credentials in n8n and an explicit authorization for the first real post.

## 2026-10-28 — Milestone 9: unified runtime & lifecycle management

**Added**
- `start-platform.cmd/.ps1`: one-command platform start — studio (detached, WMI) + n8n (native npm), health-gated startup with actionable errors, browser opens after readiness, `-NoBrowser/-Rebuild/-Port/-N8nPort`, idempotent (owned services reused, foreign port users reported and never killed).
- `stop-platform.cmd/.ps1`: ownership-verified shutdown (studio pidfile + uvicorn signature + repo ancestry — the venv redirector made exe-path checks useless), reverse dependency order, `taskkill /T` so render children die with the parent, explicit confirmation before interrupting active renders (30 s timeout defaults No), listener-gone verification, non-zero exit on incomplete shutdown.
- `scripts/test-platform.ps1`: 35-assertion lifecycle suite (cold/repeated start, publishing flag + secret redaction, foreign-port conflict, active-work protection, browser-independent render completion, graceful/repeated stop, restart recovery, data preservation incl. SQLite integrity).
- `/api/health` now reports `active_jobs`; publish config can resolve from a URL-only marker file (env still wins) so WMI-detached services get publishing intent without secrets in files.

**Fixed along the way (each found by the lifecycle tests)**
- PS 5.1: redirected native stderr under `ErrorActionPreference=Stop` terminated the launcher at Alembic's INFO banner — pre-flight now runs with `Continue` (+ alembic retry for post-stop DB handle release).
- PS 5.1: spaced `-File`/`-ArgumentList` paths truncate intermittently — children now run from the scripts dir with relative names.
- PS 5.1: `.Count` on a scalar pipeline result is empty — `@()` wrapping in the suite.
- Test-order dependency: conftest now create_all's the throwaway test DB.

**Verified**: lifecycle suite **35/35** (337 s) · backend suite **50/50** · platform left running with publishing disabled · test artifacts cleaned.

## 2026-10-22 — Footage file picker

**Added**
- Footage upload: `POST /api/projects/{id}/media/upload` (multipart, streamed to disk) with the same validation as path import — video whitelist, `.insv` rejection, probe on ingest.
- Footage card: file picker uploads the clip on selection; import-by-path remains available as an alternative. Shared import internals refactored (`_finalize_import`, `_dedupe`).

**Verified**
- 49 tests passing, including upload happy path (probe data correct), duplicate suffixing, bad type, `.insv` and empty-file rejection.

## 2026-10-22 — Music file picker

**Added**
- Music upload: `POST /api/projects/{id}/media/music` (multipart, ≤ 200 MB, audio extensions only). Copies the track into the project at `AUDIO/music/` (deduplicated) so jobs can use a managed path instead of a hand-typed one.
- Job form: "music file" picker uploads on selection and fills the track path automatically; manual path entry still available as an override.

**Verified**
- 48 tests passing, including upload happy path/duplicate/bad-type and an end-to-end licensed-music render (`music_licensed: true` in the run report).

## 2026-10-22 — Milestones 4–8: chat, publishing, scheduler, launcher

**Added (M4 — AI-assisted production)**
- Assistant chat panel per project. Replies propose at most one validated action (`create_fast_job`, `qc_check`); the user must click "Run this". Invalid model output (non-JSON, unknown action, out-of-range options) is dropped into visible warnings and can never execute (D17).
- Chat history persists per project; clarifying-question flow; execute/dismiss endpoints share the manual job-creation path.

**Added (M5 — publishing via n8n)**
- Approval-gated publishing: the exact artifact must carry an `approved` review with an intact size snapshot (D18).
- Modes: publish now, schedule (tz-aware), dry run (no n8n call). UNIQUE idempotency keys make duplicate submission impossible.
- n8n webhook client with `X-Studio-Secret`, `media_delivery: local_path`, bounded retries, per-platform state, and a secret-checked callback endpoint for `published`/`failed` results.
- Publish panel: platform selection, title/description/hashtags, schedule in Asia/Manila, retry/cancel.

**Added (M6 — scheduler and recovery)**
- 15 s scheduler submits due scheduled publishes; runs at startup too, so restarts lose nothing. Interrupted `submitting` rows are marked failed with explicit errors (D19).
- Health now reports `publish_scheduled / publish_failed / publish_overdue` and n8n configuration state.

**Added (M7 — launcher and packaging)**
- The backend serves the built frontend with SPA fallback: one port for everything.
- `scripts/start-studio.ps1` (venv/deps/migrations/build checks, start, open browser) and `scripts/stop-studio.ps1`. No .exe yet by design (D20).

**Closed (M8)**
- Voice and additional specialist agents deliberately not implemented; the chat action interface is the seam for both if wanted (D20).

**Verified**
- 47 backend tests passing overall (chat proposal/validation safety, publish gate/duplicates/callback/retry, scheduler due-submission and restart recovery).
- Launcher flow verified live: stop everything → `start-studio.ps1` → health ok → `/` and `/settings` served → API functional.

## 2026-10-22 — Milestone 3: AI provider foundation

**Added**
- Provider registry with verified endpoints (Z.ai GLM, OpenAI, Anthropic) and per-provider protocol clients (OpenAI Chat, Anthropic Messages).
- Secrets stored exclusively in the Windows Credential Manager via keyring — no plaintext fallback; responses carry only `api_key_set`.
- Connection test with error classification and automatic key redaction from any provider output.
- Settings page: base URL/model/enabled per provider, masked key entry, test typed/stored key, remove key, and an explicit GLM Coding Plan warning (Z.ai restricts coding-plan keys to coding tools; a Standard API key is required).
- Global error shape `{"error": {"code", "message"}}` on all API errors (D16).

**Verified**
- Z.ai endpoint and Coding Plan restrictions fetched from official docs (2026-10-22) before implementation.
- 11 new tests with a local fake provider server (success, 401, 400, unreachable, masking, redaction); 34 total passing.
- Live: dummy key against api.z.ai → HTTP 401 in 188 ms with actionable guidance; key absent from the response.
- **Resolution (same day):** provider now runs against the GLM Coding endpoint (`https://api.z.ai/api/coding/paas/v4`) with a working key — connection test returns HTTP 200 (~1.5 s). The earlier 429/1113 was standard-billing entitlement rejection, distinguished from coding-quota codes (1308/1310) and model-gate code (1311) per Z.ai's error table.

## 2026-10-22 — Milestone 2: production dashboard and review

**Added**
- Approvals: `POST /api/projects/{id}/artifacts/{artifact_id}/approve`, `GET /api/projects/{id}/approvals`, migration `f260907ebf08`. Approvals bind to a specific artifact id and snapshot path+size; a later change at that path shows as `file changed` on the record.
- Job history: `GET /api/projects/{id}/jobs` + UI table with per-stage status pills and errors.
- Safe retry/rerun: `POST /api/jobs/{id}/retry` creates a fresh job with the same validated options (refuses while a job is active).
- QC checks: `qc_check` job type runs the suite's `qc_measure.py` on a final/master/preview artifact, registers `qc_report`, and the UI shows status, per-category scores and routed issues.
- Versioned outputs: each run registers `master_mix` (`AUDIO/vNNN/mixed.mp4`, never overwritten) in addition to `final_video`.
- Frontend: job history with Retry/Run-again, artifact review table with Approve/Reject + notes, approval record, QC panel with inline preview.

**Verified (real run)**
- Rerun of the `x2-009-e2e-test` fast job succeeded; `AUDIO/v002/mixed.mp4` registered as a new master_mix; FINAL name replaced by hardlink per suite rules.
- QC check on the real reel: `REVISION_REQUIRED`, overall 91 (visual 71 — crushed blacks detected), 5 issues with severity and route_to.
- Approve/reject recorded with notes; `file_status` intact; 23 backend tests passing.

## 2026-10-22 — Milestone 1: local processing proof

**Added**
- `backend/` — FastAPI app (health, projects, media, jobs, artifacts), SQLite via SQLAlchemy + Alembic migration `90501c2ee5d1`, suite tool adapter (argument-array subprocess, timeouts, process-tree cancel), background job runner (stages `probe → fast_run → validate`, per-job logs, cooperative cancel, startup recovery), range-streaming artifact preview.
- `frontend/` — React + TypeScript console (Vite): project list/create, footage import by path, job launch (duration/pace/music mode), stage timeline, live log viewer, artifact table with inline video preview.
- `README.md` — start commands, usage, configuration, tests.
- 18 backend tests (unit, API flow, end-to-end on synthetic clip) — all passing.

**Verified (real run)**
- User clip `x2-009-naka-black` → project `x2-009-e2e-test` → 20 s `fast_reel` job **succeeded in 25.4 s**; output in `FINAL/instagram_reels/` (ffprobe: exactly 20.000 s); original source untouched; `project_state.py check` consistent; preview streamed with HTTP 206 range requests.
- Job ran with no browser open; backend restart preserved all state.
- Failure path: silent clip fails at probe with a clear, routed message.

**Notes**
- Multipart media upload deferred (path-based import shipped).
- Suite stage names in the app DB are `probe | fast_run | validate` (coarse); tool-level detail lives in the job log.

## 2026-10-22 — Milestone 0: repository reconnaissance

**Added**
- `RECON_REPORT.md` — verified map of the Motovlog Production Suite: tool CLI contracts, state/artifact model, `run_fast.py` workflow analysis, environment audit, limitations, blockers.
- `ARCHITECTURE.md`, `API_CONTRACTS.md`, `DATABASE_SCHEMA.md`, `TESTING_STRATEGY.md`, `DECISIONS.md` (D1–D10), `TASKS.md` — planning docs per implementation plan rule.
- `.gitignore` (excludes media, secrets, build artifacts, runtime data).

**Changed**
- `IMPLEMENTATION_PLAN_UPDATED.md` renamed to `IMPLEMENTATION_PLAN.md` (plan requires that exact filename in repo root).

**Verified**
- Environment: Python 3.10.4, numpy 2.2.2, ffmpeg/ffprobe 9.0, git 2.44.0; `jsonschema` absent (D5).
- All 7 example artifacts validate via the suite's built-in subset validator.
- No application code written; suite untouched.

**Key finding:** the Director workflow is an LLM skill, not a script; `run_fast.py` is the sole deterministic end-to-end path and becomes the M1 target (D2).
