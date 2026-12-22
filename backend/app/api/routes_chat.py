import json
import re
from pathlib import Path

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Artifact, Approval, ChatMessage, Job, MediaAsset, Project, ProviderConfig, new_id
from ..providers import clients, registry, secrets
from ..schemas import JobOptions, QCJobOptions
from .helpers import error
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api", tags=["chat"])

CHAT_HISTORY_LIMIT = 20
ACTION_TYPES = {"create_fast_job", "qc_check", "edit_timeline"}
ALLOWED_EDIT_OPS = {
    "add_clip", "move_clip", "trim_clip", "split_clip", "delete_clip", "duplicate_clip",
    "add_title", "update_title", "set_transition", "add_effect", "remove_effect",
    "set_track", "add_track", "remove_track", "set_music", "set_framing",
}

SYSTEM_PROMPT = """You are the AI Director inside AI-VID Production Suite, a local app that turns motorcycle ride footage into social media reels. Deterministic tools (FFmpeg) do the rendering; you decide WHAT to edit.

Your job: understand the user's request for THIS project and return at most ONE action. Timeline edits are applied AUTOMATICALLY to the current timeline (autonomous editing) and are undoable; final export still requires human approval.

Available action types (exactly these):
- {"type": "edit_timeline", "operations": [<op>, ...]}
  Edits the CURRENT timeline version directly. Allowed ops (plain JSON objects):
    {"op":"add_clip","asset_id":<media asset id>,"in_s":<sec>,"duration_s":<sec>,"timeline_start_s":<sec>,"track_id":<optional id of a video/overlay track>}
    {"op":"move_clip","clip_id":<id>,"timeline_start_s":<sec>}
    {"op":"trim_clip","clip_id":<id>,"in_s":<sec>,"duration_s":<sec>}
    {"op":"split_clip","clip_id":<id>,"at_s":<timeline seconds>}
    {"op":"delete_clip","clip_id":<id>}
    {"op":"duplicate_clip","clip_id":<id>,"timeline_start_s":<optional sec>}
    {"op":"add_title","text":<string>,"timeline_start_s":<sec>,"duration_s":<sec>,"style":{"position":"center|top|bottom","color":"#rrggbb","size_px":<12-240>}}
    {"op":"update_title","clip_id":<id>,"text":<optional>,"style":<optional>,"duration_s":<optional>,"timeline_start_s":<optional>}
    {"op":"set_transition","clip_id":<id>,"edge":"in|out","type":"fade|none","duration_s":<sec>}
    {"op":"add_effect","clip_id":<id>,"type":"brightness|contrast|saturation|grayscale|blur|vignette","value":<number>}
    {"op":"remove_effect","clip_id":<id>,"effect_id":<id>}
    {"op":"set_track","track_id":<id> OR "track_kind":<kind>,"muted":<bool>,"hidden":<bool>,"volume":<0-3>,"duck":<bool>}
    {"op":"add_track","kind":"video|overlay|title|audio_music","name":<optional>}
    {"op":"remove_track","track_id":<id>}
    {"op":"set_music","file":<filename from the AUDIO/music list>,"timeline_start_s":<sec>,"duration_s":<sec>,"volume":<0-3>,"fade_in_s":<sec>,"fade_out_s":<sec>}
    {"op":"set_framing","mode":"fill|fit","zoom":<1-3>,"offset_x":<-1..1>,"offset_y":<-1..1>}
  Use ONLY clip ids, track ids, asset ids and music filenames listed in the project state. Clips on the same track never overlap. Good clips are 3-12s; titles read well for 0.5-5s.
- {"type": "create_fast_job", "options": {"duration_s": <5-90>, "pace": "<slow|medium|fast>", "music_mode": "<none|licensed|commercial>", "music_file": <filename in AUDIO/music or null>, "preset": <"pure"|"balanced"|null>}}
  One-shot AUTOMATIC reel from INPUT/ through the fast pipeline (probe, auto grade/LUT, beat cut, mix, FINAL/). Use this only when the user asks for an automatic/quick cut rather than timeline edits. music_mode "licensed" burns the track in; "commercial" cuts to beat without the track; requires music_file from the list.
- {"type": "qc_check", "target": "latest_final"}
  Runs deterministic QC measurement on the latest final render.
- {"type": "none"}

Respond with ONLY a JSON object, no markdown fences, exactly:
{"reply": "<short answer>", "question": "<clarifying question or null>", "action": <one action object or null>}

Rules:
- Timeline editing requests: return edit_timeline with the exact operations; they are applied immediately and the user can undo or follow up.
- If a load-bearing detail is missing (e.g. music rights for a music request, target duration), ask: action null + question.
- Uploaded music is referenced by its filename from the AUDIO/music list (music_file); never invent paths or files.
- When recent jobs failed, explain the real error from the project state instead of guessing.
- Footage understanding comes from the analysis summaries when present (vision summary / scene cuts). If a clip says vision is unavailable, do not claim to know its content from the filename.
- You cannot publish, delete projects, or touch files. Be concise."""


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    provider_id: str | None = Field(default=None, max_length=64)


