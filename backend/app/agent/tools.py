"""AI Director tools: read-only inspection, validated actions and the shared action executor.

Every function here works on a project owned by the caller. The LLM never
supplies filesystem paths: media/music are referenced by asset ids / filenames
and jobs/artifacts/publish jobs by ids that are verified against the project.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..api.helpers import error
from ..config import LOGS_DIR, PLATFORMS, settings
from ..editor.plan import is_valid_aspect
from ..models import (
    Approval,
    Artifact,
    EditPlanHead,
    Job,
    MediaAsset,
    Project,
    ProviderConfig,
    PublishJob,
    PublishResult,
    StageRun,
    new_id,
    utcnow_iso,
)
from ..providers import clients, registry, secrets
from ..schemas import ApprovalCreate, JobOptions
from .jsonutil import clip_text, compact_json, extract_json_dict

ASPECTS = ("9:16", "16:9")
ALLOWED_EDIT_OPS = {
    "add_clip", "move_clip", "trim_clip", "split_clip", "delete_clip", "duplicate_clip",
    "add_title", "update_title", "set_transition", "add_effect", "remove_effect",
    "set_track", "add_track", "remove_track", "set_music", "set_framing", "set_speed",
    "group_clips", "ungroup_clips",
}
READ_TOOLS = {
    "get_project_state", "get_jobs", "get_job", "get_job_log", "get_app_logs", "get_qc_report",
    "get_render_report", "get_artifacts", "get_publish_jobs", "get_health", "get_timeline",
    "get_analysis", "inspect_render", "find_pauses",
}
AUTO_ACTIONS = {
    "edit_timeline", "undo_timeline", "redo_timeline", "copy_aspect", "render_timeline",
    "create_fast_job", "qc_check", "cancel_job", "retry_job", "refresh_analysis", "generate_caption",
    "set_active_aspect", "create_montage",
}
PROPOSED_ACTIONS = {
    "approve_artifact", "reject_artifact", "publish", "retry_publish", "cancel_publish",
    "delete_media", "delete_project",
}
ALL_TOOL_TYPES = READ_TOOLS | AUTO_ACTIONS | PROPOSED_ACTIONS

APPROVABLE_TYPES = {"final_video", "master_mix", "preview"}


def _clip(value: Any, limit: int) -> str:
    return clip_text(value, limit)


def _http_error(exc: HTTPException) -> str:
    d = exc.detail
    if isinstance(d, dict):
        code = d.get("code", "error")
        msg = d.get("message", "")
        return f"{code}: {msg}" if msg else str(code)
    return str(d)


def _err(message: str, summary: str | None = None) -> dict:
    return {"ok": False, "error": message, "summary": summary or message}


# --------------------------------------------------------------------------- providers


def resolve_provider(db: Session, provider_id: str | None = None):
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


# --------------------------------------------------------------------------- timeline context


def timeline_context_lines(db: Session, project: Project) -> list[str]:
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


# --------------------------------------------------------------------------- summaries / lookups


def _job_summary(db: Session, job: Job) -> dict:
    stages = db.scalars(
        select(StageRun)
        .where(StageRun.job_id == job.id)
        .order_by(StageRun.started_at.nulls_last(), StageRun.id)
    ).all()
    try:
        opts = json.loads(job.options_json or "{}")
    except json.JSONDecodeError:
        opts = {}
    log = Path(job.log_path) if job.log_path else None
    current = None
    for s in stages:
        if s.status == "running":
            current = s.stage_name
    return {
        "id": job.id,
        "job_type": job.job_type,
        "status": job.status,
        "options": opts,
        "active": job.status in ("queued", "running"),
        "current_stage": current,
        "cancel_requested": bool(job.cancel_requested),
        "created_at": job.created_at,
        "started_at": job.started_at,
        "finished_at": job.finished_at,
        "error": _clip(job.error_summary, 400) if job.error_summary else None,
        "log_available": bool(log and log.is_file()),
        "stages": [
            {
                "name": s.stage_name,
                "status": s.status,
                "attempt": s.attempt,
                "started_at": s.started_at,
                "finished_at": s.finished_at,
                "error": _clip(s.error_details, 300) if s.error_details else None,
            }
            for s in stages
        ],
    }


def _artifact_summary(art: Artifact) -> dict:
    p = Path(art.path or "")
    size = None
    try:
        size = p.stat().st_size if p.is_file() else None
    except OSError:
        size = None
    return {
        "id": art.id,
        "type": art.type,
        "file": p.name,
        "job_id": art.job_id,
        "validation": art.validation,
        "size_bytes": size,
        "file_exists": size is not None,
        "created_at": art.created_at,
    }


def _approval_summary(a: Approval) -> dict:
    return {
        "id": a.id,
        "artifact_id": a.artifact_id,
        "decision": a.decision,
        "notes": _clip(a.notes, 300) if a.notes else None,
        "artifact_file": Path(a.artifact_path).name,
        "created_at": a.created_at,
    }


def _publish_summary(db: Session, pj: PublishJob) -> dict:
    results = db.scalars(
        select(PublishResult).where(PublishResult.publish_job_id == pj.id).order_by(PublishResult.platform)
    ).all()
    try:
        platforms = json.loads(pj.platforms_json or "[]")
    except json.JSONDecodeError:
        platforms = []
    return {
        "id": pj.id,
        "artifact_id": pj.artifact_id,
        "mode": pj.mode,
        "platforms": platforms,
        "status": pj.status,
        "scheduled_at": pj.scheduled_at,
        "submitted_at": pj.submitted_at,
        "attempts": pj.attempts,
        "last_error": _clip(pj.last_error, 300) if pj.last_error else None,
        "created_at": pj.created_at,
        "results": [
            {
                "platform": r.platform,
                "state": r.state,
                "external_id": r.external_id,
                "detail": _clip(r.detail, 200) if r.detail else None,
            }
            for r in results
        ],
    }


def _health_summary(db: Session, project: Project) -> dict:
    try:
        checks = settings.check()
    except Exception:  # noqa: BLE001
        checks = {}
    try:
        from ..jobs import scheduler

        publish = scheduler.pending_counts(db)
    except Exception:  # noqa: BLE001
        publish = {"publish_scheduled": 0, "publish_failed": 0, "publish_overdue": 0}
    active_total = int(
        db.scalar(select(func.count()).select_from(Job).where(Job.status.in_(["queued", "running"]))) or 0
    )
    active_project = int(
        db.scalar(
            select(func.count())
            .select_from(Job)
            .where(Job.project_id == project.id, Job.status.in_(["queued", "running"]))
        )
        or 0
    )
    return {
        "status": "ok" if (checks.get("suite_tools_found") and checks.get("ffmpeg_found")) else "degraded",
        "ffmpeg_found": bool(checks.get("ffmpeg_found")),
        "ffprobe_found": bool(checks.get("ffprobe_found")),
        "suite_tools_found": bool(checks.get("suite_tools_found")),
        "suite_tools_path": str(settings.tools_dir),
        "projects_root": str(settings.projects_root),
        "n8n_webhook_configured": bool(settings.n8n_webhook_url),
        "publishing": "disabled - dry-run publish requests only (n8n is never called)",
        "active_jobs_project": active_project,
        "active_jobs_total": active_total,
        **publish,
    }


def _resolve_job(db: Session, project: Project, job_id: str | None) -> Job | None:
    if not job_id:
        return None
    job = db.get(Job, str(job_id))
    if job is None or job.project_id != project.id:
        return None
    return job


def _resolve_asset(db: Session, project: Project, asset_id: str | None) -> MediaAsset | None:
    if not asset_id:
        return None
    asset = db.get(MediaAsset, str(asset_id))
    if asset is None or asset.project_id != project.id:
        return None
    return asset


def _resolve_publish_job(db: Session, project: Project, pid: str | None) -> PublishJob | None:
    if not pid:
        return None
    pj = db.get(PublishJob, str(pid))
    if pj is None or pj.project_id != project.id:
        return None
    return pj


def _approvable_artifact(db: Session, project: Project, artifact_id: str | None) -> Artifact | None:
    if artifact_id:
        art = db.get(Artifact, str(artifact_id))
        if art is None or art.project_id != project.id:
            return None
        return art
    return db.scalars(
        select(Artifact)
        .where(Artifact.project_id == project.id, Artifact.type == "final_video")
        .order_by(Artifact.created_at.desc())
        .limit(1)
    ).first()


def _publishable_artifact(db: Session, project: Project, artifact_id: str | None) -> Artifact | None:
    if artifact_id:
        art = db.get(Artifact, str(artifact_id))
        if art is None or art.project_id != project.id:
            return None
        return art
    for typ in ("final_video", "master_mix"):
        art = db.scalars(
            select(Artifact)
            .where(Artifact.project_id == project.id, Artifact.type == typ)
            .order_by(Artifact.created_at.desc())
            .limit(1)
        ).first()
        if art is not None:
            return art
    return None


def _default_platforms(project: Project) -> list[str]:
    return [project.platform if project.platform in PLATFORMS else "instagram_reels"]


def _read_json_file(path: Path, max_chars: int = 9000) -> Any:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return _fit_payload(data, max_chars)


def _fit_payload(data: Any, max_chars: int = 9000) -> Any:
    text = compact_json(data)
    if len(text) <= max_chars:
        return data
    if isinstance(data, list):
        out = []
        used = 0
        for item in data:
            s = compact_json(item)
            if used + len(s) > max_chars - 200:
                break
            out.append(item)
            used += len(s)
        return {"truncated": True, "items": out}
    if isinstance(data, dict):
        out: dict[str, Any] = {}
        loaded = 2
        for k, v in data.items():
            s = compact_json(v)
            if loaded + len(s) > max_chars:
                if isinstance(v, list):
                    out[k] = {"truncated": True, "first_items": v[:3]}
                else:
                    out[k] = clip_text(s, max(200, max_chars - loaded - 120))
                out["_truncated"] = True
                loaded = max_chars
                continue
            out[k] = v
            loaded += len(s)
        return out
    return clip_text(str(data), max_chars)


# --------------------------------------------------------------------------- read tools


def _tool_project_state(db: Session, project: Project) -> dict:
    jobs = db.scalars(
        select(Job).where(Job.project_id == project.id).order_by(Job.created_at.desc()).limit(6)
    ).all()
    artifacts = db.scalars(
        select(Artifact).where(Artifact.project_id == project.id).order_by(Artifact.created_at.desc()).limit(8)
    ).all()
    approvals = db.scalars(
        select(Approval).where(Approval.project_id == project.id).order_by(Approval.created_at.desc()).limit(5)
    ).all()
    pjobs = db.scalars(
        select(PublishJob).where(PublishJob.project_id == project.id).order_by(PublishJob.created_at.desc()).limit(5)
    ).all()
    return {
        "ok": True,
        "summary": f"Read project state ({len(jobs)} job(s), {len(artifacts)} artifact(s))",
        "project": {
            "name": project.name,
            "platform": project.platform,
            "target_duration_s": project.duration_s,
            "status": project.status,
        },
        "jobs": [_job_summary(db, j) for j in jobs],
        "artifacts": [_artifact_summary(a) for a in artifacts],
        "approvals": [_approval_summary(a) for a in approvals],
        "publish_jobs": [_publish_summary(db, pj) for pj in pjobs],
        "health": _health_summary(db, project),
    }


def _tool_jobs(db: Session, project: Project, action: dict) -> dict:
    limit = int(action.get("limit") or 10)
    q = select(Job).where(Job.project_id == project.id).order_by(Job.created_at.desc())
    status = action.get("status")
    if status == "active":
        q = q.where(Job.status.in_(["queued", "running"]))
    elif status:
        q = q.where(Job.status == status)
    rows = db.scalars(q.limit(limit)).all()
    return {
        "ok": True,
        "summary": f"Read {len(rows)} job(s)",
        "jobs": [_job_summary(db, j) for j in rows],
    }


def _tool_job(db: Session, project: Project, action: dict) -> dict:
    job = _resolve_job(db, project, action.get("job_id"))
    if job is None:
        return _err(f"job '{action.get('job_id')}' not found in this project", "Job not found")
    s = _job_summary(db, job)
    stage_txt = f", stage {s['current_stage']}" if s["current_stage"] else ""
    return {"ok": True, "summary": f"Job {job.id[:8]} is {s['status']}{stage_txt}", "job": s}


def _tail_text(path: Path, max_bytes: int) -> tuple[str, int]:
    size = path.stat().st_size
    with path.open("rb") as fh:
        if size > max_bytes:
            fh.seek(size - max_bytes)
        data = fh.read(max_bytes)
    return data.decode("utf-8", errors="replace"), size


def _tool_job_log(db: Session, project: Project, action: dict, key: str | None) -> dict:
    job = _resolve_job(db, project, action.get("job_id"))
    if job is None:
        return _err(f"job '{action.get('job_id')}' not found in this project", "Job not found")
    log = Path(job.log_path) if job.log_path else None
    if log is None or not log.is_file():
        return {
            "ok": True,
            "summary": f"Job {job.id[:8]} has no log file yet ({job.status})",
            "job": _job_summary(db, job),
            "log_available": False,
            "content": "",
        }
    tail_bytes = int(action.get("tail_bytes") or 8000)
    text, size = _tail_text(log, tail_bytes)
    text = secrets.redact(text, key)
    return {
        "ok": True,
        "summary": f"Read {len(text)} chars of log for job {job.id[:8]} ({job.status})",
        "job_id": job.id,
        "job_status": job.status,
        "job": _job_summary(db, job),
        "log_available": True,
        "log_size_bytes": size,
        "content": text,
    }


def _tool_app_logs(db: Session, project: Project, action: dict, key: str | None) -> dict:
    lines = int(action.get("lines") or 120)
    root = Path(project.root_path)
    events_tail: list[str] = []
    ev_path = root / "events.jsonl"
    if ev_path.is_file():
        try:
            text, _ = _tail_text(ev_path, 16000)
            events_tail = [ln for ln in text.splitlines() if ln.strip()][-lines:]
        except OSError:
            events_tail = []
    reports: dict[str, Any] = {}
    reports_dir = root / "REPORTS"
    if reports_dir.is_dir():
        for name in ("timeline-run.json", "fast-run.json"):
            p = reports_dir / name
            if p.is_file():
                data = _read_json_file(p, 4000)
                if data is not None:
                    reports[name] = data
    app_logs: dict[str, Any] = {}
    if LOGS_DIR.is_dir():
        candidates = sorted(
            (
                p
                for p in LOGS_DIR.iterdir()
                if p.is_file()
                and (p.name.startswith("uvicorn") or p.name.startswith("n8n"))
                and p.suffix == ".log"
            ),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        picked: dict[str, Path] = {}
        for p in candidates:
            prefix = "uvicorn" if p.name.startswith("uvicorn") else "n8n"
            if prefix not in picked:
                picked[prefix] = p
        for prefix, p in picked.items():
            try:
                text, _ = _tail_text(p, 8000)
                tail_lines = [ln for ln in text.splitlines() if ln.strip()][-lines:]
                app_logs[p.name] = {
                    "modified": int(p.stat().st_mtime),
                    "lines": [secrets.redact(ln, key)[:400] for ln in tail_lines],
                }
            except OSError:
                continue
    return {
        "ok": True,
        "summary": (
            f"Read {len(events_tail)} event line(s), {len(reports)} report(s), "
            f"{len(app_logs)} app log tail(s)"
        ),
        "events_tail": [clip_text(ln, 400) for ln in events_tail],
        "reports": reports,
        "app_logs": app_logs,
    }


def _tool_qc_report(db: Session, project: Project, action: dict) -> dict:
    art: Artifact | None = None
    if action.get("artifact_id"):
        art = db.get(Artifact, str(action["artifact_id"]))
        if art is None or art.project_id != project.id:
            return _err("artifact not found in this project", "Artifact not found")
    else:
        art = db.scalars(
            select(Artifact)
            .where(Artifact.project_id == project.id, Artifact.type == "qc_report")
            .order_by(Artifact.created_at.desc())
            .limit(1)
        ).first()
    if art is None:
        return _err("no QC report yet - run qc_check first", "No QC report available")
    data = _read_json_file(Path(art.path), 9000)
    if data is None:
        return _err("QC report file is missing or unreadable", "QC report unreadable")
    overall = data.get("overall_score") if isinstance(data, dict) else None
    return {
        "ok": True,
        "summary": f"Read QC report {art.id[:8]}" + (f" (overall {overall})" if overall is not None else ""),
        "artifact_id": art.id,
        "created_at": art.created_at,
        "report": data,
    }


def _tool_render_report(db: Session, project: Project) -> dict:
    root = Path(project.root_path)
    reports: dict[str, Any] = {}
    for name in ("timeline-run.json", "fast-run.json"):
        p = root / "REPORTS" / name
        if p.is_file():
            data = _read_json_file(p, 5000)
            if data is not None:
                reports[name] = data
    arts = db.scalars(
        select(Artifact)
        .where(Artifact.project_id == project.id, Artifact.type.in_(["final_video", "master_mix", "qc_report"]))
        .order_by(Artifact.created_at.desc())
        .limit(6)
    ).all()
    return {
        "ok": True,
        "summary": f"Read {len(reports)} render report(s), {len(arts)} render artifact(s)",
        "reports": reports,
        "artifacts": [_artifact_summary(a) for a in arts],
    }


def _tool_artifacts(db: Session, project: Project, action: dict) -> dict:
    limit = int(action.get("limit") or 15)
    arts = db.scalars(
        select(Artifact).where(Artifact.project_id == project.id).order_by(Artifact.created_at.desc()).limit(limit)
    ).all()
    approvals = db.scalars(
        select(Approval).where(Approval.project_id == project.id).order_by(Approval.created_at.desc()).limit(30)
    ).all()
    latest_decision: dict[str, str] = {}
    for a in approvals:
        latest_decision.setdefault(a.artifact_id, a.decision)
    out = []
    for art in arts:
        s = _artifact_summary(art)
        s["latest_approval"] = latest_decision.get(art.id)
        out.append(s)
    return {"ok": True, "summary": f"Read {len(out)} artifact(s)", "artifacts": out}


def _tool_publish_jobs(db: Session, project: Project, action: dict) -> dict:
    limit = int(action.get("limit") or 10)
    rows = db.scalars(
        select(PublishJob).where(PublishJob.project_id == project.id).order_by(PublishJob.created_at.desc()).limit(limit)
    ).all()
    return {
        "ok": True,
        "summary": f"Read {len(rows)} publish job(s)",
        "publish_jobs": [_publish_summary(db, pj) for pj in rows],
    }


def _tool_health(db: Session, project: Project) -> dict:
    h = _health_summary(db, project)
    return {"ok": True, "summary": f"Health {h['status']} (ffmpeg={'yes' if h['ffmpeg_found'] else 'no'})", "health": h}


def _tool_timeline(db: Session, project: Project) -> dict:
    lines = timeline_context_lines(db, project)
    return {"ok": True, "summary": f"Read timeline ({len(lines)} lines)", "text": "\n".join(lines)}


def _tool_analysis(db: Session, project: Project, action: dict, provider) -> dict:
    from ..editor import footage

    assets = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)
    ).all()
    if action.get("asset_id"):
        assets = [a for a in assets if a.id == action["asset_id"]]
        if not assets:
            return _err("media asset not found in this project", "Asset not found")
    from .routes_media_ext import _queue_or_active_analysis
    out = []
    queued = 0
    for a in assets:
        info = footage.cached_analysis(project, a)
        if info is None:
            job, waiting = _queue_or_active_analysis(db, project, a, force=False)
            queued += 1
            out.append({
                "asset_id": a.id,
                "filename": Path(a.managed_path).name,
                "status": job.status if job is not None else "pending",
                "analysis_pending": True,
                "job_id": job.id if job is not None else None,
                "reason": waiting or f"analysis job is {job.status if job is not None else 'queued'}",
            })
            continue
        vis = info.get("vision") or {}
        out.append(
            {
                "asset_id": a.id,
                "filename": Path(a.managed_path).name,
                "status": "ready",
                "analysis_pending": False,
                "duration_s": info.get("duration_s"),
                "has_contact_sheet": info.get("has_contact_sheet"),
                "scene_cuts_s": (info.get("scenes") or [])[:20],
                "vision": {
                    "used": bool(vis.get("used")),
                    "summary": vis.get("summary"),
                    "scenes": (vis.get("scenes") or [])[:8],
                    "reason": vis.get("reason"),
                },
            }
        )
    return {
        "ok": True,
        "summary": f"Read footage analysis for {len(out)} clip(s)" + (f" ({queued} queued in background)" if queued else ""),
        "assets": out,
    }


def _tool_find_pauses(db: Session, project: Project, action: dict) -> dict:
    import re as _re
    import shutil as _shutil
    import subprocess as _sub
    assets = db.scalars(select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)).all()
    if action.get("asset_id"):
        assets = [a for a in assets if a.id == action["asset_id"]]
    threshold = float(action.get("noise_db") or -35.0)
    min_s = max(0.15, min(5.0, float(action.get("min_pause_s") or 0.35)))
    out = []
    ff = _shutil.which("ffmpeg") or "ffmpeg"
    for a in assets:
        p = Path(a.managed_path)
        if not p.is_file():
            out.append({"asset_id": a.id, "filename": p.name, "missing": True, "pauses": [], "error": "source missing"})
            continue
        try:
            proc = _sub.run(
                [ff, "-hide_banner", "-nostats", "-i", str(p),
                 "-af", f"silencedetect=noise={threshold}dB:d={min_s}", "-f", "null", "-"],
                capture_output=True, text=True, timeout=180,
            )
            text = (proc.stderr or "") + (proc.stdout or "")
        except Exception as exc:  # noqa: BLE001
            out.append({"asset_id": a.id, "filename": p.name, "pauses": [], "error": str(exc)})
            continue
        starts: list[float] = []
        pauses = []
        for m in _re.finditer(r"silence_(start|end):\s*([0-9.]+)", text):
            if m.group(1) == "start":
                starts.append(float(m.group(2)))
            elif starts:
                st = starts.pop(0)
                en = float(m.group(2))
                pauses.append({"start_s": round(st, 3), "end_s": round(en, 3), "duration_s": round(en - st, 3)})
        out.append({"asset_id": a.id, "filename": p.name, "noise_db": threshold,
                    "min_pause_s": min_s, "pauses": pauses[:60], "pause_count": len(pauses)})
    return {"ok": True, "summary": f"Found pauses in {len(out)} clip(s)",
            "assets": out,
            "hint": "Use pause intervals to trim or split silent sections; preserve engine audio where desired."}


def run_read_tool(db: Session, project: Project, action: dict, provider=None) -> dict:
    atype = action.get("type")
    key = provider[2] if provider else None
    try:
        if atype == "get_project_state":
            return _tool_project_state(db, project)
        if atype == "get_jobs":
            return _tool_jobs(db, project, action)
        if atype == "get_job":
            return _tool_job(db, project, action)
        if atype == "get_job_log":
            return _tool_job_log(db, project, action, key)
        if atype == "get_app_logs":
            return _tool_app_logs(db, project, action, key)
        if atype == "get_qc_report":
            return _tool_qc_report(db, project, action)
        if atype == "get_render_report":
            return _tool_render_report(db, project)
        if atype == "get_artifacts":
            return _tool_artifacts(db, project, action)
        if atype == "get_publish_jobs":
            return _tool_publish_jobs(db, project, action)
        if atype == "get_health":
            return _tool_health(db, project)
        if atype == "get_timeline":
            return _tool_timeline(db, project)
        if atype == "find_pauses":
            return _tool_find_pauses(db, project, action)
        if atype == "get_analysis":
            return _tool_analysis(db, project, action, provider)
        if atype == "inspect_render":
            from .inspect import inspect_render

            return inspect_render(
                db, project, action.get("artifact_id"), action.get("frames") or 6, provider=provider
            )
    except HTTPException as exc:
        return _err(_http_error(exc), f"{atype} failed")
    except Exception as exc:  # noqa: BLE001
        return _err(f"{type(exc).__name__}: {clip_text(exc, 250)}", f"{atype} failed")
    return _err(f"unknown read tool '{atype}'", f"{atype} failed")


# --------------------------------------------------------------------------- validation


def _c_str(raw: dict, key: str, maxlen: int = 200, required: bool = False) -> str | None:
    v = raw.get(key)
    if v is None:
        if required:
            raise ValueError(f"{key} is required")
        return None
    s = str(v).strip()
    if not s:
        if required:
            raise ValueError(f"{key} is required")
        return None
    if len(s) > maxlen:
        s = s[:maxlen]
    return s


def _c_int(raw: dict, key: str, lo: int, hi: int, default: int) -> int:
    v = raw.get(key, default)
    if v is None:
        return default
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise ValueError(f"{key} must be an integer")
    return max(lo, min(hi, n))


def _c_bool(raw: dict, key: str, default: bool = False) -> bool:
    v = raw.get(key, default)
    if isinstance(v, bool):
        return v
    if isinstance(v, str):
        return v.strip().lower() in ("1", "true", "yes", "on")
    if isinstance(v, (int, float)):
        return bool(v)
    return default


def _c_aspect(raw: dict, key: str, required: bool = False) -> str | None:
    v = _c_str(raw, key, 8, required=required)
    if v is None:
        return None
    if not is_valid_aspect(v):
        raise ValueError(f"{key} must be W:H such as 9:16, 16:9, 1:1 or 4:5")
    return v


def validate_action(raw: Any) -> tuple[dict | None, str | None]:
    if not isinstance(raw, dict):
        return None, "action is not an object"
    atype = raw.get("type")
    if atype in (None, "none"):
        return None, None
    if not isinstance(atype, str) or atype not in ALL_TOOL_TYPES:
        return None, f"unknown action type '{atype}'"
    try:
        if atype == "edit_timeline":
            ops = raw.get("operations")
            if not isinstance(ops, list) or not ops:
                return None, "edit_timeline needs a non-empty operations list"
            if len(ops) > 40:
                return None, "edit_timeline allows at most 40 operations per action"
            cleaned = []
            for op in ops:
                if not isinstance(op, dict):
                    continue
                if op.get("op") not in ALLOWED_EDIT_OPS:
                    continue
                cleaned.append(op)
            if not cleaned:
                return None, "edit_timeline had no supported operations"
            out = {"type": "edit_timeline", "operations": cleaned}
            if raw.get("expected_revision") is not None:
                out["expected_revision"] = _c_int(raw, "expected_revision", 0, 1000000)
            return out, None

        if atype == "create_montage":
            ids = raw.get("asset_ids")
            if not isinstance(ids, list) or not (1 <= len(ids) <= 20):
                return None, "create_montage needs asset_ids list (1-20)"
            cleaned_ids = []
            for aid in ids:
                s = _c_str({"asset_id": aid}, "asset_id", 64, required=True)
                if s not in cleaned_ids:
                    cleaned_ids.append(s)
            dur = float(raw.get("clip_duration_s") or 3.0)
            if not (0.5 <= dur <= 20.0):
                return None, "clip_duration_s must be within 0.5-20 seconds"
            return {"type": "create_montage", "asset_ids": cleaned_ids,
                    "clip_duration_s": round(dur, 3), "aspect": _c_aspect(raw, "aspect")}, None

        if atype == "create_fast_job":
            options = raw.get("options") or {}
            try:
                parsed = JobOptions(**options)
                parsed.model_validate_semantic()
            except Exception as exc:  # noqa: BLE001
                return None, f"create_fast_job options invalid: {exc}"
            return {"type": "create_fast_job", "options": parsed.model_dump()}, None

        if atype == "qc_check":
            target = raw.get("target") or "latest_final"
            if target != "latest_final":
                return None, "qc_check target must be 'latest_final'"
            return {"type": "qc_check", "target": target}, None

        if atype in ("undo_timeline", "redo_timeline"):
            return {"type": atype, "aspect": _c_aspect(raw, "aspect")}, None

        if atype == "copy_aspect":
            src = _c_aspect(raw, "from", required=True)
            dst = _c_aspect(raw, "to", required=True)
            if src == dst:
                return None, "copy_aspect needs two different aspects ('from' and 'to')"
            return {"type": "copy_aspect", "from": src, "to": dst}, None

        if atype == "render_timeline":
            aspect = _c_aspect(raw, "aspect")
            platform = _c_str(raw, "platform", 32)
            if platform is not None and platform not in PLATFORMS:
                raise ValueError(f"platform must be one of {sorted(PLATFORMS)}")
            return {"type": "render_timeline", "aspect": aspect, "platform": platform}, None

        if atype in ("cancel_job", "retry_job"):
            return {"type": atype, "job_id": _c_str(raw, "job_id", 64, required=True)}, None

        if atype == "refresh_analysis":
            return {"type": atype, "asset_id": _c_str(raw, "asset_id", 64)}, None

        if atype == "generate_caption":
            return {"type": "generate_caption"}, None

        if atype == "set_active_aspect":
            aspect = _c_aspect(raw, "aspect", required=True)
            return {"type": "set_active_aspect", "aspect": aspect}, None

        if atype in ("approve_artifact", "reject_artifact"):
            return {
                "type": atype,
                "artifact_id": _c_str(raw, "artifact_id", 64),
                "notes": _c_str(raw, "notes", 500),
            }, None

        if atype == "publish":
            requested = raw.get("mode")
            action: dict[str, Any] = {
                "type": "publish",
                "artifact_id": _c_str(raw, "artifact_id", 64),
                "title": _c_str(raw, "title", 200),
                "description": _c_str(raw, "description", 2000),
            }
            platforms = raw.get("platforms")
            if platforms is not None:
                if not isinstance(platforms, list) or not platforms:
                    raise ValueError("platforms must be a non-empty list")
                cleaned_p: list[str] = []
                for p in platforms:
                    ps = str(p).strip()
                    if ps not in PLATFORMS:
                        raise ValueError(f"unknown platform '{ps}'; supported: {sorted(PLATFORMS)}")
                    if ps not in cleaned_p:
                        cleaned_p.append(ps)
                action["platforms"] = cleaned_p
            tags = raw.get("hashtags")
            if isinstance(tags, list):
                action["hashtags"] = [str(t).strip()[:60] for t in tags[:10] if str(t).strip()]
            action["mode"] = "dry_run"
            action["forced_dry_run"] = requested not in (None, "", "dry_run")
            return action, None

        if atype in ("retry_publish", "cancel_publish"):
            return {
                "type": atype,
                "publish_job_id": _c_str(raw, "publish_job_id", 64, required=True),
            }, None

        if atype == "delete_media":
            return {"type": atype, "asset_id": _c_str(raw, "asset_id", 64, required=True)}, None

        if atype == "delete_project":
            return {"type": atype, "delete_files": _c_bool(raw, "delete_files", False)}, None

        if atype == "get_project_state":
            return {"type": atype}, None
        if atype == "get_jobs":
            status = _c_str(raw, "status", 24)
            return {"type": atype, "status": status, "limit": _c_int(raw, "limit", 1, 25, 10)}, None
        if atype == "get_job":
            return {"type": atype, "job_id": _c_str(raw, "job_id", 64, required=True)}, None
        if atype == "get_job_log":
            return {
                "type": atype,
                "job_id": _c_str(raw, "job_id", 64, required=True),
                "tail_bytes": _c_int(raw, "tail_bytes", 256, 32000, 8000),
            }, None
        if atype == "get_app_logs":
            return {"type": atype, "lines": _c_int(raw, "lines", 10, 400, 120)}, None
        if atype == "get_qc_report":
            return {"type": atype, "artifact_id": _c_str(raw, "artifact_id", 64)}, None
        if atype == "get_render_report":
            return {"type": atype}, None
        if atype == "get_artifacts":
            return {"type": atype, "limit": _c_int(raw, "limit", 1, 50, 15)}, None
        if atype == "get_publish_jobs":
            return {"type": atype, "limit": _c_int(raw, "limit", 1, 25, 10)}, None
        if atype == "get_health":
            return {"type": atype}, None
        if atype == "get_timeline":
            return {"type": atype}, None
        if atype == "find_pauses":
            return {
                "type": atype, "asset_id": _c_str(raw, "asset_id", 64),
                "noise_db": _c_int(raw, "noise_db", -60, -10, -35),
                "min_pause_s": _c_int(raw, "min_pause_s", 0, 5, 1),
            }, None
        if atype == "get_analysis":
            return {"type": atype, "asset_id": _c_str(raw, "asset_id", 64)}, None
        if atype == "inspect_render":
            return {
                "type": atype,
                "artifact_id": _c_str(raw, "artifact_id", 64),
                "frames": _c_int(raw, "frames", 3, 10, 6),
            }, None
    except ValueError as exc:
        return None, f"{atype} invalid: {exc}"
    return None, f"unhandled action type '{atype}'"


# --------------------------------------------------------------------------- proposed precheck


def precheck_proposed(db: Session, project: Project, action: dict) -> str | None:
    atype = action.get("type")
    if atype in ("approve_artifact", "reject_artifact"):
        art = _approvable_artifact(db, project, action.get("artifact_id"))
        if art is None:
            return "no artifact found (render something first, or pass a valid artifact_id)"
        if art.type not in APPROVABLE_TYPES:
            return f"artifact type '{art.type}' cannot be approved/rejected"
        if not art.path or not Path(art.path).is_file():
            return "artifact file is missing on disk"
        return None
    if atype == "publish":
        art = _publishable_artifact(db, project, action.get("artifact_id"))
        if art is None:
            return "no final render to publish - render something first"
        if art.type not in ("final_video", "master_mix"):
            return f"artifact type '{art.type}' cannot be published"
        if not art.path or not Path(art.path).is_file():
            return "artifact file is missing on disk"
        platforms = action.get("platforms") or _default_platforms(project)
        if not platforms:
            return "no publish platforms"
        return None
    if atype in ("retry_publish", "cancel_publish"):
        pj = _resolve_publish_job(db, project, action.get("publish_job_id"))
        if pj is None:
            return f"publish job '{action.get('publish_job_id')}' not found in this project"
        return None
    if atype == "delete_media":
        asset = _resolve_asset(db, project, action.get("asset_id"))
        if asset is None:
            return f"media asset '{action.get('asset_id')}' not found in this project"
        return None
    if atype == "delete_project":
        return None
    return f"unknown proposed action '{atype}'"


# --------------------------------------------------------------------------- auto executors


def _apply_edit_timeline(db: Session, project: Project, action: dict) -> dict:
    from ..editor import service as plan_service
    from ..editor.ops import apply_operations
    from ..editor.plan import timeline_duration

    try:
        st = plan_service.get_state(db, project)
        aspect, doc, _meta = plan_service.get_or_create_doc(db, project, st.active_aspect)
        expected = action.get("expected_revision")
        if expected is not None and int(expected) != int(_meta.get("cursor") or 0):
            return {
                "ok": False,
                "error": f"revision conflict: expected {expected}, current {_meta.get('cursor')}",
                "summary": f"Timeline changed (current revision {_meta.get('cursor')}); re-read and retry.",
            }
        asset_info = plan_service.asset_info(db, project)
        mus_info = plan_service.music_info(project)
        new_doc, applied_ops, op_warnings = apply_operations(
            doc, action["operations"], asset_info=asset_info, music_info=mus_info
        )
        warnings = list(op_warnings)
        if applied_ops:
            try:
                plan_service.validate_references(new_doc, asset_info, mus_info)
            except plan_service.PlanError as exc:
                warnings.append(f"timeline unchanged: {exc}")
                applied_ops = []
        if applied_ops:
            saved = plan_service.save_doc(
                db, project, aspect, new_doc, source="ai", actor="ai",
                label=("AI: " + "; ".join(applied_ops))[:240],
                ops_json=json.dumps(applied_ops, separators=(",", ":")),
            )
            clip_count = sum(len(t.clips) for t in new_doc.tracks)
            failed = [w for w in warnings if "invalid" in w or "not found" in w or "cannot" in w]
            return {
                "ok": True,
                "summary": f"Applied {len(applied_ops)} timeline change(s) as revision {saved['revision']}",
                "warnings": warnings,
                "result": {
                    "applied": True,
                    "aspect": aspect,
                    "revision": saved["revision"],
                    "operations": applied_ops,
                    "completed_operations": applied_ops,
                    "failed_operations": failed,
                    "duration_s": timeline_duration(new_doc),
                    "clip_count": clip_count,
                    "track_count": len(new_doc.tracks),
                },
            }
        err = "; ".join(warnings) if warnings else "no timeline operation could be applied"
        return {"ok": False, "error": err, "summary": "Timeline unchanged: " + err[:240], "warnings": warnings}
    except plan_service.PlanError as exc:
        return {"ok": False, "error": str(exc), "summary": f"Timeline unchanged: {exc}", "warnings": []}


def _queue_job(db: Session, project: Project, job_type: str, options: dict) -> dict:
    from ..api.routes_jobs import _create_job_internal
    from ..jobs import runner

    job = _create_job_internal(db, project.id, job_type, options)
    runner.enqueue_job(job.id)
    return {
        "job_id": job.id,
        "job_type": job_type,
        "status": job.status,
        "options": options,
    }


def execute_auto(db: Session, project: Project, action: dict, provider=None) -> dict:
    atype = action.get("type")
    try:
        if atype == "edit_timeline":
            return _apply_edit_timeline(db, project, action)

        if atype == "set_active_aspect":
            from ..editor import service as plan_service
            aspect = action.get("aspect")
            if not is_valid_aspect(aspect):
                return {"ok": False, "error": "aspect must be W:H such as 9:16, 16:9, 1:1 or 4:5", "summary": "Invalid aspect"}
            st = plan_service.get_state(db, project)
            st.active_aspect = aspect
            st.updated_at = utcnow_iso()
            project.active_aspect = aspect
            db.commit()
            return {
                "ok": True,
                "summary": f"Active edit variant switched to {aspect}",
                "result": {"aspect": aspect, "active_aspect": aspect},
            }

        if atype == "create_montage":
            from ..editor import service as plan_service
            from ..editor.plan import AudioClip, MediaClip, Track, new_id, timeline_duration
            try:
                st = plan_service.get_state(db, project)
                aspect, doc, _meta = plan_service.get_or_create_doc(db, project, action.get("aspect") or st.active_aspect)
                assets = {a.id: a for a in db.scalars(select(MediaAsset).where(MediaAsset.project_id == project.id)).all()}
                clip_dur = float(action.get("clip_duration_s") or 3.0)
                tracks = doc.model_copy(deep=True)
                vt = next((t for t in tracks.tracks if t.kind == "video"), None)
                if vt is None:
                    vt = Track(id=new_id("trk"), kind="video", name="V1 \u2022 Video")
                    tracks.tracks.insert(0, vt)
                vt.clips = []
                cam = next((t for t in tracks.tracks if t.kind == "audio_camera"), None)
                if cam is not None:
                    cam.clips = []
                t0 = 0.0
                made = 0
                for aid in action.get("asset_ids") or []:
                    a = assets.get(aid)
                    if a is None or not Path(a.managed_path).is_file():
                        continue
                    probe = json.loads(a.probe_json) if a.probe_json else {}
                    total = float(probe.get("duration") or 0.0)
                    if total <= 0.05:
                        continue
                    dur = round(min(clip_dur, total - 0.05), 3)
                    if dur <= 0.05:
                        continue
                    lg = new_id("lg")
                    vt.clips.append(MediaClip(id=new_id("clp"), timeline_start_s=round(t0, 3), duration_s=dur,
                                              asset_id=aid, name=Path(a.managed_path).name, link_group=lg))
                    if a.has_audio and cam is not None:
                        cam.clips.append(AudioClip(id=new_id("clp"), timeline_start_s=round(t0, 3), duration_s=dur,
                                                   asset_id=aid, link_group=lg))
                    t0 += dur
                    made += 1
                if made == 0:
                    return {"ok": False, "error": "no usable source assets for montage", "summary": "Montage unchanged: no usable clips"}
                plan_service.validate_references(tracks, plan_service.asset_info(db, project), plan_service.music_info(project))
                saved = plan_service.save_doc(db, project, aspect, tracks, source="ai", actor="ai",
                                              label="AI: create montage", ops_json=json.dumps(["Create montage"]))
                return {"ok": True, "summary": f"Created montage of {made} clip(s) as revision {saved['revision']}",
                        "result": {"applied": True, "aspect": aspect, "revision": saved["revision"],
                                   "duration_s": timeline_duration(tracks), "clip_count": sum(len(t.clips) for t in tracks.tracks),
                                   "track_count": len(tracks.tracks)}}
            except Exception as exc:  # noqa: BLE001
                return {"ok": False, "error": str(exc), "summary": f"Montage failed: {exc}"}

        if atype in ("undo_timeline", "redo_timeline"):
            from ..editor import service as plan_service
            from ..editor.plan import PlanDoc, timeline_duration

            try:
                aspect = action.get("aspect")
                res = (
                    plan_service.undo_doc(db, project, aspect)
                    if atype == "undo_timeline"
                    else plan_service.redo_doc(db, project, aspect)
                )
            except plan_service.PlanError as exc:
                return {"ok": False, "error": str(exc), "summary": str(exc)}
            doc = PlanDoc.model_validate(res["doc"])
            dur = timeline_duration(doc)
            return {
                "ok": True,
                "summary": f"Timeline {'undone' if atype == 'undo_timeline' else 'redone'} to revision {res['revision']} ({res['aspect']})",
                "result": {
                    "aspect": res["aspect"],
                    "revision": res["revision"],
                    "cursor": res["cursor"],
                    "max_revision": res["max_revision"],
                    "duration_s": dur,
                },
            }

        if atype == "copy_aspect":
            from ..editor import service as plan_service

            try:
                res = plan_service.copy_aspect(db, project, action["from"], action["to"])
            except plan_service.PlanError as exc:
                return {"ok": False, "error": str(exc), "summary": str(exc)}
            return {
                "ok": True,
                "summary": f"Copied {action['from']} timeline to {action['to']} (revision {res.get('revision', '?')})",
                "result": {
                    "from": action["from"],
                    "to": action["to"],
                    "aspect": res.get("aspect"),
                    "revision": res.get("revision"),
                },
            }

        if atype == "render_timeline":
            platform = action.get("platform") or (
                project.platform if project.platform in PLATFORMS else "instagram_reels"
            )
            opts: dict[str, Any] = {"platform": platform}
            if action.get("aspect"):
                opts["aspect"] = action["aspect"]
            result = _queue_job(db, project, "timeline", opts)
            return {
                "ok": True,
                "summary": f"Timeline render queued (job {result['job_id'][:8]}, {opts.get('aspect') or 'active version'})",
                "result": result,
            }

        if atype == "create_fast_job":
            result = _queue_job(db, project, "fast_reel", action["options"])
            return {
                "ok": True,
                "summary": f"Fast reel job queued (job {result['job_id'][:8]}, {action['options'].get('duration_s')}s)",
                "result": result,
            }

        if atype == "qc_check":
            latest_final = db.scalars(
                select(Artifact)
                .where(Artifact.project_id == project.id, Artifact.type == "final_video")
                .order_by(Artifact.created_at.desc())
                .limit(1)
            ).first()
            if latest_final is None:
                return {"ok": False, "error": "no final render exists to QC", "summary": "No final render exists to QC"}
            result = _queue_job(db, project, "qc_check", {"artifact_id": latest_final.id})
            return {
                "ok": True,
                "summary": f"QC check queued (job {result['job_id'][:8]}) on latest final",
                "result": result,
            }

        if atype == "cancel_job":
            job = _resolve_job(db, project, action.get("job_id"))
            if job is None:
                return {"ok": False, "error": "job not found in this project", "summary": "Job not found"}
            from ..jobs import runner

            if not runner.request_cancel(job.id):
                return {
                    "ok": False,
                    "error": f"job {job.id[:8]} is not active (status {job.status})",
                    "summary": f"Job {job.id[:8]} is not active",
                }
            return {
                "ok": True,
                "summary": f"Cancel requested for job {job.id[:8]}",
                "result": {"job_id": job.id, "cancel_requested": True},
            }

        if atype == "retry_job":
            job = _resolve_job(db, project, action.get("job_id"))
            if job is None:
                return {"ok": False, "error": "job not found in this project", "summary": "Job not found"}
            if job.status not in ("succeeded", "failed", "cancelled"):
                return {
                    "ok": False,
                    "error": f"only finished jobs can be retried (status {job.status})",
                    "summary": f"Job {job.id[:8]} is still {job.status}",
                }
            active = db.scalars(
                select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
            ).first()
            if active is not None:
                return {
                    "ok": False,
                    "error": f"project already has an active job ({active.id}, {active.status})",
                    "summary": "Project already has an active job",
                }
            from ..jobs import runner

            retry = Job(
                id=new_id(), project_id=project.id, job_type=job.job_type,
                status="queued", options_json=job.options_json,
            )
            db.add(retry)
            try:
                db.commit()
            except Exception:  # noqa: BLE001
                db.rollback()
                return {"ok": False, "error": "could not queue retry (active job guard)", "summary": "Retry failed"}
            runner.enqueue_job(retry.id)
            return {
                "ok": True,
                "summary": f"Retry queued for {job.job_type} (job {retry.id[:8]})",
                "result": {"job_id": retry.id, "job_type": retry.job_type, "status": retry.status},
            }

        if atype == "refresh_analysis":
            assets = db.scalars(
                select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)
            ).all()
            if action.get("asset_id"):
                assets = [a for a in assets if a.id == action["asset_id"]]
                if not assets:
                    return {"ok": False, "error": "media asset not found in this project", "summary": "Asset not found"}
            if not assets:
                return {"ok": False, "error": "no media assets in this project", "summary": "No media assets"}
            from ..api.routes_jobs import queue_analysis_job
            job = queue_analysis_job(db, project.id, asset_id=action.get("asset_id"), force=True)
            return {
                "ok": True,
                "summary": f"Analysis job queued in background for {len(assets)} clip(s) (job {job.id[:8]})",
                "result": {"job_id": job.id, "job_type": "analysis", "status": job.status,
                           "asset_id": action.get("asset_id"), "asset_count": len(assets)},
            }

        if atype == "generate_caption":
            caption = caption_for_project(db, project, provider=provider)
            return {
                "ok": True,
                "summary": f"Caption generated: '{caption['title']}'",
                "result": caption,
            }
    except HTTPException as exc:
        msg = _http_error(exc)
        return {"ok": False, "error": msg, "summary": f"{atype} failed: {clip_text(msg, 160)}"}
    except Exception as exc:  # noqa: BLE001
        msg = f"{type(exc).__name__}: {clip_text(exc, 250)}"
        return {"ok": False, "error": msg, "summary": f"{atype} failed: {clip_text(msg, 160)}"}
    return {"ok": False, "error": f"unknown auto action '{atype}'", "summary": f"{atype} failed"}


# --------------------------------------------------------------------------- proposed executors


def _strip_asset_from_plans(db: Session, project: Project, asset_id: str) -> dict:
    from ..editor import service as plan_service
    from ..editor.plan import timeline_duration

    revisions: dict[str, int] = {}
    st = plan_service.get_state(db, project)
    original_active = st.active_aspect
    heads = db.scalars(select(EditPlanHead).where(EditPlanHead.project_id == project.id)).all()
    for head in heads:
        aspect = head.aspect
        _, doc, _ = plan_service.get_or_create_doc(db, project, aspect)
        removed = False
        for trk in doc.tracks:
            before = len(trk.clips)
            trk.clips = [
                c for c in trk.clips
                if not ((c.kind in ("media", "audio")) and getattr(c, "asset_id", None) == asset_id)
            ]
            if len(trk.clips) != before:
                removed = True
        if removed:
            saved = plan_service.save_doc(
                db, project, aspect, doc, source="ai", label="AI: removed clips of deleted media"
            )
            revisions[aspect] = saved["revision"]
    st = plan_service.get_state(db, project)
    if st.active_aspect != original_active:
        st.active_aspect = original_active
        db.commit()
    return revisions


def execute_proposed(db: Session, project: Project, action: dict) -> dict:
    atype = action.get("type")
    project_id = project.id
    try:
        if atype in ("approve_artifact", "reject_artifact"):
            from ..api import routes_artifacts

            art = _approvable_artifact(db, project, action.get("artifact_id"))
            if art is None:
                raise RuntimeError("no artifact found to approve/reject")
            decision = "approved" if atype == "approve_artifact" else "rejected"
            out = routes_artifacts.approve_artifact(
                project_id, art.id, ApprovalCreate(decision=decision, notes=action.get("notes")), db
            )
            return {
                "ok": True,
                "summary": f"Artifact {art.id[:8]} {decision}",
                "result": {
                    "approval_id": out["id"],
                    "artifact_id": art.id,
                    "decision": decision,
                    "file_status": out.get("file_status"),
                },
            }

        if atype == "publish":
            from ..api import routes_publish

            art = _publishable_artifact(db, project, action.get("artifact_id"))
            if art is None:
                raise RuntimeError("no final render to publish")
            platforms = action.get("platforms") or _default_platforms(project)
            body = routes_publish.PublishRequest(
                artifact_id=art.id,
                platforms=platforms,
                mode="dry_run",
                title=action.get("title"),
                description=action.get("description"),
                hashtags=action.get("hashtags"),
            )
            out = routes_publish.create_publish_request(project_id, body, db)
            return {
                "ok": True,
                "summary": f"Dry-run publish created (job {out['id'][:8]}, {', '.join(platforms)}) - nothing was uploaded",
                "result": {
                    "publish_job_id": out["id"],
                    "artifact_id": art.id,
                    "platforms": out["platforms"],
                    "mode": out["mode"],
                    "status": out["status"],
                },
            }

        if atype in ("retry_publish", "cancel_publish"):
            from ..api import routes_publish

            pj = _resolve_publish_job(db, project, action.get("publish_job_id"))
            if pj is None:
                raise RuntimeError("publish job not found in this project")
            out = (
                routes_publish.retry_publish(pj.id, db)
                if atype == "retry_publish"
                else routes_publish.cancel_publish(pj.id, db)
            )
            return {
                "ok": True,
                "summary": f"Publish job {pj.id[:8]} {out.get('status')}",
                "result": {
                    "publish_job_id": out["id"],
                    "status": out.get("status"),
                    "mode": out.get("mode"),
                },
            }

        if atype == "delete_media":
            from ..api import routes_media

            asset = _resolve_asset(db, project, action.get("asset_id"))
            if asset is None:
                raise RuntimeError("media asset not found in this project")
            out = routes_media.delete_media(project_id, asset.id, db)
            revisions = _strip_asset_from_plans(db, project, asset.id)
            kept = bool(out.get("original_kept"))
            return {
                "ok": True,
                "summary": (
                    f"Removed linked clip '{out['filename']}' from the project (original file kept) and removed its timeline clips"
                    if kept
                    else f"Deleted uploaded clip '{out['filename']}' and removed its timeline clips"
                ),
                "result": {
                    "deleted_id": out["deleted_id"],
                    "filename": out["filename"],
                    "original_kept": kept,
                    "timeline_revisions": revisions,
                },
            }

        if atype == "delete_project":
            from ..api import routes_projects

            delete_files = bool(action.get("delete_files", False))
            out = routes_projects.delete_project(project_id, delete_files=delete_files, db=db)
            return {
                "ok": True,
                "project_deleted": True,
                "summary": f"Project {project_id} deleted" + (" with its folder" if delete_files else " (files kept)"),
                "result": {
                    "deleted_id": out.get("deleted_id", project_id),
                    "files_deleted": bool(out.get("files_deleted")),
                },
            }
    except HTTPException as exc:
        msg = _http_error(exc)
        return {"ok": False, "error": msg, "summary": f"{atype} failed: {clip_text(msg, 160)}"}
    except RuntimeError as exc:
        return {"ok": False, "error": str(exc), "summary": str(exc)}
    except Exception as exc:  # noqa: BLE001
        msg = f"{type(exc).__name__}: {clip_text(exc, 250)}"
        return {"ok": False, "error": msg, "summary": f"{atype} failed: {clip_text(msg, 160)}"}
    return {"ok": False, "error": f"unknown proposed action '{atype}'", "summary": f"{atype} failed"}


# --------------------------------------------------------------------------- captions


CAPTION_SYSTEM_PROMPT = """You write short social media captions for motorcycle riding reels (POV/street rides).

