from fastapi import APIRouter, Depends
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..jobs import scheduler
from ..models import Job

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health")
def health(db: Session = Depends(get_db)):
    checks = settings.check()
    db_ok = True
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        db_ok = False
    try:
        publish = scheduler.pending_counts(db)
    except Exception:
        publish = {"publish_scheduled": 0, "publish_failed": 0, "publish_overdue": 0}
    try:
        active_jobs = int(db.scalar(
            select(func.count()).select_from(Job).where(Job.status.in_(["queued", "running"]))
        ) or 0)
    except Exception:
        active_jobs = 0
    body = {
        "status": "ok" if (db_ok and checks["suite_tools_found"] and checks["ffmpeg_found"]) else "degraded",
        "version": "0.1.0",
        "suite_tools_path": str(settings.tools_dir),
        "projects_root": str(settings.projects_root),
        "db_ok": db_ok,
        "n8n_webhook_configured": bool(settings.n8n_webhook_url),
        "timezone": settings.timezone_name,
        "active_jobs": active_jobs,
        **checks,
        **publish,
    }
    return body
