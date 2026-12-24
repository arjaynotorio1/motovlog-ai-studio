import json
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db import SessionLocal, get_db
from ..jobs import runner
from ..models import Artifact, Job, MediaAsset, Project, StageRun, new_id
from ..schemas import AnalysisJobOptions, JobCreate, JobOptions, JobOut, QCJobOptions, StageRunOut
from .helpers import error
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api", tags=["jobs"])


def get_job_or_404(job_id: str, db: Session) -> Job:
    job = db.get(Job, job_id)
    if job is None:
        raise error(404, "not_found", f"job {job_id} not found")
    return job


def _validated_options_json(job_type: str, options: dict) -> str:
    revision_id = None
    if job_type == "qc_check":
        parsed = QCJobOptions(**options)
        return json.dumps({"artifact_id": parsed.artifact_id}, separators=(",", ":"))
    if job_type == "analysis":
        parsed = AnalysisJobOptions(**(options or {}))
        return json.dumps(parsed.model_dump(), separators=(",", ":"))
    if job_type == "timeline":
        from ..config import PLATFORMS
        platform = str((options or {}).get("platform") or "instagram_reels")
        if platform not in PLATFORMS:
            raise ValueError(f"platform must be one of {sorted(PLATFORMS)}")
        out = {"platform": platform}
        aspect = (options or {}).get("aspect")
        if aspect is not None:
            from ..editor.plan import is_valid_aspect
            aspect = str(aspect).strip()
            if not is_valid_aspect(aspect):
                raise ValueError("aspect must be W:H (for example 9:16, 16:9, 1:1 or 4:5)")
            out["aspect"] = aspect
        for key in ("fps",):
            if (options or {}).get(key) is not None:
                try:
                    iv = int(options[key])
                except (TypeError, ValueError):
                    raise ValueError(f"{key} must be an integer")
                if iv not in (24, 25, 30, 50, 60):
                    raise ValueError("fps must be one of 24, 25, 30, 50, 60")
                out[key] = iv
        for key, lo, hi in (("width", 240, 7680), ("height", 240, 7680), ("crf", 14, 32)):
            if (options or {}).get(key) is not None:
                try:
                    iv = int(options[key])
                except (TypeError, ValueError):
                    raise ValueError(f"{key} must be an integer")
                if not (lo <= iv <= hi) or (key in ("width", "height") and iv % 2):
                    raise ValueError(f"{key} must be an even number in [{lo}, {hi}]" if key in ("width", "height") else f"{key} must be in [{lo}, {hi}]")
                out[key] = iv
        if (options or {}).get("audio_bitrate") is not None:
            try:
                ab = int(options["audio_bitrate"])
            except (TypeError, ValueError):
                raise ValueError("audio_bitrate must be an integer")
            if ab not in (96, 128, 192, 256):
                raise ValueError("audio_bitrate must be one of 96, 128, 192, 256")
            out["audio_bitrate"] = ab
        if (options or {}).get("output_filename") is not None:
            name = str(options["output_filename"]).strip()
            import re as _re
            if not name or not _re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.mp4", name):
                raise ValueError("output_filename must be a bare .mp4 filename (no folders)")
            out["output_filename"] = name
        if (options or {}).get("codec") is not None:
            codec = str(options["codec"]).lower()
            if codec not in ("h264", "hevc"):
                raise ValueError("codec must be h264 or hevc")
            out["codec"] = codec
        return json.dumps(out, separators=(",", ":"))
    parsed = JobOptions(**options)
    parsed.model_validate_semantic()
    return json.dumps(parsed.model_dump(), separators=(",", ":"))


