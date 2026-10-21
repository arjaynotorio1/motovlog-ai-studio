# Testing Strategy — Motovlog AI Studio

**Rule:** never mark a test passed unless the command was run and its output inspected. Blocked tests are labeled blocked, with the missing binary/credential named.

## Layers

### 1. Unit tests (pytest, backend)
- Path validation: project root containment, extension whitelist, `.insv` rejection, slug collision.
- Job options validation: pace/music_mode combinations, licensed+commercial conflict, music_path presence rules.
- Job state transitions: legal/illegal transitions, cancel semantics (queued vs running), one-active-job-per-project constraint.
- Artifact registration: only paths resolving inside a project root; validation gating.
- Idempotency helpers (cancel twice, duplicate artifact events).

### 2. API tests (pytest + httpx/TestClient against a temp SQLite DB)
- Health endpoint shape and failure modes (bad suite path → 503).
- Project create/list/get; 409 on name/slug collision.
- Media upload/copy + probe wiring (fixture clip); 415 on bad type.
- Job create → 202; status transitions observed via the test runner (real subprocess calls against the fixture clip only — no mocks for the happy path).
- Cancel endpoint idempotency; log tail endpoint with offsets.

### 3. Tool-adapter tests
- Argument-array construction: every adapter builds the exact documented CLI (snapshot the argv), never a shell string.
- Exit-code handling: adapter maps exit 1 + printed reason to a structured failure; timeout kills the process tree.
- **Fixture media:** generate a tiny synthetic clip at test-session start with ffmpeg (`testsrc2` + sine audio, ~6 s, 640×360) into a temp dir — the same proven synthetic approach the suite itself was tested with. Cache it per test run, never commit it.

### 4. Integration test (the real proof)
- Full M1 flow in a scratch projects root: create project → copy fixture clip → run `fast_reel` job → assert `FINAL/instagram_reels/*.mp4` exists, `REPORTS/fast-run.json` parses, `project_state.py check` reports sources intact, app DB rows consistent.
- Repeat once with the **user's real ride clip** as a manually recorded E2E run (not in the automated suite — real footage is a genuine test per `docs/08`).

### 5. Manual smoke test (documented checklist, run per milestone)
1. Start backend + frontend with documented commands.
2. Create a project; import a clip; probe warnings visible.
3. Launch fast_reel job with no music; watch stages progress.
4. Close the browser mid-job; reopen; job state intact.
5. Preview the final artifact in the UI.
6. Force a failure (empty INPUT/, or missing audio clip) and confirm the error path and log visibility.
7. Confirm `INPUT/` and `REFERENCES/` byte-identical after the session (`project_state.py check`).

## Environment & commands (to be recorded per run)

Record in `TESTING_STRATEGY.md` itself or session notes: exact commands, Python/Node versions, OS, pass/fail, duration, and known limitations. Frontend gets `npm run lint`/`tsc --noEmit` plus manual checks in M1; component tests deferred until there is meaningful UI logic.

## Later milestones (registered now, implemented then)

- M3: provider secrets never in responses/logs (redaction tests); connection-test failure modes.
- M5: n8n webhook failure injection; duplicate-submit prevention via idempotency key.
- M6: schedule recovery across restart; wrong-clock edge cases; `Asia/Manila` DST-free sanity check.

## CI

None for M0/M1 (local-first single-machine project). Revisit if a second machine or contributor appears.
