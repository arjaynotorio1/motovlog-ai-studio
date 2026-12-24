import json
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import AUDIO_EXTS
from ..db import get_db
from ..editor import media_cache
from ..models import Job, MediaAsset, MusicAsset, utcnow_iso
from .helpers import error, is_inside
from .routes_artifacts import _open_shared
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api/projects/{project_id}", tags=["media-cache"])

CONTENT_TYPES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
    ".mkv": "video/x-matroska", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac",
    ".flac": "audio/flac", ".ogg": "audio/ogg",
}


def _asset_or_404(db: Session, project, asset_id: str) -> tuple[MediaAsset, Path]:
    """Resolve a media asset to its registered original path.

    Linked originals may live anywhere the user keeps them (other drives,
    external disks, SD cards); the path comes only from the DB, never from a
    request parameter or the AI Director.
    """
    asset = db.get(MediaAsset, asset_id)
    if asset is None or asset.project_id != project.id:
        raise error(404, "not_found", f"media asset {asset_id} not found in this project")
    try:
        path = Path(asset.managed_path).resolve()
    except OSError:
        path = Path(asset.managed_path)
    if not path.is_file():
        if not asset.missing_since:
            asset.missing_since = utcnow_iso()
            db.commit()
        raise error(404, "file_missing", f"original media file is missing: {asset.managed_path}")
    return asset, path


def _resolve_music(project, filename: str, db: Session | None = None) -> Path:
    name = (filename or "").strip()
    if not name or Path(name).name != name or name.startswith(".") or "/" in name or "\\" in name:
        raise error(400, "bad_filename", "invalid music filename")
    if Path(name).suffix.lower() not in AUDIO_EXTS:
        raise error(415, "unsupported_type", "not an audio file")
    music_dir = (Path(project.root_path) / "AUDIO" / "music").resolve()
    path = (music_dir / name).resolve()
    if is_inside(path, music_dir) and path.is_file():
        return path
    if db is None:
        from ..db import SessionLocal
        with SessionLocal() as s:
            row = s.scalars(select(MusicAsset).where(MusicAsset.project_id == project.id, MusicAsset.name == name).limit(1)).first()
    else:
        row = db.scalars(select(MusicAsset).where(MusicAsset.project_id == project.id, MusicAsset.name == name).limit(1)).first()
    if row is None:
        raise error(404, "not_found", f"music file not found: {name}")
    linked = Path(row.source_path)
    if not linked.is_file():
        raise error(404, "file_missing", f"linked music file is missing: {row.source_path}")
    return linked


def _stream(path: Path, request: Request) -> StreamingResponse:
    size = path.stat().st_size
    content_type = CONTENT_TYPES.get(path.suffix.lower(), "application/octet-stream")
    start, end, status = 0, size - 1, 200
    range_header = request.headers.get("range")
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
                status = 206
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
    if status == 206:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return StreamingResponse(iter_file(), status_code=status, headers=headers)