def _create_job_internal(db: Session, project_id: str, job_type: str, options: dict) -> Job:
    project = db.get(Project, project_id)
    if project is None:
        raise error(404, "not_found", f"project {project_id} not found")
    try:
        options_json = _validated_options_json(job_type, options)
    except ValueError as exc:
        raise error(422, "invalid_options", str(exc))

    revision_id = None
    if job_type == "analysis":
        opts = json.loads(options_json)
        aid = opts.get("asset_id")
        if aid:
            asset = db.get(MediaAsset, aid)
            if asset is None or asset.project_id != project.id:
                raise error(404, "asset_not_found", "media asset not found in this project")
        else:
            has_any = db.scalars(select(MediaAsset).where(MediaAsset.project_id == project.id).limit(1)).first()
            if has_any is None:
                raise error(409, "no_media", "no media assets registered in this project")
    elif job_type == "qc_check":
        artifact = db.get(Artifact, json.loads(options_json)["artifact_id"])
        if artifact is None or artifact.project_id != project.id:
            raise error(404, "artifact_not_found", "qc artifact not found in this project")
        if artifact.type not in {"final_video", "master_mix", "preview"}:
            raise error(422, "not_qcable", f"cannot QC artifact type '{artifact.type}'")
        revision_id = artifact.revision_id
    elif job_type == "timeline":
        from ..editor import service as plan_service
        opts = json.loads(options_json)
        want_aspect = opts.get("aspect")
        try:
            if want_aspect:
                aspect, doc, _meta = plan_service.get_or_create_doc(db, project, want_aspect)
                if plan_service.timeline_duration(doc) <= 0.0:
                    raise plan_service.PlanError("the timeline is empty - add clips before rendering")
                plan_service.validate_references(doc, plan_service.asset_info(db, project), plan_service.music_info(project))
                revision_id = int(_meta.get("cursor") or 0) or None
                db.commit()
            else:
                _aspect, _doc, _meta = plan_service.current_doc_for_render(db, project)
                revision_id = int(_meta.get("cursor") or 0) or None
        except plan_service.PlanError as exc:
            raise error(409, "timeline_unavailable", str(exc))
    else:
        opts = json.loads(options_json)
        mf = opts.get("music_file")
        if mf:
            from ..editor import service as plan_service
            if mf not in plan_service.music_list(project):
                raise error(400, "music_missing", f"music file not found in AUDIO/music: {mf}")
        from ..config import VIDEO_EXTS
        input_dir = Path(project.root_path) / "INPUT"
        local_inputs = []
        if input_dir.is_dir():
            local_inputs = [
                p for p in input_dir.rglob("*")
                if p.is_file() and p.suffix.lower() in VIDEO_EXTS and not p.name.startswith(".")
            ]
        has_media = db.scalars(
            select(MediaAsset).where(MediaAsset.project_id == project.id).limit(1)
        ).first()
        if not has_media:
            raise error(409, "no_media", "import or link at least one clip before running a job")
        if not local_inputs:
            raise error(
                409, "linked_media_only",
                "Fast Reel works on browser-uploaded project copies in INPUT/. Your originals are linked in place - "
                "edit the timeline and use Render, or upload a copy if you need the Fast Reel path.",
            )

    active = db.scalars(
        select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
    ).first()
    if active:
        raise error(409, "job_active", f"project already has an active job ({active.id}, {active.status})")

    job = Job(
        id=new_id(),
        project_id=project.id,
        job_type=job_type,
        status="queued",
        options_json=options_json,
        revision_id=revision_id,
    )
    db.add(job)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        active = db.scalars(
            select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
        ).first()
        if active is not None:
            raise error(409, "job_active", f"project already has an active job ({active.id}, {active.status})")
        raise error(409, "job_active", "project already has an active job")
    return job


def queue_analysis_job(db: Session, project_id: str, asset_id: str | None = None, force: bool = False) -> Job:
    """Create and enqueue a background analysis job (existing job runner)."""
    opts: dict = {"force": bool(force)}
    if asset_id:
        opts["asset_id"] = asset_id
    job = _create_job_internal(db, project_id, "analysis", opts)
    runner.enqueue_job(job.id)
    return job


@router.post("/projects/{project_id}/jobs", status_code=202)
def create_job(project_id: str, body: JobCreate, db: Session = Depends(get_db)):
    job = _create_job_internal(db, project_id, body.job_type, body.options)
    runner.enqueue_job(job.id)
    return _job_out(db, job)


