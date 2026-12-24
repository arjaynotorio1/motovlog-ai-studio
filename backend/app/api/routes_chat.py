import base64
import json
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from ..agent import tools as agent_tools
from ..agent.jsonutil import compact_json, extract_json_dict
from ..db import get_db
from ..models import (
    Approval, Artifact, ChatExecution, ChatExecutionAction, ChatMessage, Job,
    MediaAsset, Project, PublishJob, PublishResult, new_id, utcnow_iso,
)
from ..providers import clients
from ..schemas import QCJobOptions  # noqa: F401  (kept for backwards-compatible imports)
from .helpers import error
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api", tags=["chat"])

CHAT_HISTORY_LIMIT = 20
MAX_STEPS = 6
TOOL_RESULT_LIMIT = 14000
ALLOWED_EDIT_OPS = agent_tools.ALLOWED_EDIT_OPS
ACTION_TYPES = agent_tools.READ_TOOLS | agent_tools.AUTO_ACTIONS | agent_tools.PROPOSED_ACTIONS

# Backwards-compatible name (routes_media_ext imports _resolve_provider from here).
_resolve_provider = agent_tools.resolve_provider
resolve_provider = agent_tools.resolve_provider

SYSTEM_PROMPT = """You are the AI Director inside AI-VID Production Suite, a local app that turns motorcycle ride footage into social media reels. You have real tools: you can read the project's state, logs, QC reports, artifacts and renders, and you can perform the app's actions (timeline editing, rendering, fast reels, QC, captions, approvals, dry-run publishing, job control, media management).

How you work:
- Every response is ONLY a JSON object, no markdown fences, no prose outside it, exactly:
  {"reply": "<short text for the user>", "question": "<clarifying question or null>", "action": <one action object or null>}
- When you need information (job status, logs, QC, artifacts, health, timeline, footage analysis, a render inspection), set action to a READ tool below. The app runs it immediately and sends you a `TOOL RESULT ...` message; then call another tool or give your final answer with action null. Never say you cannot check something - call the tool.
- When you want to change something, set action to an AUTO action. The app executes it and sends the result back; you may then chain another action (for example trim -> render -> QC) or write the final reply with action null.
- CONFIRM actions are not executed immediately: the app shows them to the user with a "Run this" button. Use them for approvals, publishing and deletions only.
- Never repeat an action that already succeeded; check the TOOL RESULT first. Never invent ids, filenames, scores or log lines: use only values from the project state and tool results.
- Keep `reply` concise. If a load-bearing detail is missing, ask in `question` with action null.

READ tools (auto-run, read-only):
- {"type":"get_project_state"} -> fresh jobs, artifacts, approvals, publish jobs, health.
- {"type":"get_jobs","status":"active|failed|succeeded|...","limit":10}
- {"type":"get_job","job_id":"<id>"} -> stages, timing, error.
- {"type":"get_job_log","job_id":"<id>","tail_bytes":8000} -> tail of that job's log.
- {"type":"get_app_logs","lines":120} -> project events, REPORTS json, recent app log tails.
- {"type":"get_qc_report","artifact_id":"<optional>"} -> parsed QC scores/defects of the latest (or given) QC report.
- {"type":"get_render_report"} -> latest fast-run/timeline reports and output artifacts.
- {"type":"get_artifacts","limit":15}, {"type":"get_publish_jobs","limit":10}, {"type":"get_health"}, {"type":"get_timeline"}
- {"type":"get_analysis","asset_id":"<optional>"} -> footage understanding (vision summary, scene cuts).
- {"type":"find_pauses","asset_id":"<optional>","noise_db":<-60..-10 default -35>,"min_pause_s":<0-5 default 1>} -> silencedetect pause intervals per clip (use to remove long pauses).
- {"type":"inspect_render","artifact_id":"<optional>","frames":6} -> samples frames of the latest final render, scene cuts, near-duplicate frames, and a vision-model review (use for "why is a scene repeated", "check the final").

AUTO actions (executed immediately):
- {"type":"edit_timeline","operations":[...],"expected_revision":<optional cursor>} edits the CURRENT timeline version (pass expected_revision from project state to guard against concurrent edits). Allowed ops (plain JSON objects):
    {"op":"add_clip","asset_id":<media asset id>,"in_s":<sec>,"duration_s":<sec>,"timeline_start_s":<sec>,"track_id":<optional video/overlay track id>}
    {"op":"move_clip","clip_id":<id>,"timeline_start_s":<sec>}
    {"op":"trim_clip","clip_id":<id>,"in_s":<sec>,"duration_s":<sec>}
    {"op":"split_clip","clip_id":<id>,"at_s":<timeline seconds>}
    {"op":"delete_clip","clip_id":<id>}
    {"op":"duplicate_clip","clip_id":<id>,"timeline_start_s":<optional sec>}
    {"op":"add_title","text":<string>,"timeline_start_s":<sec>,"duration_s":<sec>,"style":{"position":"center|top|bottom","color":"#rrggbb","size_px":<12-240>}}
    {"op":"update_title","clip_id":<id>,"text":<optional>,"style":<optional>,"duration_s":<optional>,"timeline_start_s":<optional>}
    {"op":"set_transition","clip_id":<id>,"edge":"in|out","type":"fade|none","duration_s":<sec>}
    {"op":"add_effect","clip_id":<id>,"type":"brightness|contrast|saturation|grayscale|blur|vignette|temperature|sharpen","value":<number>}
    {"op":"remove_effect","clip_id":<id>,"effect_id":<id>}
    {"op":"set_track","track_id":<id> OR "track_kind":<kind>,"muted":<bool>,"hidden":<bool>,"locked":<bool>,"solo":<bool>,"volume":<0-3>,"duck":<bool>,"name":<optional>,"height":<36-160>}
    {"op":"add_track","kind":"video|overlay|title|audio_music","name":<optional>}
    {"op":"remove_track","track_id":<id>}
    {"op":"set_music","file":<filename from the AUDIO/music list>,"timeline_start_s":<sec>,"duration_s":<sec>,"volume":<0-3>,"fade_in_s":<sec>,"fade_out_s":<sec>}
    {"op":"set_framing","mode":"fill|fit","zoom":<1-3>,"offset_x":<-1..1>,"offset_y":<-1..1>}
    {"op":"set_speed","clip_id":<id>,"speed":<0.25-4.0>} (timeline duration stays duration_s; source consumed scales with speed)
    {"op":"group_clips","clip_ids":[<id>,<id>,...]} (group 2+ clips as one move/trim/delete unit)
    {"op":"ungroup_clips","clip_ids":[<id>,...] OR "group_id":<id>}
  Linked video + camera-audio clips must both be edited (include an op for each clip id). Clips on one track never overlap. Use ONLY ids from the project state.
- {"type":"undo_timeline","aspect":"<optional 9:16|16:9>"} / {"type":"redo_timeline","aspect":"<optional>"}
- {"type":"create_montage","asset_ids":["<id>",...],"clip_duration_s":<0.5-20 default 3>,"aspect":"<optional>"} -> build a sequential montage from selected clips (replaces video + camera-audio clips).
- {"type":"copy_aspect","from":"9:16","to":"16:9"} (or reverse)
- {"type":"set_active_aspect","aspect":"9:16|16:9"} -> switch the active edit variant without copying
- {"type":"render_timeline","aspect":"<optional>","platform":"<optional>"} -> queues a deterministic timeline render of that version.
- {"type":"create_fast_job","options":{"duration_s":<5-90>,"pace":"<slow|medium|fast>","music_mode":"<none|licensed|commercial>","music_file":<filename in AUDIO/music or null>,"preset":<"pure"|"balanced"|null>}} -> automatic reel from project INPUT/ browser-uploaded copies. Only use this when the project context says uploaded copies exist; for linked originals use edit_timeline + render_timeline instead.
- {"type":"qc_check","target":"latest_final"} -> runs QC on the latest final render.
- {"type":"cancel_job","job_id":"<id>"} / {"type":"retry_job","job_id":"<id>"}
- {"type":"refresh_analysis","asset_id":"<optional>"}
- {"type":"generate_caption"} -> writes a title/description/hashtags for the latest render.

CONFIRM actions (user must click "Run this"; use for sensitive/irreversible operations):
- {"type":"approve_artifact","artifact_id":"<optional, default latest final>","notes":"<optional>"}
- {"type":"reject_artifact","artifact_id":"<optional>","notes":"<optional>"}
- {"type":"publish","artifact_id":"<optional>","platforms":["instagram_reels"|"youtube_shorts"|"tiktok"|"youtube"],"title":"<optional>","description":"<optional>","hashtags":["<optional>"]}
  IMPORTANT: publishing is disabled in this build; publish requests are ALWAYS forced to mode "dry_run" (no upload happens). Never ask for live or scheduled publishing.
- {"type":"retry_publish","publish_job_id":"<id>"} / {"type":"cancel_publish","publish_job_id":"<id>"}
- {"type":"delete_media","asset_id":"<id>"} -> deletes the clip from the project and removes its timeline clips.
- {"type":"delete_project","delete_files":<bool, default false>} -> deletes the project; set delete_files true only if the user explicitly asked to delete the files on disk too.

Rules:
- Status/log/QC questions: call get_jobs/get_job/get_job_log/get_qc_report/get_app_logs first, then answer from the real data and quote concrete facts (job id, status, stage, error line, score).
- Always call the relevant tool (get_job_log, get_qc_report, inspect_render, get_publish_jobs, ...) when the user asks you to check, read or inspect something, even if an earlier chat turn mentioned similar results - the project state may have changed.
- Music is referenced by filename from the AUDIO/music list; never invent paths or files.
- Footage understanding comes from analysis summaries/tool results; if vision is unavailable, say so and do not claim to know what is on screen from the filename.
- For "is it running?" check get_jobs and get_job_log even if the last state looked finished.
- For "make a 45-second highlight": call find_pauses, select strong clips, create_montage with calculated clip_duration_s (~45 / number_of_clips, capped by source duration), then trim/refine with edit_timeline and render if asked.
- A clean flow for "tighten to N seconds": edit_timeline trim ops on the video clip and its linked camera-audio clip -> (if the user asked to render) render_timeline -> render a short final reply."""


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    provider_id: str | None = Field(default=None, max_length=64)