def _resolve_provider(db: Session, provider_id: str | None = None):
    if provider_id:
        defn = registry.get_def(provider_id)
        if defn is None:
            raise error(404, "unknown_provider", f"provider '{provider_id}' is not supported")
        row = db.get(ProviderConfig, provider_id)
        key = secrets.get_secret(provider_id)
        if row is None or not row.enabled or not key:
            raise error(
                409, "provider_not_ready",
                f"{defn.display} is not ready: enable it and store an API key in Settings first.",
            )
        return defn, row, key
    rows = db.scalars(select(ProviderConfig).where(ProviderConfig.enabled == 1)).all()
    for row in rows:
        defn = registry.get_def(row.provider_id)
        if defn is None:
            continue
        key = secrets.get_secret(row.provider_id)
        if key:
            return defn, row, key
    return None, None, None


def _timeline_context(db: Session, project: Project) -> list[str]:
    from ..editor import service as plan_service
    from ..editor.plan import timeline_duration

    st = plan_service.get_state(db, project)
    aspect, doc, meta = plan_service.get_or_create_doc(db, project, st.active_aspect)
    lines = [
        f"Current timeline: version {aspect} ({doc.width}x{doc.height}), revision {meta['cursor']}, "
        f"duration {timeline_duration(doc):.1f}s, framing {doc.framing.mode} zoom {doc.framing.zoom:.2f}"
    ]
    for trk in doc.tracks:
        flags = []
        if trk.hidden:
            flags.append("hidden")
        if trk.muted:
            flags.append("muted")
        if trk.duck:
            flags.append("duck")
        flag_s = (" " + " ".join(flags)) if flags else ""
        lines.append(f"- track {trk.id} [{trk.kind}] '{trk.name}' volume={trk.volume:.2f}{flag_s}")
        for c in sorted(trk.clips, key=lambda x: x.timeline_start_s):
            if c.kind in ("media", "audio"):
                cname = getattr(c, "name", "") or ""
                extra = f" name='{cname}'" if cname else ""
                fx = ""
                effects = getattr(c, "effects", None) or []
                if effects:
                    parts = []
                    for e in effects:
                        val = (getattr(e, "params", None) or {}).get("value")
                        parts.append(f"{e.type}:{val:g}" if isinstance(val, (int, float)) else e.type)
                    fx = " effects=" + ",".join(parts)
                tr = ""
                tin = getattr(c, "transition_in", None)
                if tin is not None:
                    tr += f" fade_in={tin.duration_s:g}"
                tout = getattr(c, "transition_out", None)
                if tout is not None:
                    tr += f" fade_out={tout.duration_s:g}"
                aid = getattr(c, "asset_id", None)
                aid_s = f"asset_id={aid} " if aid else ""
                lines.append(
                    f"    clip {c.id} {aid_s}start={c.timeline_start_s:.1f} "
                    f"in={c.in_s:.1f} dur={c.duration_s:.1f}{extra}{tr}{fx}"
                )
            elif c.kind == "title":
                lines.append(
                    f"    clip {c.id} TITLE '{c.text[:80]}' start={c.timeline_start_s:.1f} "
                    f"dur={c.duration_s:.1f} style={c.style.position}/{c.style.color}/{c.style.size_px}"
                )
            elif c.kind == "music":
                lines.append(
                    f"    clip {c.id} MUSIC file='{c.file}' start={c.timeline_start_s:.1f} "
                    f"in={c.in_s:.1f} dur={c.duration_s:.1f} vol={c.volume:.2f}"
                )
    return lines