@router.get("/projects/{project_id}/jobs")
def list_jobs(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    rows = db.scalars(
        select(Job).where(Job.project_id == project.id).order_by(Job.created_at.desc())
    ).all()
    return {"jobs": [_job_out(db, j) for j in rows]}


@router.post("/jobs/{job_id}/retry", status_code=202)
def retry_job(job_id: str, db: Session = Depends(get_db)):
    job = get_job_or_404(job_id, db)
    if job.status not in {"succeeded", "failed", "cancelled"}:
        raise error(409, "job_active", "only finished jobs can be retried")
    project = db.get(Project, job.project_id)
    if project is None:
        raise error(404, "not_found", "project missing")
    active = db.scalars(
        select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
    ).first()
    if active:
        raise error(409, "job_active", f"project already has an active job ({active.id}, {active.status})")
    retry = Job(
        id=new_id(),
        project_id=project.id,
        job_type=job.job_type,
        status="queued",
        options_json=job.options_json,
    )
    db.add(retry)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        active = db.scalars(
            select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
        ).first()
        detail = (
            f"project already has an active job ({active.id}, {active.status})"
            if active is not None else "project already has an active job"
        )
        raise error(409, "job_active", detail)
    runner.enqueue_job(retry.id)
    return _job_out(db, retry)


@router.get("/jobs/{job_id}")
def get_job(job_id: str, db: Session = Depends(get_db)):
    job = get_job_or_404(job_id, db)
    return _job_out(db, job)


@router.get("/jobs/{job_id}/log", response_class=PlainTextResponse)
def get_log(
    job_id: str,
    offset: int = Query(default=0, ge=0),
    max_bytes: int = Query(default=65536, ge=256, le=1_000_000),
    db: Session = Depends(get_db),
):
    job = get_job_or_404(job_id, db)
    if not job.log_path or not Path(job.log_path).is_file():
        return PlainTextResponse("", status_code=200)
    data = Path(job.log_path).read_bytes()
    size = len(data)
    window = data[offset:offset + max_bytes]
    return PlainTextResponse(
        window.decode("utf-8", errors="replace"),
        headers={"X-Log-Size": str(size), "X-Log-Offset": str(offset)},
    )


@router.post("/jobs/{job_id}/cancel", status_code=202)
def cancel_job(job_id: str, db: Session = Depends(get_db)):
    get_job_or_404(job_id, db)
    if not runner.request_cancel(job_id):
        raise error(409, "not_cancellable", "job is not active")
    return {"job_id": job_id, "cancel_requested": True}


@router.get("/projects/{project_id}/events/stream")
def project_events_stream(project_id: str, db: Session = Depends(get_db)):
    """Server-Sent Events progress stream (polling remains the fallback)."""
    from fastapi.responses import StreamingResponse
    import time as _time
    project = get_project_or_404(project_id, db)
    def gen():
        for _ in range(180):
            with SessionLocal() as s:
                jobs = s.scalars(
                    select(Job).where(Job.project_id == project.id).order_by(Job.created_at.desc()).limit(10)
                ).all()
                payload = [
                    {"id": j.id, "status": j.status, "job_type": j.job_type,
                     "progress": j.progress or 0, "revision_id": j.revision_id,
                     "error": j.error_summary}
                    for j in jobs
                ]
            import json as _json
            yield f"event: jobs\ndata: {_json.dumps(payload)}\n\n"
            _time.sleep(1.0)
    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _job_out(db: Session, job: Job) -> dict:
    stages = db.scalars(
        select(StageRun)
        .where(StageRun.job_id == job.id)
        .order_by(StageRun.started_at.nulls_last(), StageRun.id)
    ).all()
    out = JobOut(
        id=job.id,
        project_id=job.project_id,
        job_type=job.job_type,
        status=job.status,
        requested_options=json.loads(job.options_json),
        created_at=job.created_at,
        started_at=job.started_at,
        finished_at=job.finished_at,
        cancel_requested=bool(job.cancel_requested),
        error=job.error_summary,
        revision_id=job.revision_id,
        progress=job.progress or 0,
        outputs=json.loads(job.outputs_json) if job.outputs_json else None,
        stages=[
            StageRunOut(
                name=s.stage_name, status=s.status, attempt=s.attempt,
                started_at=s.started_at, finished_at=s.finished_at,
                error_details=s.error_details,
            )
            for s in stages
        ],
    )
    return out.model_dump()
