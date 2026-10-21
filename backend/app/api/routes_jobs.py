import json
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..jobs import runner
from ..models import Job, MediaAsset, Project, StageRun, new_id
from ..schemas import JobOptions, JobOut, StageRunOut, options_to_json
from .helpers import error
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api", tags=["jobs"])


def get_job_or_404(job_id: str, db: Session) -> Job:
    job = db.get(Job, job_id)
    if job is None:
        raise error(404, "not_found", f"job {job_id} not found")
    return job


@router.post("/projects/{project_id}/jobs", status_code=202)
def create_job(project_id: str, body: JobOptions, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    try:
        body.model_validate_semantic()
    except ValueError as exc:
        raise error(422, "invalid_options", str(exc))

    if body.music_path and not Path(body.music_path).is_file():
        raise error(400, "music_missing", f"music file not found: {body.music_path}")

    has_media = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == project.id).limit(1)
    ).first()
    if not has_media:
        raise error(409, "no_media", "import at least one clip into INPUT/ before running a job")

    active = db.scalars(
        select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
    ).first()
    if active:
        raise error(409, "job_active", f"project already has an active job ({active.id}, {active.status})")

    job = Job(
        id=new_id(),
        project_id=project.id,
        job_type="fast_reel",
        status="queued",
        options_json=options_to_json(body),
    )
    db.add(job)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise error(409, "job_active", "project already has an active job")
    runner.enqueue_job(job.id)
    return _job_out(db, job)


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