def _project_context(db: Session, project: Project, provider=None) -> str:
    assets = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)
    ).all()
    lines = [
        f"Project: {project.name} (platform {project.platform}, target duration {project.duration_s}s)",
    ]
    if assets:
        from ..editor import footage

        lines.append("Footage in INPUT/:")
        for a in assets:
            probe = json.loads(a.probe_json) if a.probe_json else {}
            lines.append(
                f"- asset_id={a.id} {Path(a.managed_path).name}: {probe.get('duration', '?')}s, "
                f"{probe.get('width')}x{probe.get('height')}, "
                f"audio={'yes' if a.has_audio else 'NO'}"
            )
            try:
                info = footage.ensure_analysis(project, a, provider=provider)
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
            except Exception as exc:  # analysis is best-effort context
                lines.append(f"    analysis: unavailable ({type(exc).__name__})")
    else:
        lines.append("INPUT/ is empty (no footage imported yet).")
    music_dir = Path(project.root_path) / "AUDIO" / "music"
    if music_dir.is_dir():
        tracks = sorted(p.name for p in music_dir.iterdir() if p.is_file())
        if tracks:
            lines.append("Music files in AUDIO/music (reference by filename in music_file / set_music):")
            for t in tracks[:10]:
                lines.append(f"- {t}")
    lines.extend(_timeline_context(db, project))
    jobs = db.scalars(
        select(Job).where(Job.project_id == project.id).order_by(Job.created_at.desc()).limit(5)
    ).all()
    if jobs:
        lines.append("Recent jobs:")
        for j in jobs:
            line = f"- {j.job_type} {j.status}"
            if j.error_summary:
                raw_lines = [ln.strip() for ln in j.error_summary.strip().splitlines() if ln.strip()]
                meaningful = next(
                    (ln for ln in reversed(raw_lines) if "error" in ln.lower()),
                    raw_lines[-1] if raw_lines else "",
                )
                line += f" — error: {meaningful[:220]}"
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
        lines.append(f"Latest final render: exists{', approved' if approved else ', NOT yet approved'}")
    else:
        lines.append("No final render yet.")
    return "\n".join(lines)


def _validate_action(raw: dict) -> tuple[dict | None, str | None]:
    if not isinstance(raw, dict):
        return None, "action is not an object"
    action_type = raw.get("type")
    if action_type == "none":
        return None, None
    if action_type not in ACTION_TYPES:
        return None, f"unknown action type '{action_type}'"
    if action_type == "create_fast_job":
        options = raw.get("options") or {}
        try:
            parsed = JobOptions(**options)
            parsed.model_validate_semantic()
        except Exception as exc:
            return None, f"create_fast_job options invalid: {exc}"
        return {"type": "create_fast_job", "options": parsed.model_dump()}, None
    if action_type == "qc_check":
        target = raw.get("target") or "latest_final"
        if target != "latest_final":
            return None, "qc_check target must be 'latest_final'"
        return {"type": "qc_check", "target": target}, None
    if action_type == "edit_timeline":
        ops = raw.get("operations")
        if not isinstance(ops, list) or not ops:
            return None, "edit_timeline needs a non-empty operations list"
        if len(ops) > 40:
            return None, "edit_timeline allows at most 40 operations per action"
        cleaned = []
        for op in ops:
            if not isinstance(op, dict):
                continue
            name = op.get("op")
            if name not in ALLOWED_EDIT_OPS:
                continue
            cleaned.append(op)
        if not cleaned:
            return None, "edit_timeline had no supported operations"
        return {"type": "edit_timeline", "operations": cleaned}, None
    return None, f"unhandled action type '{action_type}'"


def _parse_model_output(text: str) -> tuple[str, str | None, dict | None, list[str]]:
    warnings: list[str] = []
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        if cleaned.lower().startswith("json"):
            cleaned = cleaned[4:]
        cleaned = cleaned.strip()
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        return text, None, None, ["model reply was not valid JSON; no action was extracted"]
    if not isinstance(data, dict):
        return text, None, None, ["model reply was not a JSON object; no action was extracted"]
    reply = str(data.get("reply") or "").strip() or "(model returned no reply text)"
    question = data.get("question")
    question = str(question).strip() if question else None
    action_raw = data.get("action")
    if action_raw is None:
        return reply, question, None, warnings
    action, problem = _validate_action(action_raw)
    if problem:
        warnings.append(f"proposed action dropped: {problem}")
        return reply, question, None, warnings
    return reply, question, action, warnings


