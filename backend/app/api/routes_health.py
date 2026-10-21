from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health")
def health(db: Session = Depends(get_db)):
    checks = settings.check()
    db_ok = True
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        db_ok = False
    body = {
        "status": "ok" if (db_ok and checks["suite_tools_found"] and checks["ffmpeg_found"]) else "degraded",
        "version": "0.1.0",
        "suite_tools_path": str(settings.tools_dir),
        "projects_root": str(settings.projects_root),
        "db_ok": db_ok,
        **checks,
    }
    return body
