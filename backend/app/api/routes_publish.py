import hashlib
import json
import pathlib
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import PLATFORMS, settings
from ..db import get_db
from ..models import Artifact, Approval, PublishJob, PublishResult, Project, new_id, utcnow_iso
from .helpers import error
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api", tags=["publish"])

MANILA = timezone(timedelta(hours=8))
MAX_ATTEMPTS = 5


class PublishRequest(BaseModel):
    artifact_id: str
    platforms: list[str] = Field(min_length=1)
    mode: str = "now"
    scheduled_at: str | None = None
    title: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    hashtags: list[str] | None = None

    @field_validator("platforms")
    @classmethod
    def _platforms(cls, v: list[str]) -> list[str]:
        cleaned = [p.strip() for p in v]
        bad = [p for p in cleaned if p not in PLATFORMS]
        if bad:
            raise ValueError(f"unknown platforms: {bad}; supported: {sorted(PLATFORMS)}")
        if len(set(cleaned)) != len(cleaned):
            raise ValueError("duplicate platforms")
        return cleaned

    @field_validator("mode")
    @classmethod
    def _mode(cls, v: str) -> str:
        if v not in {"now", "schedule", "dry_run"}:
            raise ValueError("mode must be 'now', 'schedule' or 'dry_run'")
        return v


class PublishCallback(BaseModel):
    idempotency_key: str
    platform: str
    state: str
    external_id: str | None = None
    detail: str | None = None


def _idempotency_key(artifact_id: str, platforms: list[str], mode: str, scheduled_at: str | None) -> str:
    raw = "|".join([artifact_id, ",".join(sorted(platforms)), mode, scheduled_at or ""])
    return hashlib.sha256(raw.encode()).hexdigest()


def _require_webhook():
    if not settings.n8n_webhook_url:
        raise error(
            409, "webhook_not_configured",
            "no n8n webhook configured. Set STUDIO_N8N_WEBHOOK_URL (and STUDIO_N8N_WEBHOOK_SECRET) "
            "in the backend environment and restart.",
        )


def _submit_to_n8n(payload: dict) -> tuple[bool, str | None]:
    headers = {"Content-Type": "application/json"}
    if settings.n8n_webhook_secret:
        headers["X-Studio-Secret"] = settings.n8n_webhook_secret
    response = httpx.post(
        settings.n8n_webhook_url, json=payload, headers=headers, timeout=30.0
    )
    if 200 <= response.status_code < 300:
        return True, response.text[:500]
    return False, f"n8n webhook returned HTTP {response.status_code}: {response.text[:500]}"


def _submit_publish_job(db: Session, job: PublishJob) -> PublishJob:
    if job.status not in ("scheduled", "failed"):
        return job
    if job.mode != "dry_run":
        _require_webhook()
    job.attempts += 1
    job.status = "submitting"
    db.commit()
    if job.mode == "dry_run":
        job.status = "dry_run"
        job.submitted_at = utcnow_iso()
        for res in db.scalars(select(PublishResult).where(PublishResult.publish_job_id == job.id)):
            res.state = "dry_run"
            res.detail = "dry run: n8n was not called"
            res.updated_at = utcnow_iso()
        db.commit()
        return job
    try:
        ok, detail = _submit_to_n8n(json.loads(job.payload_json or "{}"))
    except httpx.HTTPError as exc:
        ok, detail = False, f"could not reach n8n: {type(exc).__name__}: {exc}"
    if ok:
        job.status = "submitted"
        job.submitted_at = utcnow_iso()
        job.last_error = None
        for res in db.scalars(select(PublishResult).where(PublishResult.publish_job_id == job.id)):
            # A fast workflow can report its callback (published/failed) while
            # the webhook call is still in flight - never downgrade that.
            if res.state == "pending":
                res.state = "submitted"
                res.detail = (detail or "")[:2000] or None
                res.updated_at = utcnow_iso()
        _recompute_publish_status(db, job)
    else:
        job.status = "failed"
        job.last_error = detail
    db.commit()
    return job