@router.post("/projects/{project_id}/chat")
def chat(project_id: str, body: ChatRequest, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    defn, row, key = _resolve_provider(db, body.provider_id)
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
    history = [
        {"role": m.role if m.role in ("user", "assistant") else "user", "content": m.content}
        for m in reversed(history_rows)
    ]

    result = clients.complete(
        protocol=defn.protocol,
        api_key=key,
        base_url=row.base_url,
        model=row.model,
        system_prompt=SYSTEM_PROMPT + "\n\nCurrent project state:\n" + _project_context(db, project, provider=(defn, row, key)),
        history=history,
    )
    if not result.ok:
        msg = result.error_message or "unknown provider error"
        raise error(502, "provider_error", f"{defn.display} request failed ({result.error_code}): {msg}")

    reply, question, action, warnings = _parse_model_output(result.reply_preview or "")
    applied_action = None
    if action and action.get("type") == "edit_timeline":
        from ..editor import service as plan_service
        from ..editor.ops import apply_operations

        try:
            st = plan_service.get_state(db, project)
            aspect, doc, _meta = plan_service.get_or_create_doc(db, project, st.active_aspect)
            asset_info = plan_service.asset_info(db, project)
            mus_info = plan_service.music_info(project)
            new_doc, applied_ops, op_warnings = apply_operations(
                doc, action["operations"], asset_info=asset_info, music_info=mus_info
            )
            warnings.extend(op_warnings)
            if applied_ops:
                try:
                    plan_service.validate_references(new_doc, asset_info, mus_info)
                except plan_service.PlanError as exc:
                    warnings.append(f"timeline unchanged: {exc}")
                    applied_ops = []
            if applied_ops:
                saved = plan_service.save_doc(
                    db, project, aspect, new_doc, source="ai",
                    label=("AI: " + "; ".join(applied_ops))[:240],
                )
                applied_action = {
                    "type": "edit_timeline",
                    "applied": True,
                    "aspect": aspect,
                    "revision": saved["revision"],
                    "operations": applied_ops,
                }
            elif not question:
                if not warnings:
                    warnings.append("the proposed timeline edits could not be applied")
        except plan_service.PlanError as exc:
            warnings.append(f"timeline unchanged: {exc}")
    elif action:
        applied_action = {**action, "applied": False}
    actions = [applied_action] if applied_action else []
    status = "executed" if (applied_action and applied_action.get("type") == "edit_timeline") else ("proposed" if actions else "none")
    assistant_msg = ChatMessage(
        id=new_id(),
        project_id=project.id,
        role="assistant",
        content=reply + (f"\n\n(question: {question})" if question else ""),
        actions_json=json.dumps({"actions": actions, "question": question, "warnings": warnings}, separators=(",", ":")) if (actions or question or warnings) else None,
        status=status,
    )
    db.add(assistant_msg)
    db.commit()
    return _message_out(assistant_msg, warnings)


@router.get("/projects/{project_id}/chat")
def chat_history(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    rows = db.scalars(
        select(ChatMessage).where(ChatMessage.project_id == project.id)
        .order_by(ChatMessage.created_at, ChatMessage.id).limit(200)
    ).all()
    return {"messages": [_message_out(m) for m in rows]}


CAPTION_SYSTEM_PROMPT = """You write short social media captions for motorcycle riding reels (POV/street rides).

Return ONLY a JSON object, no markdown fences, exactly:
{"title": string, "description": string, "hashtags": [string]}

Rules:
- title: max 90 characters, punchy, no clickbait, no quotes inside
- description: max 400 characters, one or two sentences that make a viewer want to watch
- hashtags: 4 to 6 items, each starting with '#', lowercase letters/numbers/underscores only, no spaces, relevant to motorcycle street riding (e.g. #motovlog #streetriding)
- Match the tone of the ride context you are given; never invent events that are not implied by it."""


class CaptionRequest(BaseModel):
    artifact_id: str | None = None


def _caption_context(db: Session, project: Project) -> str:
    lines = [
        f"Project: {project.name}",
        f"Target platform: {project.platform}",
    ]
    latest_final = db.scalars(
        select(Artifact).where(Artifact.project_id == project.id, Artifact.type == "final_video")
        .order_by(Artifact.created_at.desc()).limit(1)
    ).first()
    if latest_final:
        lines.append(f"Reel file: {Path(latest_final.path).name}")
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
                f"QC scores: overall {qc.get('overall_score')}, editing {qc.get('editing_score')}, "
                f"visual {qc.get('visual_score')}, audio {qc.get('audio_score')}"
            )
        except (OSError, json.JSONDecodeError):
            pass
    return "\n".join(lines)


def _sanitize_hashtag(tag: str) -> str | None:
    cleaned = tag.strip().lower()
    if not cleaned.startswith("#"):
        cleaned = f"#{cleaned}"
    body = re.sub(r"\s+", "_", cleaned[1:])
    cleaned = "#" + re.sub(r"[^a-z0-9_]", "", body)
    return cleaned if len(cleaned) > 1 else None


@router.post("/projects/{project_id}/generate-caption")
def generate_caption(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    defn, row, key = _resolve_provider(db)
    if defn is None:
        raise error(
            409, "no_provider",
            "no enabled AI provider with a stored key. Open Settings, add a key, "
            "enable the provider, and test the connection first.",
        )
    result = clients.complete(
        protocol=defn.protocol,
        api_key=key,
        base_url=row.base_url,
        model=row.model,
        system_prompt=CAPTION_SYSTEM_PROMPT + "\n\nRide context:\n" + _caption_context(db, project),
        history=[{"role": "user", "content": "Generate one caption option for this reel."}],
        timeout=45.0,
        max_tokens=600,
    )
    if not result.ok:
        raise error(502, "provider_error", f"{defn.display} request failed ({result.error_code}): {result.error_message}")

    text = (result.reply_preview or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:]
        text = text.strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end <= start:
            raise error(502, "provider_error", "the model reply was not valid JSON; try again or write the caption manually")
        try:
            data = json.loads(text[start:end + 1])
        except json.JSONDecodeError:
            raise error(502, "provider_error", "the model reply was not valid JSON; try again or write the caption manually")

    title = str(data.get("title") or "").strip()[:100]
    description = str(data.get("description") or "").strip()[:1000]
    hashtags = []
    for tag in (data.get("hashtags") or [])[:8]:
        cleaned = _sanitize_hashtag(str(tag))
        if cleaned and cleaned not in hashtags:
            hashtags.append(cleaned)
    if not title:
        raise error(502, "provider_error", "the model reply had no usable title; try again or write the caption manually")
    return {"title": title, "description": description, "hashtags": hashtags}


@router.post("/chat/messages/{message_id}/execute", status_code=202)
def execute_message(message_id: str, db: Session = Depends(get_db)):
    msg = db.get(ChatMessage, message_id)
    if msg is None:
        raise error(404, "not_found", f"chat message {message_id} not found")
    if msg.role != "assistant" or not msg.actions_json:
        raise error(409, "nothing_to_execute", "this message proposes no actions")
    if msg.status != "proposed":
        raise error(409, "already_handled", f"message status is '{msg.status}'")
    payload = json.loads(msg.actions_json)
    created_jobs = []
    from .routes_jobs import _create_job_internal

    for action in payload.get("actions") or []:
        if action.get("type") == "create_fast_job":
            job = _create_job_internal(db, msg.project_id, "fast_reel", action["options"])
            created_jobs.append({"job_id": job.id, "job_type": "fast_reel"})
        elif action.get("type") == "qc_check":
            latest_final = db.scalars(
                select(Artifact).where(Artifact.project_id == msg.project_id, Artifact.type == "final_video")
                .order_by(Artifact.created_at.desc()).limit(1)
            ).first()
            if latest_final is None:
                raise error(409, "no_final", "no final render exists to QC")
            job = _create_job_internal(db, msg.project_id, "qc_check", {"artifact_id": latest_final.id})
            created_jobs.append({"job_id": job.id, "job_type": "qc_check"})
    if created_jobs:
        from ..jobs import runner
        for entry in created_jobs:
            runner.enqueue_job(entry["job_id"])
    msg.status = "executed"
    db.commit()
    return {"message_id": msg.id, "status": msg.status, "jobs": created_jobs}


@router.post("/chat/messages/{message_id}/dismiss")
def dismiss_message(message_id: str, db: Session = Depends(get_db)):
    msg = db.get(ChatMessage, message_id)
    if msg is None:
        raise error(404, "not_found", f"chat message {message_id} not found")
    if msg.status != "proposed":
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
        "created_at": m.created_at,
    }
