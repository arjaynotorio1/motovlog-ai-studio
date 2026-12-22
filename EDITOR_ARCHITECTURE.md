# Editor Architecture — Filmora-style Multitrack Editor + Autonomous AI Director

Status: approved architecture (2026-12-22). This document is the contract for the NLE editor build. It supersedes the "single sequence + music" sketch.

## 1. Principles

- **AI decides, FFmpeg executes.** The Director (LLM) reads the project/timeline and emits validated *operations* on the edit-plan; a deterministic Python/FFmpeg renderer produces every frame and audio sample. AI never renders and never touches files.
- **Autonomous editing, human approval at export.** The Director applies valid operations directly to the timeline (each apply = one revision). Every change is undoable. The existing approval gate before publishing stays mandatory.
- **Track-based, versioned, undoable.** The edit-plan is a track document; 16:9 and 9:16 are independent version documents; every completed action is one revision in a server-side history.
- **IDs, not paths.** Media and music are referenced by `asset_id` / `music_file` (a filename in the project's `AUDIO/music/`). The backend resolves real filesystem paths. The browser/LLM never pass arbitrary paths into plan, chat or render operations.
- **Honest UI.** No fake agents, metrics or timeline features.

## 2. Edit-plan schema (v1)

One document per aspect version (`16:9` | `9:16`), stored independently.

```jsonc
{
  "schema_version": 1,
  "aspect": "9:16",                       // "16:9" | "9:16"
  "width": 1080, "height": 1920, "fps": 30,
  "background": { "type": "color", "value": "#000000" },
  "framing": { "mode": "fill", "zoom": 1.0, "offset_x": 0.0, "offset_y": 0.0 },  // per-version crop/framing
  "tracks": [                             // document order = layer order (bottom -> top)
    {
      "id": "trk_v1", "kind": "video",    // "video" | "overlay" | "title" | "audio_camera" | "audio_music"
      "name": "V1 · Video",
      "locked": false, "hidden": false, "muted": false, "volume": 1.0, "opacity": 1.0,
      "clips": [
        {
          "id": "clp_1", "kind": "media",
          "asset_id": "…", "name": "VID_….mp4",
          "timeline_start_s": 0.0, "duration_s": 6.0, "in_s": 1.25,
          "link_group": "lg_1",
          "volume": 1.0, "opacity": 1.0,
          "transform": { "x": 0.0, "y": 0.0, "scale": 1.0 },      // overlays; normalized x/y of canvas
          "transition_in": { "type": "fade", "duration_s": 0.4 }, "transition_out": null,
          "effects": [ { "id": "fx_1", "type": "brightness", "params": { "value": 0.06 } } ]
        }
      ]
    },
    { "id": "trk_v2", "kind": "overlay", "name": "V2 · Overlay", "clips": [] },
    { "id": "trk_t1", "kind": "title", "name": "T1 · Titles", "clips": [
      { "id": "clp_t1", "kind": "title", "text": "Baguio Loop Ride",
        "timeline_start_s": 0.5, "duration_s": 3.0,
        "style": { "size_px": 72, "color": "#ffffff", "background": "#000000",
                   "background_opacity": 0.55, "position": "center", "bold": true },
        "fade_in_s": 0.3, "fade_out_s": 0.3 }
    ]},
    { "id": "trk_a1", "kind": "audio_camera", "name": "A1 · Camera audio",
      "muted": false, "volume": 1.0, "clips": [ /* linked mirror of video clips */ ] },
    { "id": "trk_a2", "kind": "audio_music", "name": "M1 · Music",
      "muted": false, "volume": 0.85, "duck": true,
      "clips": [ { "id": "clp_m1", "kind": "music", "file": "track.mp3",
                   "timeline_start_s": 0.0, "in_s": 0.0, "duration_s": 30.0,
                   "volume": 1.0, "fade_in_s": 0.5, "fade_out_s": 1.5 } ] }
  ]
}
```

- **Timeline duration** is the maximum `timeline_start_s + duration_s` across all clips on all tracks (0 if empty). Gaps are background; clips on different tracks may overlap; clips on the same track may not overlap.
- `kind: media` clips reference `asset_id`; `kind: music` clips reference `file` (a bare filename resolved inside `project/AUDIO/music/`). `kind: title` clips carry text+style.
- Video/overlay clips use `link_group` to pair with their camera-audio clip; linked edits move together unless unlinked.
- Effects (initial): `brightness` (−1..1), `contrast` (0..2), `saturation` (0..3), `grayscale`, `blur` (px), `vignette`. Transitions (initial): `fade` in/out per clip.
- `framing` is per aspect version (9:16 crop can differ from 16:9): renderer scales/crops the video track using `mode` (`fill`|`fit`), `zoom`, `offset_x/y` (fractions of frame).

### Persistence (migration)

| Table | Columns |
|---|---|
| `edit_plan_state` | `project_id` PK FK CASCADE, `active_aspect`, `updated_at` |
| `edit_plan_revisions` | `id` PK, `project_id` FK CASCADE, `aspect`, `revision` INT, `doc_json`, `source` (`init\|edit\|ai\|restore`), `label`, `created_at`, UNIQUE(`project_id`,`aspect`,`revision`) |
| `edit_plan_heads` | (`project_id`,`aspect`) PK FK CASCADE, `cursor` INT, `max_revision` INT |

Undo/redo is server-side over revisions: undo `cursor-1`, redo `cursor+1`; a new save after undo truncates newer revisions. One completed user action → one PUT → one revision; drag/trim gestures only PUT on pointer-up.

## 3. API

| Endpoint | Purpose |
|---|---|
| `GET /api/projects/{id}/edit-plan?aspect=` | current doc + `{aspect, doc, cursor, max_revision}`; auto-creates default from media on first access (V1 clips + linked camera audio) |
| `PUT /api/projects/{id}/edit-plan?aspect=` | validate + new revision (truncates future); returns `{doc, revision, cursor, max_revision}` |
| `POST /api/projects/{id}/edit-plan/undo` / `redo` | move cursor; returns `{doc, revision, cursor, max_revision}` |
| `GET /api/projects/{id}/edit-plan/revisions` | compact list (revision, source, label, created_at) |
| `POST /api/projects/{id}/edit-plan/copy` `{from, to}` | explicit copy of one aspect version to the other (never automatic) |
| `GET /api/projects/{id}/media/{asset_id}/thumb?t=` | cached JPEG frame (ffmpeg) |
| `GET /api/projects/{id}/media/{asset_id}/waveform` | cached real peak data JSON |
| `GET /api/projects/{id}/media/{asset_id}/stream` | range stream of the source clip (delete-shared) |
| `GET /api/projects/{id}/media/{asset_id}/proxy` | cached low-res preview proxy MP4 |
| `GET /api/projects/{id}/music` | list uploaded music files (names, sizes) |
| `GET /api/projects/{id}/music/{file}/stream` · `/waveform` | music preview + waveform (filename validated in `AUDIO/music/`) |
| `GET/POST /api/projects/{id}/media/{asset_id}/analysis` | footage understanding (cached; POST forces refresh) |
| `POST /api/projects/{id}/jobs` `job_type: "timeline"` | render a saved plan deterministically; options `{platform, aspect?}` (aspect selects the version; omitted = active aspect) |
| `POST /api/projects/{id}/chat` | Director: autonomous apply of validated `edit_timeline` ops |

Music is referenced by `music_file` (bare filename resolved inside `AUDIO/music/`) in `JobOptions`, timeline `music` clips, the Director prompt and the UI; raw filesystem paths from the browser or the LLM are rejected (`422` on path-like `music_file`, `400 music_missing` when the file is not in the project). The legacy `music_path` option was removed.

## 4. Footage understanding

Per asset, cached under `backend/data/cache/analysis/<project>/<asset>.json`:
- **Keyframes**: 5 frames spread across the clip (10–90%) extracted with ffmpeg.
- **Contact sheet**: grid image assembled from the keyframe thumbnails (Pillow) — one JPEG per asset, served by `GET .../media/{asset_id}/contact`.
- **Scene detection**: ffmpeg scene-score filter → list of cut times (real measurement).
- **Visual description**: if the active provider accepts images, 3 keyframes are sent to the chat model (OpenAI-compatible `image_url` parts or Anthropic image blocks) and the returned JSON (`summary`, per-scene descriptions) is stored with `vision.used = true`, `provider`, `model`. Otherwise stored as `{"vision": {"used": false, "reason": "..."}}`; the Director is told semantic content is unknown and must not claim understanding from filenames. Analysis is cached per asset stamp (path size+mtime) and refreshed via `POST .../analysis`.

The Director context includes: project timeline summary, media asset IDs + names + durations + analysis summaries/scenes, music files.

## 5. AI Director (autonomous editing)

- New action `edit_timeline` with `operations[]` (validated against the live doc):
  `add_clip`, `move_clip`, `trim_clip`, `split_clip`, `delete_clip`, `duplicate_clip`, `add_title`, `update_title`, `set_transition`, `add_effect`, `set_track`, `add_track`, `remove_track`, `set_music`, `set_framing`.
- When the LLM returns `edit_timeline`, the backend validates each op, drops invalid ones with warnings, and **applies the valid set immediately** as one revision (`source: ai`, `label: summary`). The chat reply includes `applied` (revision, operation descriptions) so the UI shows a summary; an Undo button reverses it via the revision API. Follow-up messages see the updated timeline. Human approval is required only for final export/publish (existing approvals).
- `create_fast_job` (automatic run_fast cut) and `qc_check` actions remain. `create_fast_job` now takes `music_file` (filename) instead of a path.

## 6. Deterministic renderer (`timeline` job)

Stages `prepare → render → validate`:
1. `prepare`: load the saved doc for the requested aspect (`options.aspect`), or the active aspect when omitted; validate file references via asset rows / music folder; reject empty timelines.
2. `render` (`backend/app/editor/renderer.py`): one FFmpeg filter_complex — black canvas of `width×height` for `duration = max(end)`; video/overlay clips trimmed (`trim=start=in:end=in+dur`), scaled with version `framing` (fill/zoom/offset or fit), effects (`eq`, `hue`, `gblur`, `vignette`), fades, composited with `overlay` at `timeline_start_s`; titles with `drawtext` (font from Windows fonts, colour/background/position, fade alpha); audio clips (`atrim`, `adelay`, `volume`, `afade`) mixed with `amix`; ducked music via `sidechaincompress`; H.264/AAC MP4, faststart. Output `EDIT/timeline/vNNN/cut.mp4` → `FINAL/<platform>/timeline.mp4` (delete-shared replace); registers `final_video` + `master_mix` artifacts, `REPORTS/timeline-run.json`; `validate` checks with ffprobe.
3. Existing `qc_check`, Review & Export approval, publish/caption flow unchanged.

## 7. Timeline interactions

- **Collision**: clips on the same track never overlap. A move/drop/trim creating overlap snaps to the nearest valid boundary (before/after the neighbour, or the nearest free slot from other clip edges); the backend rejects overlapping same-track clips on PUT. Linked video + camera-audio clips move/trim/split together (clamped by both tracks' neighbours and source duration). Moving a video clip onto an overlay track unlinks it (no camera audio follows).
- **Snapping**: drag/trim edges snap (threshold = 8 screen pixels converted to seconds at the current zoom) to timeline 0, other clip edges (all tracks), and the playhead; a green guide line shows the snapped position.
- **Drag**: pointer events with live ghost; only pointer-up commits → one PUT → one revision. Dragging a selected clip vertically onto another compatible lane moves it to that track. Media/music cards are dragged from the left library onto lanes (or added at the playhead with `+`).
- **Keyboard**: Space = play/pause, Delete/Backspace = remove selection, Ctrl+B = split at playhead, Ctrl+D = duplicate, Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) = undo/redo, Left/Right arrows step 1/30 s, Escape = deselect.
- **Revision grouping**: every completed gesture/action = exactly one revision; intermediate frames never hit the API. AI applies are one revision each. Undo steps revision by revision; saves are serialized client-side and the header shows Saving... / Saved just now.

## 8. Preview performance

- Thumbnails, waveforms and proxies are generated once per asset (cache key: path + size + mtime) and reused.
- Preview player plays proxies (low-res MP4, 480p) for video layers, streams source audio for camera/music audio elements, and draws titles as DOM overlays; the preview clock seeks/corrects elements within 0.14 s drift and applies framing/opacity/effects (CSS filter approximation) live.
- **Measured on the dev machine (RTX 3060 Ti 8 GB, i7-10700F, 32 GB RAM), 2026-12-22** — 1920×1080 30 fps 15 s H.264 clip + 15 s WAV music, live local server:
  - thumbnail: first 179 ms, cached **5.2 ms** (median)
  - waveform (600 peaks): first 69 ms, cached **5.4 ms**
  - preview proxy (480p, 672 KB): first **0.99 s for 15 s source = 0.066× realtime**, 256 KB range request **5.8 ms**
  - source stream 256 KB range: **4.1 ms** (seek latency target < 150 ms met at the transport layer on local files)
  - footage analysis: first 6.3 s (includes remote vision model call + scene scan), cached **11 ms**
  - edit-plan GET **4.4 ms**; edit-plan PUT (new revision) **62 ms**
  - timeline render (15 s output, 1080×1920, libx264 veryfast CRF 20, title/music/audio mix): **3.33 s wall = 0.22× realtime** (prepare 50 ms, render 3.1 s, validate 52 ms)
  - Note: the renderer encodes with CPU libx264 for determinism; the GPU is not used for rendering. Browser playback sync was verified in headless Chrome E2E (play/pause/seek, proxy fallback) rather than with a dropped-frame counter.

## 9. Camera compatibility

- **Insta360 X2 (360°)**: `INPUT/` only accepts flat video. Raw `.insv` is rejected by both media import and `run_fast.py` (`415 raw_insv` with a hint). Workflow: open the `.insv` files in Insta360 Studio, reframe/export a flat MP4 (H.264, keep original files as backup), then import that MP4 into the project. Do not rename `.insv` to `.mp4`. See README > "Camera footage (Insta360 X2 and Ace Pro)".
- **Insta360 Ace Pro**: files are often letterboxed (e.g. 2560×1440 inside 3384×1440); the suite probe warns and autocorp handles it. Timeline renderer ignores container bars via framing (fill crops them; fit letterboxes to the version aspect).
- Originals are never modified (`INPUT/` copies, source manifest check). Per-version `framing` (fill/fit, zoom 1-3×, offset -1..1) provides independent crop/framing for 16:9 vs 9:16; "Fill" crop is the recommended default for vertical reels made from 360/Ace Pro footage.

## 10. Reuse vs new

**Reused:** existing media/music upload + probe metadata; jobs runner (stages, logs, cancel, retry); artifacts/preview range streaming (delete-shared opener); approvals; publish + caption; `qc_check` (`qc_measure.py`); providers/chat plumbing; suite ffmpeg/ffprobe, `probe_media.py`, `project_state.py rescan`; `fast_reel` untouched.
**New backend:** media cache endpoints (thumb/waveform/stream/proxy/music list), edit-plan schema/ops/revisions, timeline renderer + `timeline` job, footage analysis (keyframes/contact sheet/scenes/vision), chat `edit_timeline` action + autonomous apply.
**New frontend:** edit-plan client/state with autosave revisions, interactive multitrack timeline, synchronized preview player, title/effects/transitions/track/framing controls, mockup-styled chrome + Director panel with applied-change summaries + Undo.

## 11. Acceptance criteria (tested in the actual app before "complete")

1. Tracks: V1 video, addable video/overlay tracks, title track, linked camera-audio track, music tracks; per-track mute/hide/volume/duck affect preview and render.
2. Editing ops: drag from Media to timeline; trim both edges; split at playhead; move/reorder with snap; delete; duplicate; add/edit title; fade transition; effects; all persist as revisions and change the render.
3. Undo/redo (buttons + shortcuts) walks revisions including AI applies; state survives reload; one gesture = one revision (verified by revision count).
4. Synchronized preview: play/pause/seek across clip boundaries shows video + overdubs + titles + mixed audio in sync; time display matches max-end duration; gaps render black.
5. Aspect versions: editing 9:16 does not change 16:9; render of active version gives 1080×1920 or 1920×1080; framing per version applied.
6. Director autonomy: e.g. "trim first clip to 5s, add a title 'Baguio Loop' at the start, add the uploaded music" → reply + applied summary, timeline updated, one revision; Undo restores; follow-up sees updated state; invalid ops dropped with warnings; no approval prompts.
7. Footage understanding: analysis returns keyframes/contact sheet/scene cuts + vision summary when the provider supports images; without vision the Director is told semantics are unknown.
8. Deterministic render: `timeline` job validates with ffprobe, registers final_video; Review & Export approval and publish unchanged; `fast_reel` still works.
9. Security: no browser/LLM-supplied filesystem paths in plan/render; music via filename in `AUDIO/music/`, media via `asset_id`; invalid references rejected.
10. Suite of backend tests (existing 63 + new) passes; frontend build clean; 1920×1080 screenshots vs mockup; performance numbers recorded.

## 12. Delivery status (2026-12-22)

- [x] Phase 0: architecture + schema + UX plan (`EDITOR_ARCHITECTURE.md`)
- [x] Phase 1: media cache endpoints (thumb/waveform/stream/proxy/music) + `media_cache.py` + tests
- [x] Phase 2: edit-plan schema/ops/revisions/API, deterministic multi-track renderer, `timeline` job + tests (both aspects)
- [x] Phase 4: footage analysis (`footage.py`, vision via provider images), Director `edit_timeline` autonomous apply, `music_file` filename-only security, analyses in Director context + tests (fake vision/chat provider)
- [x] Phase 3: mockup-style NLE frontend — top bar (breadcrumb, undo/redo, save pill, 16:9/9:16 versions, Render), left tabs (Media w/ drag+analysis / Audio w/ waveform / Titles / Transitions / Effects), synchronized preview (proxies, titles, audio, framing popover, transport), interactive timeline (drag/trim/split/duplicate/delete/snap/collision/linked clips/cross-track, track hide/mute/volume/duck/add/remove, zoom/fit, filmstrips, waveforms, playhead), Director panel (applied-change checklists, Undo, suggestions, provider select)
- [ ] Phase 5: benchmarks recorded above; headless-Chrome E2E (two smoke suites) passed against the live app; real dashcam files (Insta360) E2E pending user footage.

**Evidence (live app, 2026-12-22):**
- `pytest backend/tests -q`: see CHANGELOG latest entry (76 + editor additions passing)
- Browser E2E #1: add/edit/drag/trim title, add effects, fade in, split at playhead (linked audio splits), undo/redo, add music from upload, drag media to overlay lane, aspect independence (16:9 untouched), timeline render succeeded (1080×1920, 26 s, artifacts registered; screenshot + rendered frame checked).
- Browser E2E #2: Space play/pause, move with collision resolution (video + linked audio re-placed to end), trim right/left on linked clip (in/dur propagate), cross-track move to overlay (unlinks, camera audio stays), toolbar + keyboard delete, Ctrl+Z / Ctrl+Shift+Z.
- Live Director (Z.ai GLM provider): "Trim the first clip to 5 seconds, add a centered title 'Night Ride' from 0.5 to 3 seconds, add music at 0 with volume 0.6" -> applied 3 ops as revision 2, replied with a gap-closing follow-up question; timeline verified via API.

## 13. AI Director v2: tool-using agent (2026-12-22)

- Bounded agent loop (max 6 steps) in `POST /api/projects/{id}/chat`: read tools auto-run, auto actions execute and can be chained, confirm-first actions stop for the "Run this" click. One assistant message persists `actions[]` (applied/failed/proposed + result/summary), `tool_trail[]`, warnings and the final reply.
- Read tools: project state, jobs, job detail, job log tail (project-scoped, capped, redacted), app logs (events.jsonl + REPORTS + recent uvicorn/n8n tails), QC report, render report, artifacts, publish jobs, health, timeline, footage analysis, and `inspect_render` (sampled frames, scene cuts, near-duplicate dHash pairs, vision review; cached).
- Auto actions: edit_timeline, undo/redo timeline, copy_aspect, render_timeline, create_fast_job, qc_check, cancel_job, retry_job, refresh_analysis, generate_caption. Confirm-first: approve/reject artifact, publish (forced dry_run only; publishing disabled, no n8n), retry/cancel publish, delete_media (strips timeline clips), delete_project (files optional).
- JSON hardening: `response_format=json_object` (fallback on 400), tolerant extraction of prose/fenced/think/duplicate JSON, one repair retry, plain-text post-tool answers accepted.
- Live evidence (real Z.ai GLM provider): job-log summary (job 5487efd5), 30s trim + render job 2e134aef (30.00s, 1080x1920), inspect_render structural report, one-shot trim+render, caption, confirm-first approve + dry-run publish + delete_media + delete_project (files removed), browser UI check (tool trail + action cards + QC explanation). Vision review falls back to `used=false` when the provider returns non-JSON; deterministic duplicate/cut checks still report.