def _project_context(db: Session, project: Project, provider=None) -> str:
    assets = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)
    ).all()
    lines = [
        f"Project: {project.name} (platform {project.platform}, target duration {project.duration_s}s)",
    ]
    if assets:
        from ..editor import footage

        lines.append("Registered footage (referenced by asset_id; linked originals stay at their own path):")
        for a in assets:
            probe = json.loads(a.probe_json) if a.probe_json else {}
            mode = getattr(a, "storage_mode", "copy") or "copy"
            missing = not Path(a.managed_path).is_file()
            suffix = " [LINKED original]" if mode == "linked" else " [uploaded copy]"
            if missing:
                suffix += f" [MISSING - registered at {a.managed_path}]"
            lines.append(
                f"- asset_id={a.id} {Path(a.managed_path).name}: {probe.get('duration', '?')}s, "
                f"{probe.get('width')}x{probe.get('height')}, "
                f"audio={'yes' if a.has_audio else 'NO'}, codec={probe.get('vcodec') or '?'}{suffix}"
            )
            if missing:
                continue
            try:
                info = footage.cached_analysis(project, a)
                if info is not None:
                    scenes = [round(s, 1) for s in info.get("scenes") or []]
                    vis = info.get("vision") or {}
                    if vis.get("used") and vis.get("summary"):
                        descs = [
                            f"{sc.get('start_s')}-{sc.get('end_s')}s: {str(sc.get('description'))[:90]}"
                            for sc in (vis.get("scenes") or [])[:6]
                            if isinstance(sc, dict) and sc.get("description")
                        ]
                        extra = (" scenes: " + " | ".join(descs)) if descs else ""
                        lines.append(f"    analysis: vision='{str(vis['summary'])[:240]}'{extra} scene_cuts={scenes[:16]}")
                    else:
                        lines.append(
                            f"    analysis: vision unavailable ({str(vis.get('reason') or 'no vision provider')[:90]}); "
                            f"scene_cuts={scenes[:16]}"
                        )
                else:
                    active = db.scalars(
                        select(Job).where(
                            Job.project_id == project.id, Job.job_type == "analysis",
                            Job.status.in_(["queued", "running"]),
                        ).order_by(Job.created_at.desc()).limit(1)
                    ).first()
                    if active is not None:
                        lines.append(
                            f"    analysis: running in background (job {active.id[:8]}, status {active.status}); "
                            "editing and other requests can continue."
                        )
                    else:
                        lines.append(
                            "    analysis: not run yet; use get_analysis or refresh_analysis to queue it as a background job "
                            "(never run analysis inline in chat)."
                        )
            except Exception as exc:  # analysis is best-effort context
                lines.append(f"    analysis: unavailable ({type(exc).__name__})")
    else:
        lines.append("No footage registered yet (link an existing original file or upload a clip).")
    from ..editor import service as _music_service
    tracks = _music_service.music_list(project)
    if tracks:
        lines.append("Music tracks available (reference by filename in music_file / set_music):")
        for t in tracks[:12]:
            lines.append(f"- {t}")
    lines.extend(agent_tools.timeline_context_lines(db, project))

    jobs = db.scalars(
        select(Job).where(Job.project_id == project.id).order_by(Job.created_at.desc()).limit(5)
    ).all()
    if jobs:
        lines.append("Recent jobs (use get_job / get_job_log for details and logs):")
        for j in jobs:
            js = agent_tools._job_summary(db, j)
            stage = f" stage={js['current_stage']}" if js.get("current_stage") else ""
            log_s = " log=yes" if js.get("log_available") else " log=no"
            line = f"- job {j.id} {j.job_type} {j.status}{stage}{log_s}"
            if js.get("error"):
                line += f" — error: {js['error'][:220]}"
            lines.append(line)
    latest_final = db.scalars(
        select(Artifact).where(Artifact.project_id == project.id, Artifact.type == "final_video")
        .order_by(Artifact.created_at.desc()).limit(1)
    ).first()
    if latest_final:
        approved = db.scalars(
            select(Approval).where(
                Approval.artifact_id == latest_final.id, Approval.decision == "approved"
            ).limit(1)
        ).first()
        lines.append(
            f"Latest final render: artifact_id={latest_final.id} file={Path(latest_final.path).name} "
            f"created={latest_final.created_at} ({'approved' if approved else 'NOT yet approved'})"
        )
    else:
        lines.append("No final render yet.")
    latest_qc = db.scalars(
        select(Artifact).where(Artifact.project_id == project.id, Artifact.type == "qc_report")
        .order_by(Artifact.created_at.desc()).limit(1)
    ).first()
    if latest_qc:
        try:
            qc = json.loads(Path(latest_qc.path).read_text(encoding="utf-8"))
            lines.append(
                f"Latest QC report: artifact_id={latest_qc.id} overall={qc.get('overall_score')} "
                f"editing={qc.get('editing_score')} visual={qc.get('visual_score')} audio={qc.get('audio_score')} "
                "(use get_qc_report for full details)"
            )
        except (OSError, json.JSONDecodeError):
            pass
    from ..models import PublishJob

    pjobs = db.scalars(
        select(PublishJob).where(PublishJob.project_id == project.id).order_by(PublishJob.created_at.desc()).limit(3)
    ).all()
    if pjobs:
        lines.append("Recent publish jobs (dry-run only; publishing is disabled):")
        for pj in pjobs:
            lines.append(f"- {pj.id} mode={pj.mode} status={pj.status}")
    lines.append("Publishing is disabled in this build: publish requests are dry-run only and never call n8n.")
    return "\n".join(lines)