@router.post("/projects/{project_id}/publish", status_code=201)
def create_publish_request(project_id: str, body: PublishRequest, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    artifact = db.get(Artifact, body.artifact_id)
    if artifact is None or artifact.project_id != project.id:
        raise error(404, "artifact_not_found", "artifact not found in this project")
    if artifact.type not in {"final_video", "master_mix"}:
        raise error(422, "not_publishable", f"artifact type '{artifact.type}' cannot be published")
    path_ok = artifact.path and pathlib.Path(artifact.path).is_file()
    if not path_ok:
        raise error(409, "file_missing", "artifact file is missing on disk")

    approval = db.scalars(
        select(Approval).where(
            Approval.artifact_id == artifact.id,
            Approval.decision == "approved",
        ).order_by(Approval.created_at.desc()).limit(1)
    ).first()
    if body.mode != "dry_run":
        if approval is None:
            raise error(
                403, "not_approved",
                "publishing requires an approved review of this exact artifact first "
                "(use Approve in the review table, or run a dry_run to test the contract).",
            )
        if approval.artifact_size is not None and approval.artifact_size != artifact_size(artifact.path):
            raise error(409, "file_changed", "the file changed since it was approved; review it again")

    scheduled_at = None
    if body.mode == "schedule":
        if not body.scheduled_at:
            raise error(422, "missing_schedule", "mode 'schedule' requires scheduled_at (ISO-8601 with offset)")
        try:
            when = datetime.fromisoformat(body.scheduled_at)
        except ValueError:
            raise error(422, "bad_schedule", "scheduled_at must be ISO-8601, e.g. 2026-10-23T18:30:00+08:00")
        if when.tzinfo is None:
            raise error(422, "bad_schedule", "scheduled_at must include a UTC offset (Asia/Manila is +08:00)")
        when_utc = when.astimezone(timezone.utc)
        if when_utc <= datetime.now(timezone.utc):
            raise error(422, "schedule_past", "scheduled_at must be in the future")
        scheduled_at = when_utc.isoformat()

    key = _idempotency_key(body.artifact_id, body.platforms, body.mode, scheduled_at)
    existing = db.scalars(
        select(PublishJob).where(PublishJob.idempotency_key == key).limit(1)
    ).first()
    if existing is not None:
        raise error(
            409, "duplicate_publish",
            f"an identical publish request already exists (idempotency key match); "
            f"existing publish job id: {existing.id}, status: {existing.status}",
        )

    job = PublishJob(
        id=new_id(),
        project_id=project.id,
        artifact_id=artifact.id,
        mode=body.mode,
        platforms_json=json.dumps(body.platforms),
        metadata_json=json.dumps({
            "title": body.title,
            "description": body.description,
            "hashtags": body.hashtags or [],
        }, separators=(",", ":")),
        scheduled_at=scheduled_at,
        status="scheduled",
        idempotency_key=key,
    )
    db.add(job)
    db.commit()
    payload = {
        "idempotency_key": job.idempotency_key,
        "publish_job_id": job.id,
        "project": {"id": project.id, "name": project.name},
        "artifact": {
            "id": artifact.id,
            "type": artifact.type,
            "path": artifact.path,
            "filename": artifact.path.replace("\\", "/").rsplit("/", 1)[-1],
            "size_bytes": artifact_size(artifact.path),
            "approved_at": approval.created_at if approval else None,
        },
        "media_delivery": "local_path",
        "platforms": body.platforms,
        "mode": body.mode,
        "metadata": json.loads(job.metadata_json or "{}"),
        "scheduled_at": scheduled_at,
        "created_at": job.created_at,
    }
    job.payload_json = json.dumps(payload, separators=(",", ":"))
    for platform in body.platforms:
        db.add(PublishResult(id=new_id(), publish_job_id=job.id, platform=platform, state="pending"))
    db.commit()

    if body.mode in ("now", "dry_run"):
        job = _submit_publish_job(db, job)
    return _publish_out(db, job)


def artifact_size(path: str) -> int | None:
    import pathlib
    try:
        return pathlib.Path(path).stat().st_size
    except OSError:
        return None


def _recompute_publish_status(db: Session, job: PublishJob) -> str:
    """Derive overall status from per-platform result states.

    Dry-run and cancelled jobs keep their explicit states. Terminal successful
    platform results are never downgraded by later failed/duplicate callbacks.
    """
    if job.mode == "dry_run":
        return job.status
    if job.status == "cancelled":
        return job.status
    results = db.scalars(
        select(PublishResult).where(PublishResult.publish_job_id == job.id)
    ).all()
    states = [(r.state or "pending").lower() for r in results]
    if not states:
        return job.status
    published = sum(1 for s in states if s == "published")
    failed = sum(1 for s in states if s == "failed")
    pending = sum(1 for s in states if s in ("pending", "submitted", "submitting", "scheduled", "queued"))
    if published == len(states):
        derived = "published"
    elif published > 0 and failed > 0:
        derived = "partially_published"
    elif failed == len(states):
        derived = "failed"
    elif pending > 0:
        # Keep a submission-level failure if webhook delivery itself failed;
        # otherwise accepted by n8n and final platform outcomes are pending.
        derived = "submitted" if job.status in ("submitted", "submitting") else job.status
    elif published > 0:
        derived = "published"
    elif failed > 0:
        derived = "failed"
    else:
        derived = job.status
    if job.status not in ("scheduled", "failed") or derived in ("published", "partially_published"):
        job.status = derived
    elif job.status == "failed" and derived != "failed":
        # A late callback for an already-failed submission can still prove a platform outcome.
        job.status = derived
    return job.status


def _publish_out(db: Session, job: PublishJob) -> dict:
    results = db.scalars(
        select(PublishResult).where(PublishResult.publish_job_id == job.id).order_by(PublishResult.platform)
    ).all()
    return {
        "id": job.id,
        "project_id": job.project_id,
        "artifact_id": job.artifact_id,
        "mode": job.mode,
        "platforms": json.loads(job.platforms_json),
        "status": job.status,
        "scheduled_at": job.scheduled_at,
        "submitted_at": job.submitted_at,
        "attempts": job.attempts,
        "last_error": job.last_error,
        "idempotency_key": job.idempotency_key,
        "created_at": job.created_at,
        "results": [
            {"platform": r.platform, "state": r.state, "external_id": r.external_id,
             "detail": r.detail, "updated_at": r.updated_at}
            for r in results
        ],
    }


@router.get("/projects/{project_id}/publish-jobs")
def list_publish_jobs(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    rows = db.scalars(
        select(PublishJob).where(PublishJob.project_id == project.id).order_by(PublishJob.created_at.desc())
    ).all()
    return {"publish_jobs": [_publish_out(db, j) for j in rows]}


@router.post("/publish-jobs/{job_id}/retry", status_code=202)
def retry_publish(job_id: str, db: Session = Depends(get_db)):
    job = db.get(PublishJob, job_id)
    if job is None:
        raise error(404, "not_found", f"publish job {job_id} not found")
    if job.status != "failed":
        raise error(409, "not_retryable", f"publish job status is '{job.status}'")
    if job.attempts >= MAX_ATTEMPTS:
        raise error(409, "max_attempts", f"already attempted {job.attempts} times; investigate before retrying")
    _require_webhook()
    job = _submit_publish_job(db, job)
    return _publish_out(db, job)


@router.post("/publish-jobs/{job_id}/cancel")
def cancel_publish(job_id: str, db: Session = Depends(get_db)):
    job = db.get(PublishJob, job_id)
    if job is None:
        raise error(404, "not_found", f"publish job {job_id} not found")
    if job.status != "scheduled":
        raise error(409, "not_cancellable", f"publish job status is '{job.status}'")
    job.status = "cancelled"
    for res in db.scalars(select(PublishResult).where(PublishResult.publish_job_id == job.id)):
        if res.state in ("pending", "scheduled", "submitted"):
            res.state = "cancelled"
            res.updated_at = utcnow_iso()
    db.commit()
    return _publish_out(db, job)


@router.post("/publish/callback")
def publish_callback(
    body: PublishCallback,
    x_studio_secret: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    if settings.n8n_webhook_secret and x_studio_secret != settings.n8n_webhook_secret:
        raise error(401, "bad_secret", "callback secret missing or wrong")
    job = db.scalars(
        select(PublishJob).where(PublishJob.idempotency_key == body.idempotency_key).limit(1)
    ).first()
    if job is None:
        raise error(404, "unknown_key", "no publish job with that idempotency key")
    if body.platform not in json.loads(job.platforms_json):
        raise error(422, "unknown_platform", f"platform {body.platform} is not part of this publish job")
    if body.state not in {"published", "failed"}:
        raise error(422, "bad_state", "state must be 'published' or 'failed'")
    result = db.scalars(
        select(PublishResult).where(
            PublishResult.publish_job_id == job.id, PublishResult.platform == body.platform
        ).limit(1)
    ).first()
    if result is None:
        raise error(404, "no_result", "publish result row missing")
    previous = (result.state or "").lower()
    incoming = body.state.lower()
    ignored = False
    # A terminal successful platform state is never downgraded by a duplicate
    # or out-of-order failed callback. Duplicate callbacks are idempotent.
    if previous == "published" and incoming == "failed":
        ignored = True
        if body.detail and not result.detail:
            result.detail = body.detail[:2000]
    elif previous == "published" and incoming == "published":
        if body.external_id and not result.external_id:
            result.external_id = body.external_id
        if body.detail:
            result.detail = body.detail[:2000]
        result.updated_at = utcnow_iso()
    elif previous == "failed" and incoming == "published":
        result.state = "published"
        result.external_id = body.external_id or result.external_id
        result.detail = body.detail
        result.updated_at = utcnow_iso()
    elif previous == incoming:
        if body.external_id:
            result.external_id = body.external_id
        if body.detail is not None:
            result.detail = body.detail
        result.updated_at = utcnow_iso()
    else:
        result.state = incoming
        result.external_id = body.external_id
        result.detail = body.detail
        result.updated_at = utcnow_iso()
    overall = _recompute_publish_status(db, job)
    db.commit()
    return {
        "publish_job_id": job.id, "platform": body.platform, "state": result.state,
        "status": overall, "ignored": ignored,
    }
