# Motovlog AI Studio — Implementation Plan

**Purpose:** Build a local-first desktop-style web application around the existing Motovlog Production Suite. The app should make video production manageable through a project dashboard, guided controls, and eventually an AI chat interface. It should reuse the suite's Python tools, skills, schemas, and workflow rather than rewriting its video-processing logic.

**Primary developer agent:** OpenCode using the user's configured GLM model.  
**Working mode:** Inspect first, implement in small verified milestones, and keep Git commits/checkpoints.  
**Default timezone:** `Asia/Manila`.  
**Initial priority:** Prove that one test video can be processed locally through the existing tools before adding chat, social publishing, or complex multi-agent orchestration.

---

## 1. Product vision

Create **Motovlog AI Studio**, a local application that lets the user:

1. Create or open a production project.
2. Import motorcycle footage and inspect its media properties.
3. Generate or edit a production brief.
4. Run the existing production pipeline with visible stage status and logs.
5. Preview outputs and review quality-control results.
6. Request revisions and rerun appropriate stages.
7. Approve the final output.
8. Later, publish now or schedule publication to YouTube, Instagram, or both through n8n.
9. Interact with the system through both ordinary controls and an AI chat panel.
10. Configure supported AI providers without coupling the app to a single model vendor.

The application should work locally even when the browser tab is closed, provided the computer and required services remain running. Jobs and schedules must be persisted so they can recover after a restart. The first milestone does **not** include publishing or background scheduling.

## 2. Existing suite: inspect and reuse

The repository supplied by the user is the source of truth. The updated archive appears to contain the `motovlog-production-suite-full/` tree, including:

- `skills/`: director, colorist, fast workflow, QC, reel editor, social formatter, sound engineer, plus their reference material and scripts.
- `shared/tools/`: project initialization/state, media probing, QC measurement, grading, color analysis, grade planning, preview rendering, platform export, fast workflow, artifact validation, shared helpers, and adapters.
- `shared/schemas/`: JSON schemas for project state and production artifacts.
- `docs/`: getting started, architecture, skills, integration, artifacts/state, tool layer, workflows, troubleshooting, and extension guidance.
- `examples/45s-instagram-reel/`: an example project and artifacts.

Before writing application code, inspect the actual extracted repository. Confirm the paths, dependencies, entry points, script arguments, expected working directory, output artifacts, and current test coverage. These listed components are an inspection guide, not permission to assume every file works exactly as expected.

**Reuse policy**
- Reuse existing Python scripts for media operations wherever practical.
- Treat existing schemas and artifacts as the contract for production data.
- Keep the skill/reference content available to the orchestration layer.
- Do not replace working FFmpeg/Python functionality with an LLM.
- Do not let the LLM directly invent successful job states or skip required validation.
- If a component is missing or broken, document evidence and propose the smallest fix before redesigning it.

## 3. Proposed architecture

Start as a single local application with clear boundaries; do not start with a distributed microservice architecture.

### Frontend
- React + TypeScript.
- Project list/detail pages, media import, production stages, logs, preview/review, settings.
- Responsive desktop-first layout.
- Chat panel can be added after the production pipeline is proven.
- Buttons/forms remain available for all important actions; chat is not the only control path.

### Backend
- Python + FastAPI.
- Owns project/job state, input validation, stage orchestration, logs, settings, and API endpoints.
- Launches existing tools through a controlled Python subprocess or imported-module adapter, whichever is safer after inspection.
- Streams job progress to the UI using Server-Sent Events or WebSockets only if needed; choose the simpler reliable option.
- Enforces timeouts, cancellation, path validation, and clear error reporting.

### Processing layer
- Existing suite tools and FFmpeg.
- Run jobs in a worker/background process so closing the browser does not stop a job.
- Every stage records start/end time, status, input/output artifact paths, and failure details.
- Store durable state outside ephemeral browser memory.