Return ONLY a JSON object, no markdown fences, exactly:
{"title": string, "description": string, "hashtags": [string]}

Rules:
- title: max 90 characters, punchy, no clickbait, no quotes inside
- description: max 400 characters, one or two sentences that make a viewer want to watch
- hashtags: 4 to 6 items, each starting with '#', lowercase letters/numbers/underscores only, no spaces, relevant to motorcycle street riding (e.g. #motovlog #streetriding)
- Match the tone of the ride context you are given; never invent events that are not implied by it."""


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


def caption_for_project(db: Session, project: Project, provider=None) -> dict:
    if provider is None:
        defn, row, key = resolve_provider(db)
    else:
        defn, row, key = provider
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
        json_mode=True,
    )
    if not result.ok:
        raise error(502, "provider_error", f"{defn.display} request failed ({result.error_code}): {result.error_message}")
    data = extract_json_dict(result.reply_preview or "", key_hints=("title", "description", "hashtags"))
    if data is None:
        raise error(502, "provider_error", "the model reply was not valid JSON; try again or write the caption manually")
    title = str(data.get("title") or "").strip()[:100]
    description = str(data.get("description") or "").strip()[:1000]
    hashtags: list[str] = []
    for tag in (data.get("hashtags") or [])[:8]:
        cleaned = _sanitize_hashtag(str(tag))
        if cleaned and cleaned not in hashtags:
            hashtags.append(cleaned)
    if not title:
        raise error(502, "provider_error", "the model reply had no usable title; try again or write the caption manually")
    return {"title": title, "description": description, "hashtags": hashtags}
