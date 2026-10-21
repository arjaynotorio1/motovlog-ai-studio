# Milestone 0 — Repository Reconnaissance Report

**Date:** 2026-10-22
**Method:** Read-only inspection plus safe baseline commands. Nothing in the suite was modified. Every claim below was verified by reading the file or running the command in this session.

## 1. Suite location and structure

The production suite already exists (no archive extraction needed) at:

```
C:\Users\pcuser\Documents\Skills\motovlog-production-suite
├── README.md
├── requirements.txt
├── install_skills.py
├── docs/            00-getting-started … 08-status-and-extensions (9 files)
├── shared/
│   ├── tools/       12 CLI tools + mvp_lib.py + adapters/ (2 adapters)
│   └── schemas/     19 JSON Schema files (draft 2020-12)
├── skills/          motovlog-fast, director suite, and the two copied specialists
└── examples/45s-instagram-reel/   illustrative artifacts (NOT a runnable project)
```

Installed OpenCode skill copies live under `C:\Users\pcuser\.config\opencode\skills\` (symlinked/joined to `C:\Users\pcuser\Documents\Skills\...`). The app must call the **suite copies** under `shared/tools/`, not the installed skill copies — the suite copies carry two correctness patches the installed copies lack (`docs/03-integration.md`: `mix_audio.py` engine pad, `analyze_clips.py` rank01 fix).

## 2. Environment (verified this session)

| Component | Version | Status |
|---|---|---|
| Python | 3.10.4 | OK |
| numpy | 2.2.2 | OK |
| pip | 22.0.4 | OK |
| ffmpeg / ffprobe | 9.0-full (Gyan) | OK |
| git | 2.44.0.windows.1 | OK |
| Pillow | 11.0.0 | OK (optional, used by copied editor) |
| jsonschema | **not installed** | Suite falls back to a subset validator; install for full draft-2020-12 coverage |

## 3. Tool inventory and CLI contracts (from source, `shared/tools/`)

| Tool | Invocation | Writes |
|---|---|---|
| `project_init.py` | `root` [pos], `--name`, `--platform` (default instagram_reels), `--duration`, `--input`, `--emit-template` | project skeleton, `PROJECT.json`, `status/`, source inventory |
| `project_state.py` | subcommands: `show`, `get`, `set`, `stage`, `status`, `consolidate`, `artifact`, `accept`, `rescan`, `events`, `check`, `next`, `fast-done`, `prune`; common `--project`, `--actor` | `PROJECT.json`, `status/*.json` |
| `probe_media.py` | `--project`, `--media` (repeatable), `--out`, `--print-only`, `--no-crop-detect` | `ANALYSIS/video-analysis.json` |
| `analyze_color.py` | `--project`, `--role source\|reference\|graded`, `--media` (repeatable), `--frames`, `--ignore-bottom`, `--out`, `--print-only` | `ANALYSIS/color-analysis.json`, `reference-style-profile.json` |
| `grade_plan.py` | `--project`, `--source`, `--reference`, `--no-reference`, `--force`, `--out` | `COLOR/color-grade.json` |
| `apply_grade.py` | `--project`, `--input`, `--plan`, `--out`, `--preview`, `--cq`, `--emit-lut`, `--lut-only`, `--no-spatial`, `--verify-only`, `--reason`, `--from-revision` | `COLOR/vNNN/`, `COLOR/grade.cube` |
| `render_preview.py` | subcommands `render`, `compare` | `PREVIEW/vNNN/` |
| `qc_measure.py` | measurement of an input video | `QC/vNNN/qc-report.json` |
| `export_platform.py` | `--project`, `--input`, `--platform`, `--allow-crop`, `--no-deliver`, `--denoise`, `--sharpen`, `--safe-zones`, `--cover`, `--skip-qc-gate` | `FINAL/<platform>/` |
| `validate_artifact.py` | `[files…]`, `--project`, `--schema`, `--all` | nothing |
| `run_fast.py` | `--project`, `--duration`, `--pace`, `--reframe`, `--single`, `--scout`, `--scout-top`, `-m/--music`, `--licensed`, `--no-copyright`, `--commercial`, `--preset`, `--platform` | `EDIT/`, `AUDIO/vNNN/`, `FINAL/<platform>/`, `REPORTS/fast-run.json` |
| `adapters/reel_editor_adapter.py` | `command\|run\|import\|shots` | `EDIT/edit-plan.json`, `shot-list.json` |
| `adapters/sound_engineer_adapter.py` | `command\|run\|analyze` | `AUDIO/audio-analysis.json` |

All tools: exit 0 on success, exit 1 with a printed reason on `Fail`; never a traceback for expected problems. Writes go through `guard_write()` (`INPUT/` and `REFERENCES/` are refused — no override). Outputs are atomic JSON writes and never-overwrite `vNNN` versions.

## 4. The M1 workflow candidate: `run_fast.py` (read in full)

Single deterministic end-to-end path, `shared/tools/run_fast.py` (326 lines):

1. Validates `PROJECT.json` exists; rejects empty `INPUT/` and raw `.insv`; fails if **no clip has audio**.
2. `project_state.py rescan` → `probe_media.py`.
3. Grade decision: if `REFERENCES/` has media → `analyze_color` (source+reference) → `grade_plan` → `apply_grade --lut-only`; falls back to auto grade if any step fails or `closed_fraction < 0.7`.
4. `make_reel.py` (suite copy) `--plan-only --save-candidates`, then full render with candidates → `EDIT/reel/vN/` (editor's own v1/v2 scheme).
5. `mix_audio.py` with preset `balanced` (licensed) or `pure` (commercial/no music).
6. Hardlink/copy mix to `FINAL/<platform>/`.
7. Writes `REPORTS/fast-run.json` (output path, grade, cuts, mix preset, music start, probe warnings), records `fast-done` via `project_state.py`, appends to `events.jsonl`.

Exit codes are clean (0/1) and the final report is machine-readable JSON — ideal for a job runner to parse. QC is deliberately skipped on this path.

## 5. State, artifacts, schemas

- Project layout and directory ownership: `docs/04-artifacts-and-state.md`. `PROJECT.json` is a cache of `status/<specialist>.json`; `events.jsonl` is the append-only audit trail.
- Status enum: `PENDING READY IN_PROGRESS COMPLETE REVISION_REQUIRED BLOCKED FAILED APPROVED`.
- Stage enum: `INTAKE BRIEF ANALYSIS EDIT AUDIO COLOR PREVIEW QC REVISION FORMAT COMPLETE`.
- 19 schemas in `shared/schemas/` (project, production-brief, edit-plan, mix-plan, color-grade, qc-report, version-manifest, revision-request, export-plan, etc.), validated by `validate_artifact.py` with offline `$ref` resolution.

**Baseline check run:** `validate_artifact.py` over the 7 example artifacts — **all 7 valid** using the built-in subset validator (jsonschema not installed).

## 6. Example project: `examples/45s-instagram-reel/`

Contains `README.md` (a complete worked production narrative, 8-min ride → 45s reel, including a QC failure and revision round) plus `artifacts/` (7 illustrative JSONs, each carrying `_example_note`). **It is not a runnable project** — no `PROJECT.json`, no `INPUT/`. Use it as the shape reference; do not attempt to run it.

## 7. Documented limitations that affect this app (from `docs/08`)

- The suite has **never been run end-to-end on real ride footage** — synthetic `testsrc2` only. The user's first real clip is a genuine test.
- Not implemented anywhere: speed ramps, slow motion, stabilisation, spot SFX, Resolve integration, AI upscaling.
- Scene detection is partial (whip pans/dissolves); QC degrades gracefully when cut counts disagree.
- Neither copied specialist writes a status file; adapters log events, the operator sets status.
- Platform specs (bitrates, loudness targets) are community-measured and drift.
- The rebuilt edit-plan from `render_info.txt` is lossy (`reconstructed: true`) when no authored plan exists.

## 8. Architectural fact that shapes the app

**The "Director" is an OpenCode skill (LLM-driven), not a script.** There is no deterministic program that runs the six-skill production loop. The only deterministic end-to-end path is `run_fast.py`. Therefore:

- **M1 wraps `run_fast.py`** — fully deterministic, clean exit codes, JSON report.
- Director-style orchestration (brief → specialists → QC loop → revisions) requires an LLM and belongs to the M4 chat milestone, executed through validated schemas and `project_state.py next` as the sequence source.

## 9. Blockers / user actions

| Item | Status |
|---|---|
| Real test clip (short, with audio, flat MP4 — not raw `.insv`) | **Needed from user for M1 acceptance** |
| Optional reference still for LUT matching | Nice to have, not required |
| `pip install jsonschema` (and later fastapi/uvicorn/sqlalchemy/alembic/pytest/httpx) | Install during M1 setup |
| Music track + licence answer (licensed vs commercial) | Needed at job-creation time, not now |

## 10. Conclusion

Milestone 0 is satisfied: the workflow is mapped with exact entry points, dependencies are verified, one example path is documented, and no application code has been written. The smallest safe route to Milestone 1 is a FastAPI + React app in **this** repository that drives `project_init.py` + `run_fast.py` via subprocess argument arrays, persists projects/jobs in SQLite, and surfaces `fast-run.json`, `events.jsonl`, and logs in the UI.