### Persistence
- Choose SQLite for the first local MVP unless repository inspection reveals a strong reason to use PostgreSQL immediately.
- Define a repository/service interface so moving to PostgreSQL later is possible without rewriting the application.
- Persist projects, media assets, jobs, stage attempts, approvals, provider settings metadata, and (later) publishing jobs.
- Store large media files on disk; store metadata and relative paths in the database.
- Never store secrets as ordinary plaintext database fields.

### Packaging and launch
- Docker Compose may be used if it materially simplifies the environment, but do not introduce Docker solely for appearance.
- Later provide a Windows launcher/packaging path that starts the required local services and opens the UI.
- The app must show clear service health and startup errors.
- Do not attempt final `.exe` packaging until the local development workflow is stable.

### Future publishing integration
- n8n is responsible for publishing/scheduling integration, not for core video editing.
- The app records an approved publish request and sends a validated payload to n8n.
- Future publishing must be idempotent, track platform-specific status, handle retries safely, and prevent duplicate posts.
- Local media delivery to n8n must be designed securely; do not expose arbitrary local folders or create unauthenticated public file servers.
- Scheduling must use `Asia/Manila` by default and store timestamps unambiguously.

## 4. Core data model (initial proposal)

Keep the model small and revise it after repository inspection.

- **Project:** id, name, status, created_at, updated_at, root_path, brief/artifact references.
- **MediaAsset:** id, project_id, original_path, managed_path if copied, file metadata, probe result, created_at.
- **Job:** id, project_id, job_type, status, requested options, created_at, started_at, finished_at, cancellation_requested, error summary.
- **StageRun:** id, job_id, stage_name, status, started_at, finished_at, input references, output references, log path, error details, attempt.
- **Artifact:** id, project_id, job_id, type, path, version, validation status, created_at.
- **Approval:** id, project_id, artifact_id, decision, notes, created_at.
- **ProviderConfig:** provider name, endpoint/model metadata, enabled status; secret stored through an OS credential store or another reviewed secure local mechanism.
- **PublishJob (later):** project/artifact, target platforms, publish-or-schedule mode, scheduled timestamp, per-platform state, external job ids, idempotency key, retry metadata.

Use database migrations from the beginning. Do not store full video binaries in the database.

## 5. API outline

Confirm the API contract after inspection; do not implement all endpoints at once. A likely initial set:

- `GET /api/health`
- `GET /api/projects`
- `POST /api/projects`
- `GET /api/projects/{project_id}`
- `POST /api/projects/{project_id}/media`
- `GET /api/projects/{project_id}/media`
- `POST /api/projects/{project_id}/jobs` — create a production job
- `GET /api/jobs/{job_id}` — status and stage summary
- `POST /api/jobs/{job_id}/cancel`
- `GET /api/jobs/{job_id}/events` — progress stream or polling alternative
- `GET /api/projects/{project_id}/artifacts`
- `GET /api/artifacts/{artifact_id}/preview` — only for validated, authorized local artifacts
- `GET /api/settings/providers`
- `POST /api/settings/providers/test` — later, after provider support is scheduled

Validate all IDs, input paths, file types, and options. Do not expose arbitrary filesystem read/write endpoints.

## 6. Production workflow

Implement the smallest workflow supported by the actual suite. Confirm exact stage names and dependencies from the existing docs and code.

Expected conceptual flow:

1. Create project.
2. Import a test video.
3. Probe media and validate input.
4. Create/load a production brief.
5. Generate or load stage plans/artifacts using existing tools and the chosen orchestration approach.
6. Run applicable edit/audio/color/preview/export steps.
7. Run QC and validate required artifacts.
8. Mark job successful only when required outputs exist and validation passes.
9. Display output paths, preview, stage statuses, and logs.
10. Allow a user to retry a failed stage or rerun a job safely.

Do not assume every example project can be run without changes. Use the supplied example to understand expected artifacts, then test with a real, user-selected sample video. Keep the original input unmodified. Never overwrite user media without explicit confirmation.

