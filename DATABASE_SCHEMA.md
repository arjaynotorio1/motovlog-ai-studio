# Database Schema — AI-VID Production Suite

**Status:** Reconciled with `backend/app/models.py` and Alembic head `e5f6a7b8c9d0` (2026-12-24). SQLite via SQLAlchemy 2.x; media binaries stay on disk; the DB stores metadata, JSON documents, snapshots, and lifecycle state.

## Conventions

- IDs: app-generated opaque UUID-like text (`models.new_id()`).
- Timestamps: ISO-8601 UTC strings (`utcnow_iso()`), rendered in UI locale; scheduled publish times normalized to UTC while UI inputs interpret Asia/Manila (`+08:00`).
- SQLite pragmas: WAL mode, `foreign_keys=ON`, busy timeout 5s.
- No secret columns anywhere; provider/n8n secrets live in Windows Credential Manager via keyring.
- JSON document columns (`settings_json`, `probe_json`, `actions_json`, `payload_json`, `doc_json`, etc.) are text JSON validated by API/service code.

## Tables

### `projects`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| name | TEXT | NOT NULL | max 120 via API |
| slug | TEXT | UNIQUE NOT NULL | directory under projects root |
| status | TEXT | NOT NULL default `creating` | `creating`/`ready`/`error`; UI also derives lifecycle states |
| platform | TEXT | NOT NULL default `instagram_reels` | `instagram_reels`/`youtube_shorts`/`tiktok`/`youtube` |
| duration_s | REAL | NOT NULL default 45.0 | target duration |
| root_path | TEXT | NOT NULL | absolute suite project folder |
| suite_project_id | TEXT | NULL | from `PROJECT.json` |
| archived_at | TEXT | NULL | nullable archive timestamp |
| settings_json | TEXT | NOT NULL default `{}` | project settings (`fps`, `aspect`, etc.) |
| active_aspect | TEXT | NOT NULL default `9:16` | preset `9:16`/`16:9`/`1:1` or custom `W:H` |
| created_at | TEXT | NOT NULL | |
| updated_at | TEXT | NOT NULL | auto-updated |

### `media_assets`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | stable across relink |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| original_path | TEXT | NULL | original linked/source path |
| managed_path | TEXT | NOT NULL | absolute resolved original/copy path |
| storage_mode | TEXT | NOT NULL default `copy` | `linked` or `copy` |
| kind | TEXT | NOT NULL default `footage` | media kind |
| size_bytes | INTEGER | NOT NULL default 0 | |
| fingerprint | TEXT | NULL | `size-mtime` stamp used for change detection |
| probe_json | TEXT | NULL | ffprobe metadata (streams, duration, dimensions, audio, Insta360 hints) |
| has_audio | INTEGER | NULL | boolean convenience |
| missing_since | TEXT | NULL | first detected offline timestamp; cleared on availability scan/relink |
| created_at | TEXT | NOT NULL | |

### `music_assets`
Direct-reference linked music (`POST /api/projects/{id}/media/music/link`).
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| name | TEXT | NOT NULL | unique display filename per project via `uq_music_asset_name(project_id, name)` |
| source_path | TEXT | NOT NULL | absolute original path (not copied) |
| fingerprint | TEXT | NULL | file stamp |
| size_bytes | INTEGER | NOT NULL default 0 | |
| duration_s | REAL | NOT NULL default 0 | probed duration |
| created_at | TEXT | NOT NULL | |

### `jobs`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| job_type | TEXT | NOT NULL | `fast_reel`, `qc_check`, `timeline`, `analysis` |
| status | TEXT | NOT NULL default `queued` | `queued`/`running`/`succeeded`/`failed`/`cancelled` |
| options_json | TEXT | NOT NULL | validated options |
| created_at | TEXT | NOT NULL | |
| started_at | TEXT | NULL | |
| finished_at | TEXT | NULL | |
| cancel_requested | INTEGER | NOT NULL default 0 | cooperative cancel flag |
| error_summary | TEXT | NULL | concise failure reason |
| log_path | TEXT | NULL | per-job log under `data/logs` |
| worker_pid | INTEGER | NULL | **legacy/unused by current runner** (documented; retained for compatibility) |
| revision_id | INTEGER | NULL | timeline revision rendered/QC'd where applicable |
| progress | INTEGER | NOT NULL default 0 | 0..100 |
| outputs_json | TEXT | NULL | structured outputs (final/master paths, dimensions, QC summary, analyses) |

Constraint/index: partial unique index `ix_jobs_one_active_per_project` on `(project_id)` WHERE `status IN ('queued','running')` (SQLite partial index; Postgres equivalent DDL present for future). Application catches `IntegrityError` and returns `409 job_active`.

