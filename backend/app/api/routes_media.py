import json
import re
import shutil
import sys
from pathlib import Path

from fastapi import APIRouter, Depends, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..adapters import suite_tools
from ..config import AUDIO_EXTS, VIDEO_EXTS, settings
from ..db import get_db
from ..editor import media_cache
from ..media_probe import probe_video_file
from ..models import Job, MediaAsset, MusicAsset, Project, new_id, utcnow_iso
from ..schemas import MediaAssetOut, MediaLinkRequest, MediaRelinkRequest, MusicLinkRequest
from .helpers import error, is_inside
from .routes_projects import get_project_or_404


def fingerprint_for(path: Path) -> str:
    st = path.stat()
    return f"{st.st_size}-{int(st.st_mtime)}"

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
        storage_mode="copy",
        kind="footage",
        size_bytes=dest.stat().st_size,
        fingerprint=fingerprint_for(dest),
        probe_json=json.dumps(entry) if entry else None,
        has_audio=int(entry["has_audio"]) if entry and entry.get("has_audio") is not None else None,
        missing_since=None,
    )
    db.add(asset)
    db.commit()
    db.refresh(asset)
    _warm_preview_proxy(asset, entry)
    return _asset_out(asset, warnings)


def _warm_preview_proxy(asset: MediaAsset, entry: dict | None) -> None:
    """Start building the browser preview proxy in the background."""
    try:
        if Path(asset.managed_path).is_file() and media_cache.needs_browser_proxy(entry):
            media_cache.start_proxy_async(asset.id, Path(asset.managed_path))
    except Exception:  # noqa: BLE001 - proxy warming must never break import/list
        pass


def _resolve_link_source(raw: object) -> Path:
    """Validate a user-supplied original path without copying or altering it."""
    text = str(raw or "").strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    if not text:
        raise error(400, "missing_source_path", "body must include source_path, or use /media/upload with a file")
    candidate = Path(text).expanduser()
    if not candidate.is_absolute():
        raise error(400, "source_not_absolute", "provide the absolute path of the original video")
    try:
        resolved = candidate.resolve(strict=True)
    except FileNotFoundError:
        raise error(400, "source_missing", f"file not found: {text}")
    except OSError as exc:
        raise error(400, "source_unreadable", f"could not read {text}: {exc}")
    if not resolved.is_file():
        raise error(400, "source_missing", f"not a file: {text}")
    suffix = resolved.suffix.lower()
    if suffix == ".insv":
        try:
            from ..media_probe import find_insv_pair
            pair = find_insv_pair(resolved)
            names = [resolved.name] + list(pair.get("paired_insv") or [])
            detail = f"paired .insv files detected ({', '.join(names[:4])}); raw .insv must be reframed to a flat MP4 in Insta360 Studio first"
        except Exception:
            detail = ".insv must be reframed to flat MP4 in Insta360 Studio first"
        raise error(415, "raw_insv", detail)
    if suffix not in VIDEO_EXTS:
        raise error(415, "unsupported_type", f"unsupported media type: {suffix}; allowed: {sorted(VIDEO_EXTS)}")
    return resolved


def _probe_linked(path: Path) -> tuple[dict, list[str]]:
    try:
        return probe_video_file(path)
    except ValueError as exc:
        raise error(415, "invalid_media", str(exc))


def _finalize_linked(db: Session, project: Project, src: Path) -> MediaAssetOut:
    entry, warnings = _probe_linked(src)
    asset = MediaAsset(
        id=new_id(),
        project_id=project.id,
        original_path=str(src),
        managed_path=str(src),
        storage_mode="linked",
        kind="footage",
        size_bytes=src.stat().st_size,
        fingerprint=fingerprint_for(src),
        probe_json=json.dumps(entry),
        has_audio=1 if entry.get("has_audio") else 0,
        missing_since=None,
    )
    db.add(asset)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(asset)
    _warm_preview_proxy(asset, entry)
    return _asset_out(asset, warnings)


def _asset_out(asset: MediaAsset, warnings: list[str] | None = None) -> MediaAssetOut:
    entry = json.loads(asset.probe_json) if asset.probe_json else None
    path = Path(asset.managed_path)
    mode = asset.storage_mode or "copy"
    missing = not path.is_file()
    return MediaAssetOut(
        id=asset.id,
        filename=path.name,
        managed_path=asset.managed_path,
        original_path=asset.original_path,
        storage_mode="linked" if mode == "linked" else "copy",
        linked=mode == "linked",
        missing=missing,
        kind=asset.kind,
        size_bytes=asset.size_bytes,
        probe=entry,
        has_audio=bool(asset.has_audio) if asset.has_audio is not None else None,
        warnings=warnings or [],
        fingerprint=asset.fingerprint,
        created_at=asset.created_at,
    )