## 7. AI provider abstraction (later milestone)

Design a provider interface rather than scattering provider-specific code throughout the application. Candidate providers include Z.ai GLM, OpenAI, and Anthropic Claude, subject to the user's actual access rights and each provider's current terms, endpoints, authentication method, and billing.

Provider abstraction should cover:
- provider identifier and configuration;
- model identifier;
- endpoint/base URL where applicable;
- secure credential retrieval;
- connection test and clear error messages;
- request/response normalization;
- timeout, retry, and rate-limit handling;
- capability metadata where providers differ.

**Important:** Do not assume a consumer subscription or coding-plan subscription automatically grants general-purpose API access to a standalone application. During provider integration, verify the current official documentation and permitted usage for the specific plan. Never hardcode a secret or commit credentials. Never send provider keys to the React browser.

The LLM can help interpret creative requests and propose stage plans. Backend code must validate structured outputs against schemas and decide which tools may run. Require explicit user approval for destructive or externally visible actions.

## 8. Chat and voice

Chat is a planned feature, but it should not block the first production milestone.

- Add text chat after a basic production run works.
- Chat messages are requests, not authoritative state.
- The backend remains the source of truth for project/job state.
- Convert user requests into validated structured actions.
- Ask follow-up questions when a request lacks required settings.
- Show the user which action will run, its expected output, and any relevant cost/risk before execution.
- Keep manual controls available.
- Treat voice as a later, separate input/output layer; it should call the same validated command interface as text chat.

Example future request: “Create a 60-second cinematic motorcycle reel from this footage and prepare it for Instagram Reels.” The system should turn this into a reviewable brief and validated job options, not silently publish it.

## 9. Publishing and scheduling (later milestone)

Do not implement until local processing, review, and approval are reliable.

Expected flow:
1. User reviews the finished artifact and QC report.
2. User approves the exact version.
3. User chooses **Publish now** or **Schedule**.
4. User selects Instagram, YouTube, or both and supplies platform-required metadata.
5. Backend validates the request and submits it to n8n.
6. Persist the request and returned identifiers.
7. Background worker monitors status and handles safe retries.
8. Prevent duplicate posts using stable idempotency keys and per-platform state.
9. On restart, recover pending jobs and report anything that requires user action.

Publishing must never happen merely because an AI suggested it. Approval must refer to a specific artifact version and target platform(s). Keep platform credentials in their intended secure integration, not in chat messages or logs.

## 10. Security and reliability requirements

- Bind local services to loopback by default; do not expose them to the public internet.
- Validate uploaded files and restrict filesystem operations to configured project/media directories.
- Avoid shell-command construction from raw user or model text; use argument arrays and validated options.
- Redact tokens, API keys, and sensitive headers from logs.
- Store secrets using the OS credential manager when available; document any fallback and its limitations.
- Use timeouts, cancellation, bounded retries, and useful error messages.
- Keep original input media unchanged.
- Write outputs to controlled project directories with versioned filenames.
- Make job execution and future publishing idempotent where possible.
- Use structured logs and preserve a concise failure summary for troubleshooting.
- Never claim a test passed unless the command was actually run and its result inspected.

## 11. Development rules for OpenCode/GLM

1. **Inspect before coding.** Read the README and relevant docs; inventory tools, schemas, dependencies, and example workflow.
2. Create `IMPLEMENTATION_PLAN.md` (this file) in the repository root and maintain it as the project evolves.
3. Before implementation, create/update:
   - `ARCHITECTURE.md`
   - `API_CONTRACTS.md`
   - `DATABASE_SCHEMA.md`
   - `TASKS.md`
   - `TESTING_STRATEGY.md`
   - `DECISIONS.md`