def _parse_model_output(text: str) -> tuple[str, str | None, dict | None, list[str]]:
    warnings: list[str] = []
    data = extract_json_dict(text, key_hints=("reply", "question", "action"))
    if data is None:
        return text, None, None, ["model reply was not valid JSON; no action was extracted"]
    reply = str(data.get("reply") or "").strip() or "(model returned no reply text)"
    question = data.get("question")
    question = str(question).strip() if question else None
    action_raw = data.get("action")
    if action_raw is None:
        return reply, question, None, warnings
    action, problem = agent_tools.validate_action(action_raw)
    if problem:
        warnings.append(f"proposed action dropped: {problem}")
        return reply, question, None, warnings
    if action and action.get("forced_dry_run"):
        warnings.append(
            "publishing is disabled in this build - the request was converted to a dry-run publish (nothing is uploaded)"
        )
    return reply, question, action, warnings


def _action_key(action: dict) -> str:
    key = {k: v for k, v in action.items() if k not in ("forced_dry_run",)}
    return compact_json(key)


@router.post("/projects/{project_id}/chat")
def chat(project_id: str, body: ChatRequest, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    provider = _resolve_provider(db, body.provider_id)
    defn, row, key = provider
    if defn is None:
        raise error(
            409, "no_provider",
            "no enabled AI provider with a stored key. Open Settings, add a Standard API key, "
            "enable the provider, and test the connection first.",
        )

    user_msg = ChatMessage(id=new_id(), project_id=project.id, role="user", content=body.message.strip())
    db.add(user_msg)
    db.commit()

    history_rows = db.scalars(
        select(ChatMessage).where(ChatMessage.project_id == project.id)
        .order_by(ChatMessage.created_at.desc(), ChatMessage.id).limit(CHAT_HISTORY_LIMIT)
    ).all()
    transcript = [
        {"role": m.role if m.role in ("user", "assistant") else "user", "content": m.content}
        for m in reversed(history_rows)
    ]
    system = SYSTEM_PROMPT + "\n\nCurrent project state:\n" + _project_context(db, project, provider=provider)

    actions: list[dict] = []
    warnings: list[str] = []
    tool_trail: list[dict] = []
    final_reply = ""
    final_question: str | None = None
    last_reply = ""
    last_action_key: str | None = None
    repair_attempted = False
    steps = 0

    while steps < MAX_STEPS:
        steps += 1
        attempts = 1 + max(0, min(5, int(getattr(row, "max_retries", 0) or 0)))
        result = None
        for attempt in range(attempts):
            result = clients.complete(
                protocol=defn.protocol,
                api_key=key,
                base_url=row.base_url,
                model=row.model,
                system_prompt=system,
                history=transcript,
                json_mode=True,
                timeout=float(getattr(row, "timeout_s", 60.0) or 60.0),
            )
            if result.ok:
                break
            if attempt + 1 < attempts and result.error_code in ("timeout", "unreachable", "http_error", "rate_limited"):
                import time as _time
                _time.sleep(min(1.5, 0.25 * (attempt + 1)))
                continue
            break
        if not result.ok:
            msg = result.error_message or "unknown provider error"
            if steps == 1:
                raise error(502, "provider_error", f"{defn.display} request failed ({result.error_code}): {msg}")
            warnings.append(f"provider error after tool step ({result.error_code}): {msg[:200]}")
            break
        raw = result.reply_preview or ""
        reply, question, action, parse_warnings = _parse_model_output(raw)
        syntax_failure = any(
            "not valid JSON" in w or "not a JSON object" in w for w in parse_warnings
        )
        if action is None and syntax_failure and not actions and not tool_trail and not repair_attempted:
            # The model answered in plain prose on its first step: ask it once to
            # reformat the reply as the required JSON object before giving up.
            repair_attempted = True
            transcript.append({"role": "assistant", "content": raw})
            transcript.append({
                "role": "user",
                "content": (
                    "Your previous reply was not valid JSON. Reply again with ONLY the JSON object "
                    '{"reply": "...", "question": null, "action": ...} and no text outside it.'
                ),
            })
            if steps < MAX_STEPS:
                continue
        if (
            action is None
            and syntax_failure
            and (actions or tool_trail)
        ):
            # After a tool/action step the model answered in plain text: that is a
            # perfectly good final answer, so drop the JSON warning and keep it.
            warnings = [w for w in warnings if w not in parse_warnings]
            final_reply = raw.strip() or reply
            final_question = None
            break
        warnings.extend(parse_warnings)
        last_reply = reply
        if action is None:
            final_reply = reply
            final_question = question
            break
        atype = action["type"]
        akey = _action_key(action)
        if akey == last_action_key:
            warnings.append(f"model repeated the same action ({atype}); stopped to avoid a loop")
            final_reply = reply
            final_question = question
            break
        last_action_key = akey

        if atype in agent_tools.READ_TOOLS:
            transcript.append({"role": "assistant", "content": raw})
            res = agent_tools.run_read_tool(db, project, action, provider=provider)
            ok = bool(res.get("ok"))
            tool_trail.append({
                "type": atype, "ok": ok,
                "summary": res.get("summary") or f"{atype} {'ok' if ok else 'failed'}",
            })
            transcript.append({
                "role": "user",
                "content": f"TOOL RESULT {atype}: {compact_json(res, TOOL_RESULT_LIMIT)}",
            })
            if question:
                final_question = question
            continue

        if atype in agent_tools.AUTO_ACTIONS:
            transcript.append({"role": "assistant", "content": raw})
            res = agent_tools.execute_auto(db, project, action, provider=provider)
            warnings.extend(res.get("warnings") or [])
            ok = bool(res.get("ok"))
            summary = res.get("summary") or ("ok" if ok else res.get("error") or f"{atype} failed")
            if ok:
                entry = {**action, "applied": True, "summary": summary, "result": res.get("result") or {}}
                if atype == "edit_timeline":
                    r = entry["result"]
                    entry["aspect"] = r.get("aspect")
                    entry["revision"] = r.get("revision")
                    entry["operations"] = r.get("operations") or []
                actions.append(entry)
            elif atype == "edit_timeline":
                err = res.get("error") or summary
                if err and err not in warnings:
                    warnings.append(err)
            else:
                err = res.get("error") or summary
                entry = {
                    **action, "applied": False, "failed": True,
                    "summary": summary, "result": {"ok": False, "error": err},
                }
                if err and err not in warnings:
                    warnings.append(err)
                actions.append(entry)
            tool_trail.append({"type": atype, "ok": ok, "summary": summary})
            transcript.append({
                "role": "user",
                "content": f"TOOL RESULT {atype}: {compact_json(res, TOOL_RESULT_LIMIT)}",
            })
            if question:
                final_question = question
            continue

        if atype in agent_tools.PROPOSED_ACTIONS:
            problem = agent_tools.precheck_proposed(db, project, action)
            if problem:
                transcript.append({"role": "assistant", "content": raw})
                warnings.append(f"{atype} not proposed: {problem}")
                tool_trail.append({"type": atype, "ok": False, "summary": f"{atype} rejected: {problem}"})
                transcript.append({
                    "role": "user",
                    "content": f"TOOL RESULT {atype}: {compact_json({'ok': False, 'error': problem})}",
                })
                continue
            actions.append({**action, "applied": False})
            tool_trail.append({"type": atype, "ok": True, "summary": f"Proposed: {atype} (needs confirmation)"})
            final_reply = reply
            final_question = question
            break

        warnings.append(f"unhandled action type '{atype}'")
        final_reply = reply
        final_question = question
        break

    if not final_reply:
        final_reply = last_reply or "(model returned no reply text)"
        if steps >= MAX_STEPS:
            warnings.append(f"stopped after {MAX_STEPS} tool steps")

    proposed = any(
        (not a.get("applied")) and (not a.get("failed")) and a.get("type") in agent_tools.PROPOSED_ACTIONS
        for a in actions
    )
    executed = any(a.get("applied") for a in actions)
    status = "proposed" if proposed else ("executed" if executed else "none")
    payload = {"actions": actions, "question": final_question, "warnings": warnings, "tool_trail": tool_trail}
    assistant_msg = ChatMessage(
        id=new_id(),
        project_id=project.id,
        role="assistant",
        content=final_reply,
        actions_json=json.dumps(payload, separators=(",", ":"), default=str)
        if (actions or final_question or warnings or tool_trail)
        else None,
        status=status,
    )
    db.add(assistant_msg)
    db.commit()
    return _message_out(assistant_msg, warnings)


def _encode_chat_cursor(created_at: str, message_id: str) -> str:
    return base64.urlsafe_b64encode(f"{created_at}\n{message_id}".encode("utf-8")).decode("ascii")


def _decode_chat_cursor(cursor: str) -> tuple[str, str]:
    try:
        raw = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("utf-8")
        created_at, message_id = raw.split("\n", 1)
        if not created_at or not message_id:
            raise ValueError
        return created_at, message_id
    except Exception:
        raise error(400, "bad_cursor", "before must be a valid chat pagination cursor")


@router.get("/projects/{project_id}/chat")
def chat_history(
    project_id: str,
    limit: int = Query(default=60, ge=1, le=200),
    before: str | None = Query(default=None),
    db: Session = Depends(get_db),
):
    """Newest page first internally, returned in chronological display order.

    Cursor pagination: pass `before=<older_cursor>` to load messages older than
    the current oldest page. Existing clients that ignore extra fields still
    receive the latest page plus all message payloads.
    """
    project = get_project_or_404(project_id, db)
    q = select(ChatMessage).where(ChatMessage.project_id == project.id)
    if before:
        b_created, b_id = _decode_chat_cursor(before)
        q = q.where(or_(
            ChatMessage.created_at < b_created,
            and_(ChatMessage.created_at == b_created, ChatMessage.id < b_id),
        ))
    rows = db.scalars(
        q.order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc()).limit(limit + 1)
    ).all()
    has_more = len(rows) > limit
    page = rows[:limit]
    page.reverse()
    older_cursor = _encode_chat_cursor(page[0].created_at, page[0].id) if has_more and page else None
    return {
        "messages": [_message_out(m) for m in page],
        "has_more": has_more,
        "older_cursor": older_cursor,
        "next_cursor": older_cursor,
        "limit": limit,
    }