@router.post("", status_code=201)
def import_media(project_id: str, body: MediaLinkRequest, db: Session = Depends(get_db)):
    """Register an existing original file in place (no copy, no move)."""
    project = get_project_or_404(project_id, db)
    src = _resolve_link_source(body.source_path)
    return _finalize_linked(db, project, src).model_dump()


@router.post("/upload", status_code=201)
def upload_footage(project_id: str, file: UploadFile, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    original_name = Path(file.filename or "clip").name
    suffix = Path(original_name).suffix.lower()
    if suffix == ".insv":
        try:
            from ..media_probe import find_insv_pair
            pair = find_insv_pair(resolved)
            names = [resolved.name] + list(pair.get("paired_insv") or [])
            detail = f"paired .insv files detected ({', '.join(names[:4])}); raw .insv must be reframed to a flat MP4 in Insta360 Studio first"
        except Exception:
            detail = ".insv must be reframed to flat MP4 in Insta360 Studio first"
        raise error(415, "raw_insv", detail)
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
        try:
            file.file.close()
        except Exception:  # noqa: BLE001
            pass
    if dest.stat().st_size == 0:
        dest.unlink()
        raise error(400, "empty_file", "uploaded file is empty")
    return _finalize_import(db, project, dest, None).model_dump()


@router.get("")
def list_media(
    project_id: str,
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    project = get_project_or_404(project_id, db)
    rows = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == project.id).order_by(MediaAsset.created_at)
    ).all()
    out = []
    dirty = False
    for a in rows:
        exists = Path(a.managed_path).is_file()
        if exists and a.missing_since:
            a.missing_since = None
            dirty = True
        elif not exists and not a.missing_since:
            a.missing_since = utcnow_iso()
            dirty = True
        if exists and not a.fingerprint:
            a.fingerprint = fingerprint_for(Path(a.managed_path))
            dirty = True
        entry = json.loads(a.probe_json) if a.probe_json else None
        if exists:
            _warm_preview_proxy(a, entry)
        out.append(_asset_out(a).model_dump())
    if dirty:
        db.commit()
    total = len(out)
    if limit is not None:
        out = out[offset:offset + limit]
    elif offset:
        out = out[offset:]
    return {"assets": out, "total": total, "offset": offset, "limit": limit}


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

    return {
        "filename": dest.name,
        "managed_path": str(dest),
        "size_bytes": len(data),
        "original_name": original_name,
    }


def _compare_replacement(asset: MediaAsset, src: Path):
    entry, warnings = _probe_linked(src)
    old: dict = {}
    if asset.probe_json:
        try:
            old = json.loads(asset.probe_json) or {}
        except json.JSONDecodeError:
            old = {}
    mismatches: list[str] = []
    old_dur = float(old.get("duration") or 0.0)
    new_dur = float(entry.get("duration") or 0.0)
    if old_dur > 0 and new_dur > 0 and abs(new_dur - old_dur) > max(0.75, old_dur * 0.02):
        mismatches.append(
            f"duration {new_dur:.2f}s != registered {old_dur:.2f}s"
        )
    old_w, old_h = int(old.get("width") or 0), int(old.get("height") or 0)
    if old_w and old_h and (int(entry.get("width") or 0), int(entry.get("height") or 0)) != (old_w, old_h):
        mismatches.append(
            f"resolution {entry.get('width')}x{entry.get('height')} != registered {old_w}x{old_h}"
        )
    return entry, warnings, old, mismatches


@router.post("/{asset_id}/relink/validate")
def validate_relink(project_id: str, asset_id: str, body: MediaRelinkRequest, db: Session = Depends(get_db)):
    """Dry-run relink validation: probe replacement and report metadata comparison."""
    project = get_project_or_404(project_id, db)
    asset = db.get(MediaAsset, asset_id)
    if asset is None or asset.project_id != project.id:
        raise error(404, "not_found", f"media asset {asset_id} not found in this project")
    src = _resolve_link_source(body.source_path)
    entry, warnings, old, mismatches = _compare_replacement(asset, src)
    return {
        "ok": len(mismatches) == 0,
        "matches": len(mismatches) == 0,
        "mismatches": mismatches,
        "warnings": warnings,
        "registered_path": asset.managed_path,
        "new_path": str(src),
        "old": {"duration": old.get("duration"), "width": old.get("width"),
                "height": old.get("height"), "size_bytes": asset.size_bytes, "vcodec": old.get("vcodec")},
        "new": {"duration": entry.get("duration"), "width": entry.get("width"),
                "height": entry.get("height"), "size_bytes": entry.get("size_bytes"), "vcodec": entry.get("vcodec")},
    }


