import os
from pathlib import Path

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Artifact, Approval, Project, new_id, utcnow_iso
from ..schemas import ApprovalCreate, ApprovalOut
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

PREVIEWABLE = {"final_video", "preview", "fast_run_report", "master_mix", "qc_report"}
APPROVABLE = {"final_video", "master_mix", "preview"}


def _open_shared(path: Path):
    """Open a file for reading with delete-sharing on Windows.

    The pipeline replaces FINAL/<platform>/mixed.mp4 on every render. A plain
    Python open() on Windows does not pass FILE_SHARE_DELETE, so an in-flight
    preview stream (editor <video>, review page, canvas thumb) would make the
    suite's unlink() fail with WinError 32. Sharing delete keeps previews
    playable and lets the render replace the output file.
    """
    if os.name != "nt":
        return path.open("rb")
    import ctypes
    import msvcrt
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    create_file = kernel32.CreateFileW
    create_file.restype = wintypes.HANDLE
    create_file.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    GENERIC_READ = 0x80000000
    FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_SHARE_DELETE = 1, 2, 4
    OPEN_EXISTING = 3
    FILE_ATTRIBUTE_NORMAL = 0x80
    invalid = ctypes.c_void_p(-1).value
    handle = create_file(
        str(path), GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None,
    )
    if handle == invalid or handle is None:
        raise OSError(ctypes.get_last_error(), f"cannot open {path}")
    fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | getattr(os, "O_BINARY", 0))
    return os.fdopen(fd, "rb", buffering=0)


def _approval_out(a: Approval) -> dict:
    current = Path(a.artifact_path).stat().st_size if Path(a.artifact_path).is_file() else None
    if current is None:
        file_status = "missing"
    elif a.artifact_size is None:
        file_status = "unknown"
    elif current == a.artifact_size:
        file_status = "intact"
    else:
        file_status = "changed"
    return ApprovalOut(
        id=a.id, project_id=a.project_id, artifact_id=a.artifact_id, decision=a.decision,
        notes=a.notes, artifact_path=a.artifact_path, artifact_size=a.artifact_size,
        current_size=current, file_status=file_status,
        revision_id=a.revision_id, actor=a.actor, created_at=a.created_at,
    ).model_dump()


@router.post("/projects/{project_id}/artifacts/{artifact_id}/approve", status_code=201)
def approve_artifact(project_id: str, artifact_id: str, body: ApprovalCreate, db: Session = Depends(get_db)):
    project = db.get(Project, project_id)
    if project is None:
        raise error(404, "not_found", f"project {project_id} not found")
    artifact = db.get(Artifact, artifact_id)
    if artifact is None or artifact.project_id != project.id:
        raise error(404, "not_found", f"artifact {artifact_id} not found in this project")
    if artifact.type not in APPROVABLE:
        raise error(422, "not_approvable", f"artifact type '{artifact.type}' cannot be approved")
    path = Path(artifact.path)
    if not path.is_file():
        raise error(409, "file_missing", "artifact file is missing on disk; cannot approve it")
    approval = Approval(
        id=new_id(),
        project_id=project.id,
        artifact_id=artifact.id,
        decision=body.decision,
        notes=body.notes,
        artifact_path=artifact.path,
        artifact_size=path.stat().st_size,
        revision_id=body.revision_id if body.revision_id is not None else artifact.revision_id,
        actor=body.actor or "user",
    )
    db.add(approval)
    db.commit()
    db.refresh(approval)
    return _approval_out(approval)


@router.get("/projects/{project_id}/approvals")
def list_approvals(project_id: str, db: Session = Depends(get_db)):
    project = db.get(Project, project_id)
    if project is None:
        raise error(404, "not_found", f"project {project_id} not found")
    rows = db.scalars(
        select(Approval).where(Approval.project_id == project.id).order_by(Approval.created_at.desc())
    ).all()
    return {"approvals": [_approval_out(a) for a in rows]}


@router.get("/projects/{project_id}/artifacts")
def list_artifacts(project_id: str, db: Session = Depends(get_db)):
    rows = db.scalars(
        select(Artifact).where(Artifact.project_id == project_id).order_by(Artifact.created_at.desc())
    ).all()
    out = []
    for a in rows:
        try:
            size = a.path and Path(a.path).stat().st_size or None
        except OSError:
            size = None
        out.append(
            {
                "id": a.id, "project_id": a.project_id, "job_id": a.job_id,
                "type": a.type, "path": a.path, "validation": a.validation,
                "revision_id": a.revision_id,
                "source_artifact_id": a.source_artifact_id,
                "size_bytes": size, "created_at": a.created_at,
            }
        )
    return {"artifacts": out}



@router.post("/projects/{project_id}/artifacts/{artifact_id}/export", status_code=201)
def export_artifact(project_id: str, artifact_id: str, body: dict, db: Session = Depends(get_db)):
    """Copy an approved final render to a user-selected folder (explicit export action)."""
    import shutil
    from pathlib import Path as _P
    project = db.get(Project, project_id)
    if project is None:
        raise error(404, "not_found", f"project {project_id} not found")
    artifact = db.get(Artifact, artifact_id)
    if artifact is None or artifact.project_id != project.id:
        raise error(404, "not_found", f"artifact {artifact_id} not found in this project")
    if artifact.type not in ("final_video", "master_mix"):
        raise error(422, "not_exportable", f"artifact type '{artifact.type}' cannot be exported")
    src = _P(artifact.path)
    if not src.is_file():
        raise error(409, "file_missing", "artifact file is missing on disk; cannot export it")
    approval = db.scalars(
        select(Approval).where(Approval.artifact_id == artifact.id, Approval.decision == "approved")
        .order_by(Approval.created_at.desc()).limit(1)
    ).first()
    if approval is None:
        raise error(403, "not_approved", "approve the render before exporting it")
    if approval.artifact_size is not None and src.stat().st_size != approval.artifact_size:
        raise error(409, "artifact_changed", "approved render changed on disk; re-approve before exporting")
    raw_dest = str((body or {}).get("destination_dir") or "").strip()
    if not raw_dest:
        raise error(400, "missing_destination", "destination_dir is required")
    dest_dir = _P(raw_dest).expanduser()
    if not dest_dir.is_absolute():
        raise error(400, "bad_destination", "destination_dir must be an absolute folder path")
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        target = dest_dir / src.name
        shutil.copy2(src, target)
    except OSError as exc:
        raise error(400, "export_failed", f"could not write export: {exc}")
    art = Artifact(
        id=new_id(), project_id=project.id, job_id=artifact.job_id,
        type="exported_video", path=str(target), validation="passed",
        revision_id=artifact.revision_id, source_artifact_id=artifact.id,
    )
    db.add(art)
    db.commit()
    db.refresh(art)
    return {
        "artifact_id": art.id, "source_artifact_id": artifact.id,
        "destination_path": str(target), "size_bytes": target.stat().st_size,
        "created_at": art.created_at,
    }


@router.get("/artifacts/{artifact_id}/preview")
def preview_artifact(artifact_id: str, request: Request, db: Session = Depends(get_db)):
    artifact = db.get(Artifact, artifact_id)
    if artifact is None:
        raise error(404, "not_found", f"artifact {artifact_id} not found")
    if artifact.type not in PREVIEWABLE:
        raise error(415, "not_previewable", f"artifact type {artifact.type} has no preview")
    path = Path(artifact.path)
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
        with _open_shared(path) as fh:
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
