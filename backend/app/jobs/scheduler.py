import threading
import time
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import select

from ..db import SessionLocal
from ..models import PublishJob, utcnow_iso

_interval = 15.0
_thread: threading.Thread | None = None
_shutdown = threading.Event()


def submit_due() -> dict:
    submitted, failed = [], []
    now = datetime.now(timezone.utc).isoformat()
    with SessionLocal() as db:
        rows = db.scalars(
            select(PublishJob).where(
                PublishJob.status == "scheduled",
                PublishJob.scheduled_at.is_not(None),
                PublishJob.scheduled_at <= now,
            )
        ).all()
        for job in rows:
            from ..api.routes_publish import _submit_publish_job
            try:
                _submit_publish_job(db, job)
            except HTTPException as exc:
                job.status = "failed"
                detail = exc.detail
                job.last_error = detail.get("message") if isinstance(detail, dict) else str(detail)
                db.commit()
            except Exception as exc:
                job.status = "failed"
                job.last_error = f"{type(exc).__name__}: {exc}"
                db.commit()
            if job.status == "submitted":
                submitted.append(job.id)
            elif job.status == "failed":
                failed.append(job.id)
    return {"submitted": submitted, "failed": failed}


def recover_on_startup() -> dict:
    recovered = []
    with SessionLocal() as db:
        rows = db.scalars(select(PublishJob).where(PublishJob.status == "submitting")).all()
        for job in rows:
            job.status = "failed"
            job.last_error = "submission interrupted by application restart"
            db.commit()
            recovered.append(job.id)
    return {"interrupted": recovered}


def pending_counts(db=None) -> dict:
    own = db is None
    if own:
        db = SessionLocal()
    try:
        scheduled = db.scalars(
            select(PublishJob).where(PublishJob.status == "scheduled")
        ).all()
        failed = db.scalars(
            select(PublishJob).where(PublishJob.status == "failed")
        ).all()
        now = datetime.now(timezone.utc)
        overdue = [
            j.id for j in scheduled
            if j.scheduled_at and _parse(j.scheduled_at) <= now
        ]
        return {
            "publish_scheduled": len(scheduled),
            "publish_failed": len(failed),
            "publish_overdue": len(overdue),
        }
    finally:
        if own:
            db.close()


def _parse(ts: str) -> datetime:
    try:
        return datetime.fromisoformat(ts)
    except ValueError:
        return datetime.max.replace(tzinfo=timezone.utc)


def _loop() -> None:
    while not _shutdown.is_set():
        if _shutdown.wait(_interval):
            return
        try:
            submit_due()
        except Exception:
            pass


def start_scheduler() -> None:
    global _thread
    _shutdown.clear()
    _thread = threading.Thread(target=_loop, name="publish-scheduler", daemon=True)
    _thread.start()


def stop_scheduler() -> None:
    _shutdown.set()


def timestamp() -> str:
    return utcnow_iso()