@router.post("/{asset_id}/reveal")
def reveal_media(project_id: str, asset_id: str, db: Session = Depends(get_db)):
    """Open the OS file manager at the registered original (desktop convenience)."""
    import subprocess
    project = get_project_or_404(project_id, db)
    asset = db.get(MediaAsset, asset_id)
    if asset is None or asset.project_id != project.id:
        raise error(404, "not_found", f"media asset {asset_id} not found in this project")
    path = Path(asset.managed_path)
    if not path.is_file():
        raise error(404, "file_missing", f"original media file is missing: {asset.managed_path}")
    try:
        if sys.platform.startswith("win"):
            subprocess.Popen(["explorer", f"/select,{path}"])
        elif sys.platform == "darwin":
            subprocess.Popen(["open", "-R", str(path)])
        else:
            subprocess.Popen(["xdg-open", str(path.parent)])
    except OSError as exc:
        raise error(500, "reveal_failed", str(exc))
    return {"revealed": True, "path": str(path)}


@router.post("/{asset_id}/relink")
def relink_media(project_id: str, asset_id: str, body: MediaRelinkRequest, db: Session = Depends(get_db)):
    """Point a missing asset at its moved/renamed original (keeps asset id)."""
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
            f"project has an active job ({active.id}, {active.status}); cancel it before relinking media",
        )
    src = _resolve_link_source(body.source_path)
    entry, warnings, old, mismatches = _compare_replacement(asset, src)
    if mismatches:
        raise error(
            409, "relink_mismatch",
            "replacement does not match the registered clip: " + "; ".join(mismatches)
            + " - refusing to substitute another file",
        )

    asset.managed_path = str(src)
    asset.original_path = str(src)
    asset.storage_mode = "linked"
    asset.size_bytes = src.stat().st_size
    asset.fingerprint = fingerprint_for(src)
    asset.probe_json = json.dumps(entry)
    asset.has_audio = 1 if entry.get("has_audio") else 0
    asset.missing_since = None
    db.commit()
    db.refresh(asset)
    _warm_preview_proxy(asset, entry)
    try:
        media_cache.warm_derivatives(asset.id, src, entry)
    except Exception:
        pass
    return _asset_out(asset, warnings).model_dump()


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
    mode = asset.storage_mode or "copy"
    if mode != "linked":
        # Only project-local copies created by browser upload are deletable.
        path = Path(asset.managed_path).resolve()
        input_dir = (Path(project.root_path) / "INPUT").resolve()
        if is_inside(path, input_dir) and path.is_file():
            try:
                path.unlink()
            except OSError as exc:
                raise error(409, "file_locked", f"could not remove the clip file (it is in use): {exc}")

    db.delete(asset)
    db.commit()

    if mode != "linked":
        rescan = suite_tools.project_state(project.root_path, "rescan")
        if not rescan.ok:
            raise error(500, "rescan_failed", f"project_state rescan exited {rescan.returncode}\n{rescan.output[-1500:]}")
    return {"deleted_id": asset_id, "filename": filename, "original_kept": mode == "linked"}


@router.post("/music/link", status_code=201)
def link_music(project_id: str, body: MusicLinkRequest, db: Session = Depends(get_db)):
    """Direct-reference an existing local audio file as project music (no copy)."""
    project = get_project_or_404(project_id, db)
    raw = str(body.source_path or "").strip()
    if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "\"'":
        raw = raw[1:-1].strip()
    if not raw:
        raise error(400, "missing_source_path", "source_path is required")
    cand = Path(raw).expanduser()
    if not cand.is_absolute():
        raise error(400, "source_not_absolute", "provide the absolute path of the original audio file")
    try:
        src = cand.resolve(strict=True)
    except FileNotFoundError:
        raise error(400, "source_missing", f"file not found: {raw}")
    except OSError as exc:
        raise error(400, "source_unreadable", f"could not read {raw}: {exc}")
    if not src.is_file():
        raise error(400, "source_missing", f"not a file: {raw}")
    suffix = src.suffix.lower()
    if suffix not in AUDIO_EXTS:
        raise error(415, "unsupported_type", f"unsupported audio type: {suffix}; allowed: {sorted(AUDIO_EXTS)}")
    duration = media_cache.probe_duration(src)
    if duration <= 0.01:
        raise error(415, "invalid_media", "could not read an audio stream from this file")
    # Unique display filename across local AUDIO/music files and linked music rows
    music_dir = Path(project.root_path) / "AUDIO" / "music"
    taken = set()
    if music_dir.is_dir():
        taken.update(p.name for p in music_dir.iterdir() if p.is_file())
    taken.update(db.scalars(select(MusicAsset.name).where(MusicAsset.project_id == project.id)).all())
    base = src.stem
    name = f"{base}{suffix}"
    n = 1
    while name in taken:
        name = f"{base}-{n}{suffix}"
        n += 1
    row = MusicAsset(
        id=new_id(), project_id=project.id, name=name, source_path=str(src),
        fingerprint=fingerprint_for(src), size_bytes=src.stat().st_size,
        duration_s=round(duration, 3),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return {"filename": name, "file": name, "managed_path": str(src), "size_bytes": row.size_bytes,
            "duration_s": row.duration_s, "linked": True}