4. First report what exists, what is runnable, and what must be changed. Cite exact file paths in the report.
5. Propose a concise implementation sequence and wait for confirmation only if a material product decision is required. Otherwise begin the first milestone.
6. Work in small tasks. Before editing, state the goal and files expected to change.
7. Run relevant tests or commands after each change; report actual results and unresolved issues.
8. Do not rewrite existing suite components unless there is evidence the current implementation cannot be reused.
9. Keep the main branch stable; use Git commits or a feature branch. Never discard user changes.
10. Do not add multiple agents yet. First map the codebase and establish contracts. Later, delegate only independent tasks and assign explicit file ownership.
11. If blocked by missing credentials, a missing media sample, or a platform requirement, implement a safe stub/interface and document the needed user action instead of fabricating success.
12. At the end of each milestone, update this plan and `TASKS.md` with completed items, test evidence, and next steps.

## 12. Milestones and acceptance criteria

### Milestone 0 — Repository reconnaissance
**Work**
- Extract/inspect the updated archive and confirm the actual project root.
- Read README and docs, especially architecture, tool layer, workflows, troubleshooting, and artifact/state guidance.
- Inventory Python entry points, dependencies, schemas, external binaries, and expected working directories.
- Run only safe, available baseline checks; do not launch unknown destructive operations.
- Create the architecture/API/data/testing/task/decision documents.

**Acceptance**
- A short report maps the existing workflow and names exact scripts and dependencies.
- The team knows how to run one existing example or has documented a specific blocker.
- No application rewrite has happened before this inventory.

### Milestone 1 — Local processing proof
**Status: COMPLETE (2026-10-22).** Evidence in `TASKS.md` (M1 acceptance) and `CHANGELOG.md`. Real-clip E2E succeeded; 18 backend tests passing. As-built note: stages are `probe | fast_run | validate`; media import is path-based (multipart deferred).
**Work**
- Create the minimal FastAPI backend and React/TypeScript frontend, using a simple maintainable project layout.
- Add health check and basic project creation/listing.
- Import/select a sample video and call the existing media probe.
- Create a background job runner and visible stage/job status.
- Execute the smallest meaningful existing production workflow supported by the suite.
- Display logs, output artifacts, and a preview where feasible.
- Add a small automated test set and a manual smoke-test guide.

**Acceptance**
- The app starts locally using documented commands.
- A user can create a project and select/import a valid test video.
- The existing tools are invoked through the app without changing the original input.
- A job can run while the browser is closed and the backend remains running.
- Success is reported only after expected output artifacts exist and validations pass.
- Failure state and useful logs are visible and can be used to troubleshoot.
- At least one end-to-end test run is recorded with actual output.

**Do not add yet:** chat, multi-agent orchestration, publishing, scheduling, final Windows packaging.

### Milestone 2 — Production dashboard and review
**Status: COMPLETE (2026-10-22).** Job history, retry/rerun (new job per D11), versioned outputs (`master_mix` + `final_video`, D12), approvals with notes and file snapshots, and measurement-only QC (`qc_check`, D13). Verified live on the real project; 23 backend tests passing. Evidence in `TASKS.md` and `CHANGELOG.md`.
- Show projects, assets, job history, stages, artifacts, logs, and QC results.
- Add preview, approval/rejection notes, and safe retry/re-run controls.
- Version outputs and protect source footage.
- Acceptance: a user can inspect and approve a specific output version without editing files manually.

### Milestone 3 — AI provider foundation
**Status: COMPLETE (2026-10-22).** Backend-only provider interface (zai_glm/openai/anthropic), keyring-only secrets, masked config API, connection test with redaction. Provider requirements verified from official docs first; Coding Plan keys ruled out for general API use per Z.ai's own terms (D14–D15). 34 tests passing; live 401 path verified against api.z.ai. A green success test awaits the user's Standard API key (Settings page).
- Implement a backend-only provider interface and secure settings path.
- Verify the selected provider's current official API/plan requirements before implementation.
- Add a connection test and safe, redacted diagnostics.
- Acceptance: configured provider test succeeds or provides an accurate actionable failure; secrets never appear in frontend responses or logs.