### `stage_runs`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| job_id | TEXT | FK -> jobs.id ON DELETE CASCADE, NOT NULL | |
| stage_name | TEXT | NOT NULL | e.g. probe/fast_run/validate, qc_measure/validate_qc, prepare/render/validate, analysis stages |
| status | TEXT | NOT NULL default `pending` | pending/running/succeeded/failed/skipped/cancelled |
| attempt | INTEGER | NOT NULL default 1 | |
| started_at | TEXT | NULL | |
| finished_at | TEXT | NULL | |
| log_path | TEXT | NULL | |
| input_refs | TEXT | NULL | **legacy/unused by current stages** (outputs/inputs captured in output_refs/logs) |
| output_refs | TEXT | NULL | JSON details |
| error_details | TEXT | NULL | failure reason |

### `artifacts`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| job_id | TEXT | FK -> jobs.id ON DELETE SET NULL, NULL | |
| type | TEXT | NOT NULL | `final_video`, `master_mix`, `qc_report`, `fast_run_report`, `exported_video`, `preview`, etc. |
| path | TEXT | NOT NULL | absolute; validated against project boundaries for preview/export |
| validation | TEXT | NOT NULL default `unvalidated` | `unvalidated`/`passed`/`failed` |
| revision_id | INTEGER | NULL | edit-plan revision that produced artifact |
| source_artifact_id | TEXT | NULL | for `exported_video`: original artifact id |
| created_at | TEXT | NOT NULL | |

### `approvals`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| artifact_id | TEXT | FK -> artifacts.id ON DELETE CASCADE, NOT NULL | |
| decision | TEXT | NOT NULL | `approved` or `rejected` |
| notes | TEXT | NULL | review notes |
| artifact_path | TEXT | NOT NULL | snapshot of artifact path |
| artifact_size | INTEGER | NULL | snapshot size; mismatch flags `file changed` |
| revision_id | INTEGER | NULL | timeline revision at approval |
| actor | TEXT | NOT NULL default `user` | |
| created_at | TEXT | NOT NULL | |

### `provider_configs`
| column | type | constraints | notes |
|---|---|---|---|
| provider_id | TEXT | PK | registry id (`zai_glm`, `openai`, `anthropic`, `deepseek`, `opencode`) |
| base_url | TEXT | NOT NULL | provider endpoint |
| model | TEXT | NOT NULL | model name |
| enabled | INTEGER | NOT NULL default 1 | |
| timeout_s | REAL | NOT NULL default 60.0 | request timeout |
| max_retries | INTEGER | NOT NULL default 1 | chat retry attempts (bounded) |
| supports_vision | INTEGER | NULL | per-provider override; NULL uses registry default |
| updated_at | TEXT | NOT NULL | |

### `chat_messages`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| role | TEXT | NOT NULL | `user`/`assistant` |
| content | TEXT | NOT NULL | reply/message text |
| actions_json | TEXT | NULL | JSON `{actions, question, warnings, tool_trail, execution?}` |
| status | TEXT | NULL | `proposed`, `executing`, `partial`, `failed`, `executed`, `dismissed`, `none` |
| created_at | TEXT | NOT NULL | indexed for cursor pagination ordering `(created_at, id)` in queries |

### `chat_executions`
Durable confirm-first action execution attempts (added migration `e5f6a7b8c9d0`).
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| message_id | TEXT | FK -> chat_messages.id ON DELETE CASCADE, NOT NULL | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| attempt | INTEGER | NOT NULL default 1 | monotonically increasing per message |
| status | TEXT | NOT NULL default `running` | running/succeeded/failed/partial |
| rollback_status | TEXT | NULL | not_needed/succeeded/partial/failed/not_possible |
| error | TEXT | NULL | failure/validation summary |
| started_at | TEXT | NOT NULL | |
| finished_at | TEXT | NULL | |

### `chat_execution_actions`
Per-action outcome within an execution attempt; UNIQUE(`execution_id`,`action_index`).
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| execution_id | TEXT | FK -> chat_executions.id ON DELETE CASCADE, NOT NULL | |
| action_index | INTEGER | NOT NULL | index into message actions array |
| action_type | TEXT | NOT NULL | proposed action type |
| action_json | TEXT | NOT NULL | action payload snapshot |
| status | TEXT | NOT NULL default `pending` | pending/running/succeeded/failed/skipped/rolled_back |
| result_json | TEXT | NULL | result or rollback metadata |
| error | TEXT | NULL | per-action error |
| started_at | TEXT | NULL | |
| finished_at | TEXT | NULL | |

