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