### Milestone 4 — AI-assisted production and text chat
**Status: COMPLETE (2026-10-22).** Chat proposes one validated action at a time (`create_fast_job`/`qc_check`); nothing executes without explicit user confirmation; invalid model output is inert (D17). Acceptance met in tests (fake provider); live use requires a working provider key.

### Milestone 5 — Publishing through n8n
**Status: COMPLETE (2026-10-22).** Approval-gated, idempotent, secret-authenticated webhook publishing with dry-run, retries, per-platform state, and result callbacks (D18). Verified with a fake n8n server in tests; point `STUDIO_N8N_WEBHOOK_URL` at a real workflow to go live.

### Milestone 6 — Background scheduler and restart recovery
**Status: COMPLETE (2026-10-22).** Scan-based scheduler (15 s + at startup) with Asia/Manila default, overdue reporting in health, and explicit interrupted-submission recovery (D19).

### Milestone 7 — Windows launcher and packaging
**Status: COMPLETE (2026-10-22).** Single-port app (backend serves built frontend) with `scripts/start-studio.ps1` / `stop-studio.ps1`, startup checks, and documented ops. .exe packaging deferred by design (D20). Launcher flow verified live.

### Milestone 8 — Optional voice and specialist agents
**Status: CLOSED (2026-10-22).** Voice not implemented (optional, no demand); no specialist agents added — the validated chat action interface is the extension seam (D20).

### Milestone 9 — Unified runtime and lifecycle management (added 2026-10-28, user-initiated)
**Status: COMPLETE (2026-10-28).** One shortcut (`start-platform.cmd`) starts studio + native n8n, health-gated, idempotent; `stop-platform.cmd` stops only demonstrably-owned processes in reverse order, refusing to interrupt active renders without explicit confirmation. Publishing stays opt-in per launch via a URL-only marker + credential-store secret (D21–D22). Docker deferred indefinitely; no logon auto-start; no .exe. Verified by `scripts/test-platform.ps1` — **35/35 lifecycle assertions** plus **50/50 backend tests**; data preservation (E:\Reels, app.db, Credential Manager, suite, ~/.n8n) asserted in every run.

## 13. Testing strategy

At minimum, add:
- Unit tests for path validation, job state transitions, schema validation, and idempotency helpers.
- API tests for project/job endpoints and error cases.
- Tool-adapter tests using small fixtures or mocked subprocess calls.
- Integration test for a supported workflow with a small sample video.
- Manual smoke test for startup, media selection, job progress, output preview, and error handling.
- Later tests for provider secrets redaction, n8n webhook failures, schedule recovery, and duplicate prevention.

Record actual commands, environment, pass/fail, and known limitations. If a required binary or credential is unavailable, label the test blocked rather than passed.

## 14. Initial instruction to give OpenCode

Paste the following as the first task after opening the extracted updated suite in OpenCode:

> Read `IMPLEMENTATION_PLAN.md` completely and inspect the existing repository before making code changes. The updated Motovlog Production Suite is the foundation; reuse its Python tools, skills, schemas, documentation, and artifacts wherever practical.
>
> Start with Milestone 0 only. Report the actual repository structure, the existing end-to-end workflow, exact runnable entry points, dependencies and external binaries, how the example project is meant to run, and any blockers. Reference exact file paths. Do not guess, do not claim commands passed unless you ran them, and do not rewrite the existing pipeline.
>
> Create or update `ARCHITECTURE.md`, `API_CONTRACTS.md`, `DATABASE_SCHEMA.md`, `TASKS.md`, `TESTING_STRATEGY.md`, and `DECISIONS.md` based on what you verified. Identify the smallest safe route to Milestone 1: a local app that can process one test video through the existing tools. Keep chat, multi-agent orchestration, publishing, scheduling, and final Windows packaging out of Milestone 1.
>
> Then summarize findings, proposed file layout, commands to run, risks, and the exact acceptance tests for Milestone 1. Do not implement Milestone 1 until the reconnaissance report is complete. Preserve existing user files and changes.

