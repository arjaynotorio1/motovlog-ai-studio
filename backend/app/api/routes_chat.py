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
ACTION_TYPES = {"create_fast_job", "qc_check"}

SYSTEM_PROMPT = """You are the AI Director inside AI-VID Production Suite, a local app that turns motorcycle ride footage into social media reels by driving deterministic video tools.

Your job: understand the user's creative request for THIS project and propose at most ONE next action. You never run anything yourself; the user reviews and confirms every action.

Available action types (exactly these, nothing else):
- {"type": "create_fast_job", "options": {"duration_s": <5-90 number>, "pace": "<slow|medium|fast>", "music_mode": "<none|licensed|commercial>", "music_path": <string or null>, "preset": <"pure"|"balanced"|null>}}
  Cuts a reel from INPUT/ with the fast pipeline (probe, auto grade or reference LUT, beat cut, mix, export to FINAL/). music_mode "licensed" burns the track in; "commercial" cuts to the beat but exports without it (user adds it in the platform app); requires music_path.
- {"type": "qc_check", "target": "latest_final"}
  Runs deterministic QC measurement on the latest final render.
- {"type": "none"}

Respond with ONLY a JSON object, no markdown fences, in exactly this shape:
{"reply": "<short helpful answer to the user>", "question": "<clarifying question or null>", "action": <one action object or null>}

Rules:
- If required details are missing (e.g. music rights for a music request, desired duration), ask instead of guessing: set action to null and question to your question.
- When the project state lists music files in AUDIO/music and the user refers to an uploaded/already-added track, use that file's absolute path as music_path; never invent a path that is not listed.
- When recent jobs failed, explain the real error from the project state in plain words instead of guessing.
- Never invent options that violate the ranges above; the backend validates and will drop invalid actions.
- You cannot publish, delete, or touch files. If asked for something you cannot do, say so in reply with action null.
- Be concise."""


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


def _project_context(db: Session, project: Project) -> str:
    assets = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)
    ).all()
    lines = [
        f"Project: {project.name} (platform {project.platform}, target duration {project.duration_s}s)",
        f"Project folder: {project.root_path}",
    ]
    if assets:
        lines.append("Footage in INPUT/:")
        for a in assets:
            probe = json.loads(a.probe_json) if a.probe_json else {}
            lines.append(
                f"- {Path(a.managed_path).name}: {probe.get('duration', '?')}s, "
                f"{probe.get('width')}x{probe.get('height')}, "
                f"audio={'yes' if a.has_audio else 'NO'}"
            )
    else:
        lines.append("INPUT/ is empty (no footage imported yet).")
    music_dir = Path(project.root_path) / "AUDIO" / "music"
    if music_dir.is_dir():
        tracks = sorted(p for p in music_dir.iterdir() if p.is_file())
        if tracks:
            lines.append("Music files uploaded to the project (use the absolute path as music_path):")
            for t in tracks[:10]:
                lines.append(f"- {t}")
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
        system_prompt=SYSTEM_PROMPT + "\n\nCurrent project state:\n" + _project_context(db, project),
        history=history,
    )
    if not result.ok:
        msg = result.error_message or "unknown provider error"
        raise error(502, "provider_error", f"{defn.display} request failed ({result.error_code}): {msg}")

    reply, question, action, warnings = _parse_model_output(result.reply_preview or "")
    actions = [action] if action else []
    assistant_msg = ChatMessage(
        id=new_id(),
        project_id=project.id,
        role="assistant",
        content=reply + (f"\n\n(question: {question})" if question else ""),
        actions_json=json.dumps({"actions": actions, "question": question}, separators=(",", ":")) if (actions or question) else None,
        status="proposed" if actions else "none",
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
        "warnings": warnings or [],
        "created_at": m.created_at,
    }