@router.get("/media/{asset_id}/thumb")
def media_thumb(project_id: str, asset_id: str, t: float = Query(default=0.5, ge=0), db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    _, path = _asset_or_404(db, project, asset_id)
    try:
        thumb = media_cache.ensure_thumb(asset_id, path, t)
    except Exception as exc:  # noqa: BLE001
        raise error(500, "thumb_failed", str(exc))
    return FileResponse(thumb, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=3600"})


@router.get("/media/{asset_id}/waveform")
def media_waveform(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    _, path = _asset_or_404(db, project, asset_id)
    try:
        return media_cache.ensure_waveform(asset_id, path)
    except Exception as exc:  # noqa: BLE001
        raise error(500, "waveform_failed", str(exc))


@router.get("/media/{asset_id}/stream")
def media_stream(project_id: str, asset_id: str, request: Request, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    _, path = _asset_or_404(db, project, asset_id)
    return _stream(path, request)


@router.get("/media/{asset_id}/proxy/status")
def media_proxy_status(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    asset, path = _asset_or_404(db, project, asset_id)
    entry = json.loads(asset.probe_json) if asset.probe_json else None
    needed = media_cache.needs_browser_proxy(entry)
    if not needed:
        return {"needs_proxy": False, "state": "not_needed", "progress": 100, "error": None}
    st = media_cache.proxy_status(asset_id, path)
    if st.get("state") == "missing":
        media_cache.start_proxy_async(asset_id, path)
        st = media_cache.proxy_status(asset_id, path)
    return {"needs_proxy": True, **st}


@router.post("/media/{asset_id}/proxy/cancel")
def media_proxy_cancel(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    _, path = _asset_or_404(db, project, asset_id)
    cancelled = media_cache.cancel_proxy(asset_id, path)
    return {"cancelled": bool(cancelled), "status": media_cache.proxy_status(asset_id, path)}


@router.post("/media/{asset_id}/proxy/retry")
def media_proxy_retry(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    _, path = _asset_or_404(db, project, asset_id)
    return media_cache.retry_proxy(asset_id, path)


@router.get("/media/{asset_id}/proxy")
def media_proxy(project_id: str, asset_id: str, request: Request, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    _, path = _asset_or_404(db, project, asset_id)
    try:
        proxy = media_cache.ensure_proxy(asset_id, path)
    except Exception as exc:  # noqa: BLE001
        raise error(500, "proxy_failed", str(exc))
    return _stream(proxy, request)


@router.get("/music")
def list_music(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    music_dir = Path(project.root_path) / "AUDIO" / "music"
    files = []
    if music_dir.is_dir():
        for p in sorted(music_dir.iterdir()):
            if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
                files.append({"file": p.name, "size_bytes": p.stat().st_size, "linked": False})
    for row in db.scalars(select(MusicAsset).where(MusicAsset.project_id == project.id).order_by(MusicAsset.name)).all():
        files.append({"file": row.name, "size_bytes": row.size_bytes, "linked": True,
                      "duration_s": row.duration_s, "source_path": row.source_path,
                      "missing": not Path(row.source_path).is_file()})
    return {"files": files}


@router.get("/music/{filename}/stream")
def music_stream(project_id: str, filename: str, request: Request, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    return _stream(_resolve_music(project, filename, db), request)


@router.get("/music/{filename}/waveform")
def music_waveform(project_id: str, filename: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    path = _resolve_music(project, filename, db)
    try:
        return media_cache.ensure_waveform(f"music-{filename}", path)
    except Exception as exc:  # noqa: BLE001
        raise error(500, "waveform_failed", str(exc))


def _analysis_pending(project_id: str, asset, job: Job | None, message: str | None = None) -> dict:
    status = job.status if job is not None else "pending"
    return {
        "asset_id": asset.id,
        "filename": Path(asset.managed_path).name,
        "status": status,
        "analysis_pending": True,
        "job_id": job.id if job is not None else None,
        "reason": message or f"analysis job {status}",
        "keyframes": [],
        "has_contact_sheet": False,
        "scenes": [],
        "vision": {"used": False, "reason": message or f"analysis {status}"},
        "generated_at": None,
    }


def _queue_or_active_analysis(db: Session, project, asset, force: bool) -> tuple[Job | None, str | None]:
    from .routes_jobs import queue_analysis_job
    active = db.scalars(
        select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"]))
        .order_by(Job.created_at.desc()).limit(1)
    ).first()
    if active is not None:
        if active.job_type == "analysis":
            try:
                opts = json.loads(active.options_json or "{}")
            except json.JSONDecodeError:
                opts = {}
            if opts.get("asset_id") in (None, asset.id):
                return active, None
        return None, f"analysis waiting: project has an active {active.job_type} job ({active.id[:8]}, {active.status})"
    try:
        return queue_analysis_job(db, project.id, asset.id, force=force), None
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {"message": str(exc.detail)}
        return None, detail.get("message") or "analysis could not be queued"


@router.get("/media/{asset_id}/analysis")
def media_analysis(project_id: str, asset_id: str, force: bool = Query(default=False), db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    asset, _ = _asset_or_404(db, project, asset_id)
    from ..editor import footage
    cached = footage.cached_analysis(project, asset) if not force else None
    if cached is not None:
        data = footage.analysis_with_urls(project_id, asset_id, cached)
        data["status"] = "ready"
        data["analysis_pending"] = False
        data["job_id"] = None
        return data
    job, waiting = _queue_or_active_analysis(db, project, asset, force=False)
    return _analysis_pending(project_id, asset, job, waiting)


@router.post("/media/{asset_id}/analysis")
def media_analysis_refresh(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    asset, _ = _asset_or_404(db, project, asset_id)
    job, waiting = _queue_or_active_analysis(db, project, asset, force=True)
    return _analysis_pending(project_id, asset, job, waiting)


@router.get("/media/{asset_id}/contact")
def media_contact(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    asset, _ = _asset_or_404(db, project, asset_id)
    from ..editor import footage
    p = footage.contact_file(project_id, asset_id)
    if not p.is_file():
        raise error(404, "not_found", "no contact sheet generated yet")
    return FileResponse(p, media_type="image/jpeg")