## 15. Definition of done for the first usable version

The first usable version is not the entire vision. It is a local app that can:
- start reliably;
- create a project;
- select/import a test video;
- run a supported existing workflow;
- show progress and useful logs;
- produce and validate an output;
- preview the result;
- preserve source media;
- recover a job's status after the browser closes or refreshes.

Only after this works should development move to the AI chat, provider setup, publishing, and packaging.


## 16. Change documentation and Git audit trail

Keep the project understandable and recoverable as OpenCode makes changes. Documentation and Git history are part of the implementation, not optional cleanup.

### Documentation to maintain

- **`CHANGELOG.md`** — record user-visible features, fixes, behavior changes, and notable internal changes. Group entries by date or version where practical.
- **`TASKS.md`** — track pending, in-progress, blocked, and completed work. Include the next concrete action and any user action needed.
- **`DECISIONS.md`** — record important technical/product decisions, the context, alternatives considered, rationale, and consequences. Do not silently reverse an existing decision; document why it changed.
- **`TESTING_STRATEGY.md`** — maintain the test approach and commands. Record actual test runs, results, environment notes, and limitations. Never mark an unrun test as passed.
- **`IMPLEMENTATION_PLAN.md`** — update milestone status, acceptance criteria, verified findings, blockers, and next steps as the plan evolves.
- **`SESSION_NOTES.md`** (or dated notes under `docs/session-notes/`) — use concise notes at the end of a substantial work session when useful: what changed, files touched, commands run, results, unresolved issues, and the next recommended step.

Create missing files when they become relevant. Keep notes factual and concise; avoid copying large amounts of source code into documentation.

### Required workflow for meaningful changes

1. Before editing, state the task goal, expected files to change, and the acceptance check.
2. Inspect the working tree and existing user changes first. Do not overwrite, discard, or reformat unrelated work.
3. Implement one small, coherent change at a time.
4. Run the relevant tests, validation commands, or manual checks. Record the exact commands and observed outcomes.
5. Review the diff for correctness, accidental changes, secrets, generated media, and unrelated edits.
6. Update the relevant documentation and task status before considering the task complete.
7. Summarize what changed, what was tested, what passed or failed, what remains blocked, and the next step.

### Git checkpoint policy

- Check whether the repository is already under Git before initializing or changing repository setup.
- Before work, inspect `git status` and the current branch. Preserve existing uncommitted changes.
- Use small, descriptive commits for coherent, verified milestones or checkpoints. Do not commit broken work merely to create a checkpoint; if a checkpoint is needed before a risky change, clearly label it and record its status.
- Before each commit, inspect the staged diff and confirm that it contains only intended files.
- Never commit API keys, passwords, access tokens, private footage, personal data, large generated video files, caches, or other build artifacts. Update `.gitignore` where appropriate, without hiding source files that belong in version control.
- Do not rewrite published history, force-push, delete branches, or change remotes as part of routine work.
- Do not push to a remote repository unless a remote is configured, the destination has been checked, and the user has explicitly authorized the push.
- If Git is unavailable or the folder is not a repository, report that fact and propose the smallest safe setup. Do not claim a commit exists unless its success is confirmed.
- At the end of each milestone, report the relevant commit hash if a commit was created; otherwise explain why no commit was made.

### Minimum completion report

For each milestone or substantial task, provide:
- **Completed:** the concrete changes made.
- **Files changed:** the main paths created or edited.
- **Verification:** exact commands/checks run and their actual results.
- **Git:** branch and commit hash if applicable; otherwise current checkpoint status.
- **Open issues:** failures, limitations, assumptions, or user actions still required.
- **Next step:** the smallest useful action to continue.


---

**Operating principle:** Build a reliable production engine first, then add conversational control and automation around it. The user should not need to debug code independently; the AI coding agent should investigate and propose fixes, while the user runs guided tests and confirms real-world behavior.