### `publish_jobs`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| artifact_id | TEXT | FK -> artifacts.id ON DELETE CASCADE, NOT NULL | |
| mode | TEXT | NOT NULL | `now`/`schedule`/`dry_run` |
| platforms_json | TEXT | NOT NULL | requested platform list |
| metadata_json | TEXT | NULL | title/description/hashtags |
| scheduled_at | TEXT | NULL | UTC ISO for scheduled jobs |
| status | TEXT | NOT NULL default `scheduled` | scheduled/submitting/submitted/dry_run/published/partially_published/failed/cancelled |
| idempotency_key | TEXT | UNIQUE NOT NULL | sha256 of artifact+platforms+mode+scheduled_at |
| payload_json | TEXT | NULL | webhook payload snapshot |
| attempts | INTEGER | NOT NULL default 0 | |
| last_error | TEXT | NULL | submission/derived error |
| submitted_at | TEXT | NULL | |
| created_at | TEXT | NOT NULL | |

### `publish_results`
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| publish_job_id | TEXT | FK -> publish_jobs.id ON DELETE CASCADE, NOT NULL | |
| platform | TEXT | NOT NULL | platform id |
| state | TEXT | NOT NULL default `pending` | pending/submitted/published/failed/dry_run/cancelled |
| external_id | TEXT | NULL | platform post id from callback |
| detail | TEXT | NULL | detail/error text |
| updated_at | TEXT | NOT NULL | |

Overall `publish_jobs.status` is derived from results (`published` all, `partially_published` mixed success/failure, `failed` all failed, `submitted` accepted with pending outcomes); published platform states are not downgraded by late/duplicate failed callbacks.

### `edit_plan_state`
| column | type | constraints | notes |
|---|---|---|---|
| project_id | TEXT | PK, FK -> projects.id ON DELETE CASCADE | one row per project |
| active_aspect | TEXT | NOT NULL default `9:16` | active edit variant |
| updated_at | TEXT | NOT NULL | |

### `edit_plan_revisions`
Immutable revision snapshots of `PlanDoc` JSON.
| column | type | constraints | notes |
|---|---|---|---|
| id | TEXT | PK | |
| project_id | TEXT | FK -> projects.id ON DELETE CASCADE, NOT NULL | |
| aspect | TEXT | NOT NULL | aspect version key |
| revision | INTEGER | NOT NULL | 1-based sequence per project/aspect; UNIQUE(`project_id`,`aspect`,`revision`) via `uq_edit_plan_revision` |
| doc_json | TEXT | NOT NULL | validated PlanDoc JSON (clips include optional `group_id`) |
| source | TEXT | NOT NULL default `edit` | `init`/`edit`/`ai` etc. |
| label | TEXT | NULL | human summary |
| parent_revision | INTEGER | NULL | lineage |
| actor | TEXT | NOT NULL default `user` | `user`/`ai`/custom |
| ops_json | TEXT | NULL | applied operation descriptions |
| created_at | TEXT | NOT NULL | |

### `edit_plan_heads`
| column | type | constraints | notes |
|---|---|---|---|
| project_id | TEXT | PK, FK -> projects.id ON DELETE CASCADE | composite PK with aspect |
| aspect | TEXT | PK | |
| cursor | INTEGER | NOT NULL default 1 | current revision for undo/redo |
| max_revision | INTEGER | NOT NULL default 1 | |
| updated_at | TEXT | NOT NULL | |

## Alembic migration chain (head `e5f6a7b8c9d0`)

1. `90501c2ee5d1` initial schema (projects, media_assets, jobs, stage_runs, artifacts, partial active-job index)
2. `f260907ebf08` approvals
3. `8f67fafddbc6` provider_configs
4. `e301bd8f8a1a` chat_messages
5. `3aa010f6caa5` publish_jobs/publish_results
6. `17b607b04012` edit-plan tables
7. `9c4e2f1a7b10` media storage modes / missing_since
8. `b2c3d4e5f6a7` platform completion columns (`projects.archived_at/settings_json/active_aspect`, jobs revision/progress, artifacts revision/source id, etc.)
9. `d4e5f6a7b8c9` music_assets, jobs.outputs_json, provider_configs.supports_vision
10. `e5f6a7b8c9d0` chat_executions + chat_execution_actions

## Compatibility notes

- Existing databases are upgraded in place by Alembic; do not use `create_all` as migration drift in committed code. Tests exercise upgrade head + downgrade base against disposable DBs; before deploying a schema change, test against a copy of the production DB (never destructive on production).
- `jobs.worker_pid` and `stage_runs.input_refs` remain as legacy columns for compatibility; current code does not rely on them. No removal migration is warranted absent a proven need.
- JSON `PlanDoc` schema evolves additively (`group_id` optional on ClipBase); old revisions remain readable.
- Media cache is file-based under configurable cache root (`backend/data/cache` by default), keyed by source location + size/mtime stamp + settings; not stored in DB.
