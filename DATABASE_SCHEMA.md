# Database Schema — Motovlog AI Studio

**Status:** Initial (Milestone 0). SQLite for M1 via SQLAlchemy 2.x; migrations with Alembic from the first commit of the schema. Large media lives on disk; the DB stores metadata and relative paths only.

## Tables

### projects
| column | type | notes |
|---|---|---|
| id | TEXT PK | UUIDv4 |
| name | TEXT NOT NULL | user-facing |
| slug | TEXT UNIQUE NOT NULL | directory name under projects root |
| status | TEXT NOT NULL | `creating \| ready \| error` |
| platform | TEXT NOT NULL | suite platform id (default `instagram_reels`) |
| duration_s | REAL NOT NULL | target reel length |
| root_path | TEXT NOT NULL | absolute path of the suite project dir |
| suite_project_id | TEXT NULL | from PROJECT.json |
| created_at / updated_at | TEXT NOT NULL | ISO-8601 with offset |

### media_assets
| column | type | notes |
|---|---|---|
| id | TEXT PK | |
| project_id | TEXT FK→projects ON DELETE CASCADE | |
| original_path | TEXT NULL | where it was copied from, if server-side copy |
| managed_path | TEXT NOT NULL | inside `INPUT/` (or `REFERENCES/` for refs, `kind` distinguishes) |
| kind | TEXT NOT NULL | `footage \| reference \| music` |
| size_bytes | INTEGER | |
| probe_json | TEXT NULL | raw probe result from `probe_media.py` |
| has_audio | INTEGER NULL | convenience column from probe |
| created_at | TEXT NOT NULL | |

### jobs
| column | type | notes |
|---|---|---|
| id | TEXT PK | |
| project_id | TEXT FK→projects | |
| job_type | TEXT NOT NULL | M1: `fast_reel` |
| status | TEXT NOT NULL | `queued \| running \| succeeded \| failed \| cancelled` |
| options_json | TEXT NOT NULL | validated job options as given |
| created_at / started_at / finished_at | TEXT NULL | |
| cancel_requested | INTEGER DEFAULT 0 | cooperative flag |
| error_summary | TEXT NULL | concise reason; full detail in log |
| worker_pid | INTEGER NULL | live handle for hard-kill |

Constraint: partial unique index — at most one `queued`/`running` job per project.

### stage_runs
| column | type | notes |
|---|---|---|
| id | TEXT PK | |
| job_id | TEXT FK→jobs ON DELETE CASCADE | |
| stage_name | TEXT NOT NULL | `probe \| fast_run \| validate` (fast_reel, as built M1) |
| status | TEXT NOT NULL | `pending \| running \| succeeded \| failed \| skipped \| cancelled` |
| attempt | INTEGER NOT NULL DEFAULT 1 | |
| started_at / finished_at | TEXT NULL | |
| log_path | TEXT NULL | per-job log file path |
| input_refs / output_refs | TEXT NULL | JSON arrays of artifact paths |
| error_details | TEXT NULL | tool exit code + reason line |

### artifacts
| column | type | notes |
|---|---|---|
| id | TEXT PK | |
| project_id | TEXT FK→projects | |
| job_id | TEXT NULL FK→jobs | |
| type | TEXT NOT NULL | `final_video \| fast_run_report \| probe_report \| preview` |
| path | TEXT NOT NULL | absolute; must resolve inside the project root |
| validation | TEXT NOT NULL | `unvalidated \| passed \| failed` |
| created_at | TEXT NOT NULL | |

### approvals (M2)
| id TEXT PK | project_id FK | artifact_id FK | decision `approved \| rejected` | notes TEXT | created_at |

Reserved now so M2 does not migrate creatively around M1's schema.

## Later tables (defined at their milestone, not before)

- **provider_configs** (M3, **shipped** — migration `8f67fafddbc6`): `provider_id` TEXT PK (registry id), `base_url` TEXT, `model` TEXT, `enabled` INTEGER, `updated_at` TEXT. **No secret column, ever** — API keys live in the OS credential store via keyring (service `MotovlogAIStudio`, account `provider:<id>`).
- **publish_jobs** (M5): artifact ref, platforms, publish/schedule mode, scheduled_at (tz-aware), per-platform state, idempotency key UNIQUE, retry metadata.

## Rules

1. Every schema change goes through an Alembic migration; no `create_all()` drift in committed code (create_all is acceptable only for throwaway test DBs).
2. Paths stored as absolute at write time plus project-relative for display; artifact access is always re-validated against the project root before serving.
3. No video/audio binaries in the DB, ever.
4. `events.jsonl` stays the suite's audit trail; the DB's `stage_runs`/logs are the app's own trail and never replace it.
5. Timezone: store ISO-8601 strings with explicit offset; scheduling (M6) computes in `Asia/Manila` for display and input defaults.

## Editor tables (editor phase, migration `17b607b04012_editor_edit_plan_tables`)

- **edit_plan_state**: `project_id` TEXT PK FK projects(id) ON DELETE CASCADE, `active_aspect` TEXT ('9:16'|'16:9'), `updated_at` TEXT. One row per project; created on first editor access. Saving a version sets `active_aspect` to that aspect.
- **edit_plan_revisions**: `id` TEXT PK, `project_id` FK CASCADE, `aspect` TEXT, `revision` INTEGER, `doc_json` TEXT (full `PlanDoc` v1), `source` TEXT (`init|edit|ai|restore`), `label` TEXT NULL, `created_at` TEXT; UNIQUE(`project_id`,`aspect`,`revision`). The plan document is stored as JSON (no media binaries), validated on write by the Pydantic schema (unique ids, clip kinds per track, no same-track overlaps).
- **edit_plan_heads**: (`project_id`, `aspect`) PK FK CASCADE, `cursor` INTEGER, `max_revision` INTEGER, `updated_at` TEXT. Undo/redo move `cursor`; the next save deletes revisions `> cursor` and writes `cursor+1`.
- Media derivatives (thumbnails, waveforms, 480p proxies, footage analysis JSON/contact sheets) are file caches under `backend/data/cache/{thumbs,waveforms,proxies,analysis}`, keyed by asset id + file size + mtime - never stored in the DB.
