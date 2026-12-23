"""Paginated global media library and periodic availability scan."""
from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import MediaAsset, Project, utcnow_iso
from .helpers import error

router = APIRouter(prefix="/api/media", tags=["media-library"])


def _out(a: MediaAsset, project: Project) -> dict:
    return {
        "asset": {
            "id": a.id, "filename": Path(a.managed_path).name, "managed_path": a.managed_path,
            "original_path": a.original_path,
            "storage_mode": a.storage_mode if a.storage_mode in ("linked", "copy") else "copy",
            "linked": a.storage_mode == "linked",
            "missing": not Path(a.managed_path).is_file(),
            "kind": a.kind, "size_bytes": a.size_bytes, "fingerprint": a.fingerprint,
            "probe": json.loads(a.probe_json) if a.probe_json else None,
            "has_audio": bool(a.has_audio) if a.has_audio is not None else None,
            "warnings": [], "created_at": a.created_at,
        },
        "project": {"id": project.id, "name": project.name, "platform": project.platform},
    }


@router.get("/library")
def media_library(
    project_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
    codec: str | None = Query(default=None),
    source: str | None = Query(default=None),
    resolution: str | None = Query(default=None),
    missing_only: bool = Query(default=False),
    min_duration: float | None = Query(default=None, ge=0),
    max_duration: float | None = Query(default=None, ge=0),
    limit: int = Query(default=48, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    """Server-side filtered, paginated media list for large libraries."""
    projects = {p.id: p for p in db.scalars(select(Project)).all()}
    rows = db.scalars(select(MediaAsset).order_by(MediaAsset.created_at.desc())).all()
    ql = (q or "").strip().lower()
    cfilter = (codec or "").strip().lower()
    sfilter = (source or "").strip().lower()
    rfilter = (resolution or "").strip().lower()
    matched = []
    dirty = False
    all_codecs: set[str] = set()
    all_resolutions: set[str] = set()
    all_projects: dict[str, str] = {p.id: p.name for p in projects.values()}
    all_missing = all_linked = all_copy = 0
    for a in rows:
        project = projects.get(a.project_id)
        if project is None:
            continue
        if project_id and a.project_id != project_id:
            continue
        exists = Path(a.managed_path).is_file()
        if exists and a.missing_since:
            a.missing_since = None
            dirty = True
        elif not exists and not a.missing_since:
            a.missing_since = utcnow_iso()
            dirty = True
        if missing_only and exists:
            continue
        if sfilter == "linked" and a.storage_mode != "linked":
            continue
        if sfilter == "copy" and a.storage_mode == "linked":
            continue
        probe = {}
        if a.probe_json:
            try:
                probe = json.loads(a.probe_json) or {}
            except json.JSONDecodeError:
                probe = {}
        if probe.get("vcodec"):
            all_codecs.add(str(probe["vcodec"]).lower())
        if probe.get("width") and probe.get("height"):
            all_resolutions.add(f"{int(probe['width'])}x{int(probe['height'])}")
        if not exists:
            all_missing += 1
        if a.storage_mode == "linked":
            all_linked += 1
        else:
            all_copy += 1
        if cfilter and cfilter != "all" and str(probe.get("vcodec") or "").lower() != cfilter:
            continue
        if rfilter and rfilter != "all":
            res = f"{int(probe.get('width') or 0)}x{int(probe.get('height') or 0)}"
            if res != rfilter:
                continue
        dur = float(probe.get("duration") or 0.0)
        if min_duration is not None and dur < min_duration:
            continue
        if max_duration is not None and dur > max_duration:
            continue
        if ql:
            hay = " ".join([
                Path(a.managed_path).name, a.managed_path, project.name,
                str(probe.get("vcodec") or ""), f"{probe.get('width') or 0}x{probe.get('height') or 0}",
                "linked" if a.storage_mode == "linked" else "copy",
            ]).lower()
            if ql not in hay:
                continue
        matched.append((a, project, probe))
    if dirty:
        db.commit()
    total = len(matched)
    page = matched[offset:offset + limit]
    return {
        "items": [{"asset": _out(a, project)["asset"], "project": _out(a, project)["project"]} for a, project, _probe in page],
        "total": total, "limit": limit, "offset": offset, "next_offset": offset + len(page),
        "facets": {
            "codecs": sorted(all_codecs),
            "resolutions": sorted(all_resolutions, key=lambda s: tuple(int(x) for x in s.split("x")) if s.replace("x", "").isdigit() else (0, 0)),
            "projects": [{"id": pid, "name": name} for pid, name in sorted(all_projects.items(), key=lambda kv: kv[1])],
            "missing": all_missing, "linked": all_linked, "copy": all_copy,
        },
    }


@router.post("/availability/scan")
def scan_availability(db: Session = Depends(get_db)):
    """Re-check every linked/uploaded media path for missing or restored files."""
    rows = db.scalars(select(MediaAsset)).all()
    missing = 0
    restored = 0
    for a in rows:
        exists = Path(a.managed_path).is_file()
        if exists:
            if a.missing_since:
                a.missing_since = None
                restored += 1
        else:
            if not a.missing_since:
                a.missing_since = utcnow_iso()
            missing += 1
    db.commit()
    return {"scanned": len(rows), "missing": missing, "restored": restored}
