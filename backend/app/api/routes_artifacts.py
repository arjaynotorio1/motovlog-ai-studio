import os
from pathlib import Path

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Artifact
from .helpers import error, is_inside

router = APIRouter(prefix="/api", tags=["artifacts"])

CONTENT_TYPES = {
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".json": "application/json",
    ".cube": "text/plain",
}

PREVIEWABLE = {"final_video", "preview", "fast_run_report"}


@router.get("/projects/{project_id}/artifacts")
def list_artifacts(project_id: str, db: Session = Depends(get_db)):
    rows = db.scalars(
        select(Artifact).where(Artifact.project_id == project_id).order_by(Artifact.created_at.desc())
    ).all()
    return {
        "artifacts": [
            {
                "id": a.id, "project_id": a.project_id, "job_id": a.job_id,
                "type": a.type, "path": a.path, "validation": a.validation,
                "created_at": a.created_at,
            }
            for a in rows
        ]
    }


@router.get("/artifacts/{artifact_id}/preview")
def preview_artifact(artifact_id: str, request: Request, db: Session = Depends(get_db)):
    artifact = db.get(Artifact, artifact_id)
    if artifact is None:
        raise error(404, "not_found", f"artifact {artifact_id} not found")
    if artifact.type not in PREVIEWABLE:
        raise error(415, "not_previewable", f"artifact type {artifact.type} has no preview")
    path = Path(artifact.path)
    project_root = Path(artifact.path).anchor
    from ..models import Project
    project = db.get(Project, artifact.project_id)
    if project is not None and not is_inside(path, Path(project.root_path)):
        raise error(403, "outside_project", "artifact path escaped its project directory")
    if not path.is_file():
        raise error(404, "file_missing", f"artifact file missing on disk: {path}")

    content_type = CONTENT_TYPES.get(path.suffix.lower(), "application/octet-stream")
    size = path.stat().st_size
    range_header = request.headers.get("range")
    start, end = 0, size - 1
    status_code = 200
    if range_header:
        try:
            unit, rng = range_header.split("=", 1)
            if unit.strip() == "bytes":
                first, last = rng.split("-", 1)
                if first:
                    start = int(first)
                    end = int(last) if last else size - 1
                elif last:
                    start = max(0, size - int(last))
                end = min(end, size - 1)
                if start > end or start >= size:
                    raise ValueError
                status_code = 206
        except ValueError:
            raise error(416, "bad_range", "unsatisfiable range header")

    def iter_file():
        with path.open("rb") as fh:
            fh.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = fh.read(min(1024 * 512, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(end - start + 1),
        "Content-Type": content_type,
    }
    if status_code == 206:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return StreamingResponse(iter_file(), status_code=status_code, headers=headers)
