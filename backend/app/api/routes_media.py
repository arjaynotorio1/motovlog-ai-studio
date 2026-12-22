import json
import re
import shutil
from pathlib import Path

from fastapi import APIRouter, Depends, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..adapters import suite_tools
from ..config import AUDIO_EXTS, VIDEO_EXTS, settings
from ..db import get_db
from ..models import Job, MediaAsset, Project, new_id, utcnow_iso
from ..schemas import MediaAssetOut
from .helpers import error, is_inside
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api/projects/{project_id}/media", tags=["media"])

MAX_MUSIC_BYTES = 200 * 1024 * 1024


def _probe_entry_for(project_root: Path, filename: str) -> tuple[dict | None, list[str]]:
    analysis = project_root / "ANALYSIS" / "video-analysis.json"
    try:
        data = json.loads(analysis.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None, []
    entry = next((f for f in data.get("files") or [] if f.get("file") == filename or f.get("name") == filename), None)
    return entry, list(data.get("warnings") or [])


def _dedupe(directory: Path, stem: str, suffix: str) -> Path:
    dest = directory / f"{stem}{suffix}"
    n = 1
    while dest.exists():
        dest = directory / f"{stem}-{n}{suffix}"
        n += 1
    return dest


def _finalize_import(db: Session, project: Project, dest: Path, original_path: str | None) -> MediaAssetOut:
    rescan = suite_tools.project_state(project.root_path, "rescan")
    if not rescan.ok:
        raise error(500, "rescan_failed", f"project_state rescan exited {rescan.returncode}\n{rescan.output[-1500:]}")
    probe = suite_tools.probe_media(project.root_path)
    if not probe.ok:
        raise error(500, "probe_failed", f"probe_media exited {probe.returncode}\n{probe.output[-1500:]}")

    entry, warnings = _probe_entry_for(Path(project.root_path), dest.name)
    asset = MediaAsset(
        id=new_id(),
        project_id=project.id,
        original_path=original_path,
        managed_path=str(dest),
        kind="footage",
        size_bytes=dest.stat().st_size,
        probe_json=json.dumps(entry) if entry else None,
        has_audio=int(entry["has_audio"]) if entry and entry.get("has_audio") is not None else None,
    )
    db.add(asset)
    db.commit()
    db.refresh(asset)
    return _asset_out(asset, warnings)


def _ingest(db: Session, project: Project, src: Path, original_path: str | None) -> MediaAssetOut:
    if not src.is_file():
        raise error(400, "source_missing", f"file not found: {src}")
    if src.suffix.lower() == ".insv":
        raise error(415, "raw_insv", ".insv must be reframed to flat MP4 in Insta360 Studio first")
    if src.suffix.lower() not in VIDEO_EXTS:
        raise error(415, "unsupported_type", f"unsupported media type: {src.suffix}")

    input_dir = Path(project.root_path) / "INPUT"
    input_dir.mkdir(parents=True, exist_ok=True)
    dest = _dedupe(input_dir, src.stem, src.suffix.lower())
    shutil.copy2(src, dest)
    return _finalize_import(db, project, dest, original_path)


def _asset_out(asset: MediaAsset, warnings: list[str] | None = None) -> MediaAssetOut:
    entry = json.loads(asset.probe_json) if asset.probe_json else None
    return MediaAssetOut(
        id=asset.id,
        filename=Path(asset.managed_path).name,
        managed_path=asset.managed_path,
        kind=asset.kind,
        size_bytes=asset.size_bytes,
        probe=entry,
        has_audio=bool(asset.has_audio) if asset.has_audio is not None else None,
        warnings=warnings or [],
        created_at=asset.created_at,
    )


@router.post("", status_code=201)
def import_media(project_id: str, body: dict, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    source_path = (body or {}).get("source_path")
    if not source_path:
        raise error(400, "missing_source_path", "body must include source_path, or use the /media/upload endpoint with a file")
    src = Path(source_path)
    return _ingest(db, project, src, str(src)).model_dump()


@router.post("/upload", status_code=201)
def upload_footage(project_id: str, file: UploadFile, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    original_name = Path(file.filename or "clip").name
    suffix = Path(original_name).suffix.lower()
    if suffix == ".insv":
        raise error(415, "raw_insv", ".insv must be reframed to flat MP4 in Insta360 Studio first")
    if suffix not in VIDEO_EXTS:
        raise error(415, "unsupported_type", f"unsupported media type: {suffix or '(none)'}; allowed: {sorted(VIDEO_EXTS)}")

    input_dir = Path(project.root_path) / "INPUT"
    input_dir.mkdir(parents=True, exist_ok=True)
    safe_stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", Path(original_name).stem).strip("._") or "clip"
    dest = _dedupe(input_dir, safe_stem, suffix)
    try:
        with dest.open("wb") as out:
            shutil.copyfileobj(file.file, out, length=1024 * 1024)
    finally:
        file.close()
    if dest.stat().st_size == 0:
        dest.unlink()
        raise error(400, "empty_file", "uploaded file is empty")
    return _finalize_import(db, project, dest, None).model_dump()


@router.get("")
def list_media(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    rows = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)
    ).all()
    return {"assets": [_asset_out(a).model_dump() for a in rows]}


@router.post("/music", status_code=201)
async def upload_music(project_id: str, file: UploadFile, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    original_name = Path(file.filename or "track").name
    suffix = Path(original_name).suffix.lower()
    if suffix not in AUDIO_EXTS:
        raise error(415, "unsupported_type", f"unsupported audio type: {suffix or '(none)'}; allowed: {sorted(AUDIO_EXTS)}")
    data = await file.read()
    if len(data) == 0:
        raise error(400, "empty_file", "uploaded file is empty")
    if len(data) > MAX_MUSIC_BYTES:
        raise error(413, "too_large", f"music file exceeds {MAX_MUSIC_BYTES // (1024 * 1024)} MB limit")
    await file.close()

    safe_stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", Path(original_name).stem).strip("._") or "track"
    music_dir = Path(project.root_path) / "AUDIO" / "music"
    music_dir.mkdir(parents=True, exist_ok=True)
    dest = _dedupe(music_dir, safe_stem, suffix)
    dest.write_bytes(data)

    rescan = suite_tools.project_state(project.root_path, "rescan")
    if not rescan.ok:
        raise error(500, "rescan_failed", f"project_state rescan exited {rescan.returncode}\n{rescan.output[-1500:]}")

    return {
        "filename": dest.name,
        "managed_path": str(dest),
        "size_bytes": len(data),
        "original_name": original_name,
    }


@router.delete("/{asset_id}")
def delete_media(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    asset = db.get(MediaAsset, asset_id)
    if asset is None or asset.project_id != project.id:
        raise error(404, "not_found", f"media asset {asset_id} not found in this project")

    active = db.scalars(
        select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
    ).first()
    if active:
        raise error(
            409, "job_active",
            f"project has an active job ({active.id}, {active.status}); cancel it before removing media",
        )

    filename = Path(asset.managed_path).name
    path = Path(asset.managed_path).resolve()
    input_dir = (Path(project.root_path) / "INPUT").resolve()
    if is_inside(path, input_dir) and path.is_file():
        try:
            path.unlink()
        except OSError as exc:
            raise error(409, "file_locked", f"could not remove the clip file (it is in use): {exc}")

    db.delete(asset)
    db.commit()

    rescan = suite_tools.project_state(project.root_path, "rescan")
    if not rescan.ok:
        raise error(500, "rescan_failed", f"project_state rescan exited {rescan.returncode}\n{rescan.output[-1500:]}")
    return {"deleted_id": asset_id, "filename": filename}