@router.post("/projects/{project_id}/generate-caption")
def generate_caption(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    return agent_tools.caption_for_project(db, project)


def _execution_summary(
    execution: ChatExecution,
    rows: list[ChatExecutionAction],
) -> dict:
    return {
        "id": execution.id,
        "attempt": execution.attempt,
        "status": execution.status,
        "rollback_status": execution.rollback_status,
        "error": execution.error,
        "started_at": execution.started_at,
        "finished_at": execution.finished_at,
        "actions": [
            {
                "action_index": r.action_index,
                "action_type": r.action_type,
                "status": r.status,
                "error": r.error,
                "result": json.loads(r.result_json) if r.result_json else None,
                "started_at": r.started_at,
                "finished_at": r.finished_at,
            }
            for r in rows
        ],
    }


def _compensate_action(db: Session, project_id: str, action: dict, result: dict) -> tuple[str, str]:
    """Attempt a compensating rollback for a completed proposed action.

    Returns (status, detail) where status is rolled_back, not_possible or failed.
    Never returns rolled_back unless the compensating DB action committed.
    """
    atype = action.get("type")
    try:
        if atype in ("approve_artifact", "reject_artifact"):
            approval_id = result.get("approval_id")
            approval = db.get(Approval, approval_id) if approval_id else None
            if approval is None:
                return "rolled_back", "approval already absent"
            db.delete(approval)
            db.commit()
            return "rolled_back", f"removed approval {str(approval_id)[:8]}"
        if atype == "publish":
            job_id = result.get("publish_job_id")
            job = db.get(PublishJob, job_id) if job_id else None
            if job is None:
                return "rolled_back", "publish job already absent"
            if job.status != "dry_run":
                return "not_possible", f"publish job status is {job.status}; not deleting"
            db.execute(
                PublishResult.__table__.delete().where(PublishResult.publish_job_id == job.id)
            )
            db.delete(job)
            db.commit()
            return "rolled_back", f"removed dry-run publish job {str(job_id)[:8]}"
        return "not_possible", f"{atype} has no safe compensating rollback"
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        return "failed", f"rollback error: {type(exc).__name__}: {str(exc)[:180]}"


def _finish_execution(
    db: Session,
    msg: ChatMessage,
    payload: dict,
    actions: list,
    execution: ChatExecution,
    rows: list[ChatExecutionAction],
    *,
    status: str,
    error: str | None = None,
) -> dict:
    execution.status = status
    execution.error = error
    execution.finished_at = utcnow_iso()
    msg.status = status
    db.flush()
    summary = _execution_summary(execution, rows)
    payload["actions"] = actions
    payload["execution"] = summary
    msg.actions_json = json.dumps(payload, separators=(",", ":"), default=str)
    db.commit()
    return summary


@router.post("/chat/messages/{message_id}/execute", status_code=202)
def execute_message(message_id: str, db: Session = Depends(get_db)):
    msg = db.get(ChatMessage, message_id)
    if msg is None:
        raise error(404, "not_found", f"chat message {message_id} not found")
    if msg.role != "assistant" or not msg.actions_json:
        raise error(409, "nothing_to_execute", "this message proposes no actions")
    if msg.status in ("executed", "dismissed"):
        raise error(409, "already_handled", f"message status is '{msg.status}'")
    if msg.status == "executing":
        raise error(409, "execution_in_progress", "this message is currently executing; retry after it finishes")
    if msg.status not in ("proposed", "partial", "failed"):
        raise error(409, "already_handled", f"message status is '{msg.status}'")
    msg_id = msg.id
    project_id = msg.project_id
    payload = json.loads(msg.actions_json)
    actions = payload.get("actions") or []
    project = get_project_or_404(project_id, db)

    proposed_idx = [i for i, a in enumerate(actions) if isinstance(a, dict) and a.get("type") in agent_tools.PROPOSED_ACTIONS]
    if not proposed_idx:
        raise error(409, "nothing_to_execute", "this message proposes no confirmable actions")
    unresolved_idx = [i for i in proposed_idx if not actions[i].get("applied")]
    if not unresolved_idx:
        raise error(409, "already_handled", "all proposed actions are already applied")

    # Validate every unresolved proposed action before executing any of them.
    precheck_errors: list[str] = []
    for i in unresolved_idx:
        problem = agent_tools.precheck_proposed(db, project, actions[i])
        if problem:
            precheck_errors.append(f"action {i + 1} ({actions[i].get('type')}): {problem}")
    if precheck_errors:
        last_attempt = db.scalars(
            select(ChatExecution).where(ChatExecution.message_id == msg_id).order_by(ChatExecution.attempt.desc()).limit(1)
        ).first()
        attempt = (last_attempt.attempt + 1) if last_attempt else 1
        execution = ChatExecution(
            id=new_id(), message_id=msg_id, project_id=project_id, attempt=attempt,
            status="failed", error="; ".join(precheck_errors)[:2000],
            started_at=utcnow_iso(), finished_at=utcnow_iso(),
        )
        db.add(execution)
        db.flush()
        rows = []
        for i in proposed_idx:
            is_unresolved = i in unresolved_idx
            row = ChatExecutionAction(
                id=new_id(), execution_id=execution.id, action_index=i,
                action_type=str(actions[i].get("type") or "unknown"),
                action_json=json.dumps(actions[i], separators=(",", ":"), default=str),
                status="skipped" if (not is_unresolved or precheck_errors) else "pending",
                error="; ".join(precheck_errors)[:2000] if is_unresolved else "already applied in a prior attempt",
                result_json=json.dumps(actions[i].get("result") or {}, default=str) if actions[i].get("applied") else None,
                finished_at=utcnow_iso(),
            )
            db.add(row)
            rows.append(row)
        summary = _finish_execution(db, msg, payload, actions, execution, rows, status="failed", error="; ".join(precheck_errors)[:2000])
        raise error(409, "invalid_actions", "; ".join(precheck_errors)[:2000] + f" (execution {summary['id']})")

    last_attempt = db.scalars(
        select(ChatExecution).where(ChatExecution.message_id == msg_id).order_by(ChatExecution.attempt.desc()).limit(1)
    ).first()
    attempt = (last_attempt.attempt + 1) if last_attempt else 1
    execution = ChatExecution(
        id=new_id(), message_id=msg_id, project_id=project_id, attempt=attempt,
        status="running", started_at=utcnow_iso(),
    )
    db.add(execution)
    msg.status = "executing"
    db.flush()
    rows_by_index: dict[int, ChatExecutionAction] = {}
    for i in proposed_idx:
        action = actions[i]
        already_applied = bool(action.get("applied"))
        row = ChatExecutionAction(
            id=new_id(), execution_id=execution.id, action_index=i,
            action_type=str(action.get("type") or "unknown"),
            action_json=json.dumps(action, separators=(",", ":"), default=str),
            status="skipped" if already_applied else "pending",
            result_json=json.dumps(action.get("result") or {}, default=str) if already_applied else None,
            error="already applied in a prior attempt" if already_applied else None,
            finished_at=utcnow_iso() if already_applied else None,
        )
        db.add(row)
        rows_by_index[i] = row
    db.commit()

    jobs: list[dict] = []
    results: list[dict] = []
    succeeded: list[tuple[int, dict, dict]] = []
    project_deleted = False
    failure_error: str | None = None
    failure_index: int | None = None

    for i in unresolved_idx:
        action = actions[i]
        row = rows_by_index[i]
        row.status = "running"
        row.started_at = utcnow_iso()
        db.commit()
        res = agent_tools.execute_proposed(db, project, action)
        if res.get("project_deleted"):
            project_deleted = True
            result = res.get("result") or {}
            results.append({"type": action["type"], "ok": True, "summary": res.get("summary"), "result": result, "action_index": i})
            if result.get("job_id"):
                jobs.append({"job_id": result["job_id"], "job_type": result.get("job_type", "")})
            # Project cascade removed the message/journal along with the project.
            return {
                "message_id": msg_id, "status": "executed", "jobs": jobs,
                "results": results, "project_deleted": True,
            }
        if res.get("ok"):
            result = res.get("result") or {}
            row = db.get(ChatExecutionAction, row.id)
            row.status = "succeeded"
            row.result_json = json.dumps(result, default=str)
            row.finished_at = utcnow_iso()
            actions[i] = {
                **action, "applied": True, "executed": True, "failed": False,
                "rolled_back": False, "rollback_status": None,
                "summary": res.get("summary"), "result": result,
                "execution_status": "succeeded",
            }
            results.append({"type": action["type"], "ok": True, "summary": res.get("summary"), "result": result, "action_index": i})
            if action.get("type") in agent_tools.PROPOSED_ACTIONS:
                succeeded.append((i, action, result))
                if result.get("job_id"):
                    jobs.append({"job_id": result["job_id"], "job_type": result.get("job_type", "")})
            db.commit()
            continue

        # Action failed: record failure, stop batch, then attempt safe rollback of earlier successes.
        err = res.get("error") or res.get("summary") or "action failed"
        failure_error = err
        failure_index = i
        row = db.get(ChatExecutionAction, row.id)
        row.status = "failed"
        row.error = str(err)[:2000]
        row.finished_at = utcnow_iso()
        actions[i] = {
            **action, "applied": False, "failed": True, "rolled_back": False,
            "summary": res.get("summary"), "error": err,
            "result": {"ok": False, "error": err},
            "execution_status": "failed",
        }
        results.append({"type": action["type"], "ok": False, "error": err, "summary": res.get("summary"), "action_index": i})
        db.commit()

        # Mark unexecuted later actions as skipped in this journal attempt.
        for j in proposed_idx:
            if j <= i:
                continue
            pending_row = rows_by_index[j]
            if pending_row.status == "pending":
                pending_row.status = "skipped"
                pending_row.error = f"not executed after action {i + 1} failed"
                pending_row.finished_at = utcnow_iso()
        db.commit()

        rolled_ok = 0
        not_rolled = 0
        rollback_failed = 0
        executed_any_remains = False
        for si, saction, sresult in reversed(succeeded):
            comp_status, comp_detail = _compensate_action(db, project_id, saction, sresult)
            srow = rows_by_index[si]
            srow = db.get(ChatExecutionAction, srow.id)
            if srow is not None:
                merged_result = dict(sresult)
                merged_result["rollback"] = {"status": comp_status, "detail": comp_detail}
                srow.result_json = json.dumps(merged_result, default=str)
                if comp_status == "rolled_back":
                    srow.status = "rolled_back"
                elif srow.status not in ("rolled_back",):
                    srow.status = "succeeded"
            prev = actions[si]
            if comp_status == "rolled_back":
                rolled_ok += 1
                actions[si] = {
                    **prev,
                    "applied": False,
                    "rolled_back": True,
                    "rollback_status": comp_status,
                    "rollback_detail": comp_detail,
                    "previous_applied": True,
                    "execution_status": "rolled_back",
                }
            else:
                if comp_status == "failed":
                    rollback_failed += 1
                else:
                    not_rolled += 1
                executed_any_remains = True
                actions[si] = {
                    **prev,
                    "rolled_back": False,
                    "rollback_status": comp_status,
                    "rollback_detail": comp_detail,
                    "execution_status": "succeeded",
                }
            db.commit()
        if not succeeded:
            execution.rollback_status = "not_needed"
        elif rolled_ok == len(succeeded):
            execution.rollback_status = "succeeded"
        elif rolled_ok > 0:
            execution.rollback_status = "partial"
        elif rollback_failed > 0:
            execution.rollback_status = "failed"
        else:
            execution.rollback_status = "not_possible"
        final_status = "partial" if (executed_any_remains or any(a.get("applied") for a in actions)) else "failed"
        summary = _finish_execution(
            db, msg, payload, actions, execution, list(rows_by_index.values()),
            status=final_status, error=f"action {i + 1} ({action.get('type')}) failed: {err}"[:2000],
        )
        return {
            "message_id": msg_id, "status": final_status, "jobs": jobs,
            "results": results, "project_deleted": False, "execution": summary,
            "failure_index": failure_index, "rollback_status": execution.rollback_status,
        }

    summary = _finish_execution(
        db, msg, payload, actions, execution, list(rows_by_index.values()),
        status="executed", error=None,
    )
    return {
        "message_id": msg_id, "status": "executed", "jobs": jobs,
        "results": results, "project_deleted": False, "execution": summary,
    }


@router.post("/chat/messages/{message_id}/dismiss")
def dismiss_message(message_id: str, db: Session = Depends(get_db)):
    msg = db.get(ChatMessage, message_id)
    if msg is None:
        raise error(404, "not_found", f"chat message {message_id} not found")
    if msg.status not in ("proposed", "partial", "failed"):
        raise error(409, "already_handled", f"message status is '{msg.status}'")
    msg.status = "dismissed"
    db.commit()
    return {"message_id": msg.id, "status": msg.status}


def _message_out(m: ChatMessage, warnings: list[str] | None = None) -> dict:
    payload = json.loads(m.actions_json) if m.actions_json else {}
    return {
        "id": m.id,
        "role": m.role,
        "content": m.content,
        "actions": payload.get("actions") or [],
        "question": payload.get("question"),
        "status": m.status or "none",
        "warnings": warnings if warnings is not None else (payload.get("warnings") or []),
        "tool_trail": payload.get("tool_trail") or [],
        "execution": payload.get("execution"),
        "created_at": m.created_at,
    }
