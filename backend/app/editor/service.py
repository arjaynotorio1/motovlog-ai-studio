"""Edit-plan persistence: revisions, undo/redo cursor, reference validation."""
from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import AUDIO_EXTS
from ..models import EditPlanHead, EditPlanRevision, EditPlanState, MediaAsset, new_id, utcnow_iso
from . import media_cache
from .plan import ASPECTS, PlanDoc, default_plan, is_valid_aspect, timeline_duration

DEFAULT_ASPECT = "9:16"


class PlanError(ValueError):
    pass


class RevisionConflict(PlanError):
    def __init__(self, expected: int, current: int):
        super().__init__(f"timeline revision conflict: expected {expected}, current is {current}")
        self.expected = expected
        self.current = current


def _project_fps(project) -> int:
    try:
        data = json.loads(getattr(project, "settings_json", None) or "{}")
        fps = int(data.get("fps") or 30)
        return fps if 1 <= fps <= 60 else 30
    except (ValueError, TypeError, json.JSONDecodeError):
        return 30


def _normalize_aspect(aspect: str | None) -> str:
    a = str(aspect or "").strip()
    return a if is_valid_aspect(a) else DEFAULT_ASPECT


def _asset_rows(db: Session, project_id: str) -> list[MediaAsset]:
    return list(
        db.scalars(
            select(MediaAsset).where(MediaAsset.project_id == project_id).order_by(MediaAsset.created_at)
        ).all()
    )


def _probe_duration(asset: MediaAsset) -> float:
    if asset.probe_json:
        try:
            d = json.loads(asset.probe_json)
            if d.get("duration"):
                return float(d["duration"])
        except (ValueError, TypeError):
            pass
    return 0.0


def _asset_changed(asset: MediaAsset) -> bool:
    if not asset.fingerprint:
        return False
    try:
        st = Path(asset.managed_path).stat()
        return f"{st.st_size}-{int(st.st_mtime)}" != asset.fingerprint
    except OSError:
        return False


def asset_info(db: Session, project) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for a in _asset_rows(db, project.id):
        out[a.id] = {
            "duration_s": _probe_duration(a),
            "has_audio": bool(a.has_audio),
            "name": Path(a.managed_path).name,
            "missing": not Path(a.managed_path).is_file(),
            "fingerprint": a.fingerprint,
            "changed": _asset_changed(a),
        }
    return out


def assets_for_default(db: Session, project) -> list[dict]:
    return [
        {
            "asset_id": a.id,
            "name": Path(a.managed_path).name,
            "duration_s": _probe_duration(a),
            "has_audio": bool(a.has_audio),
        }
        for a in _asset_rows(db, project.id)
    ]


def music_dir(project) -> Path:
    return Path(project.root_path) / "AUDIO" / "music"


def _linked_music(project):
    from ..db import SessionLocal
    from ..models import MusicAsset
    try:
        with SessionLocal() as s:
            return s.scalars(select(MusicAsset).where(MusicAsset.project_id == project.id)).all()
    except Exception:
        return []


def music_list(project) -> list[str]:
    d = music_dir(project)
    names: set[str] = set()
    if d.is_dir():
        names.update(p.name for p in d.iterdir() if p.is_file() and p.suffix.lower() in AUDIO_EXTS)
    names.update(row.name for row in _linked_music(project))
    return sorted(names)


def music_info(project) -> dict[str, float]:
    d = music_dir(project)
    out: dict[str, float] = {}
    linked = {row.name: row for row in _linked_music(project)}
    for name in music_list(project):
        local = d / name
        if local.is_file():
            out[name] = round(media_cache.probe_duration(local), 3)
        elif name in linked:
            row = linked[name]
            out[name] = round(float(row.duration_s or 0.0) or media_cache.probe_duration(Path(row.source_path)), 3)
    return out


def validate_references(doc: PlanDoc, ai: dict[str, dict], mi: dict[str, float]) -> None:
    for trk in doc.tracks:
        for c in trk.clips:
            if c.kind in ("media", "audio"):
                info = ai.get(c.asset_id)
                if info is None:
                    raise PlanError(f"clip '{c.id}' references unknown asset_id '{c.asset_id}'")
                if info.get("missing"):
                    raise PlanError(
                        f"source media is missing for asset '{info.get('name') or c.asset_id}' "
                        f"({c.asset_id}) - use Relink Media before editing or rendering"
                    )
                if info.get("changed"):
                    raise PlanError(
                        f"source media changed on disk for asset '{info.get('name') or c.asset_id}' "
                        f"({c.asset_id}) - relink/revalidate it before editing or rendering"
                    )
                total = float(info.get("duration_s") or 0.0)
                speed = float(getattr(c, "speed", 1.0) or 1.0)
                if total > 0 and c.in_s + c.duration_s * speed > total + 0.2:
                    raise PlanError(
                        f"clip '{c.id}' exceeds its source duration "
                        f"({c.in_s:.2f} + {c.duration_s:.2f} > {total:.2f})"
                    )
            elif c.kind == "music":
                if c.file not in mi:
                    raise PlanError(f"clip '{c.id}' references music '{c.file}' which is not in AUDIO/music")
                total = float(mi.get(c.file) or 0.0)
                if total > 0 and c.in_s + c.duration_s > total + 0.2:
                    raise PlanError(f"music clip '{c.id}' exceeds its track duration")


def _revision(db: Session, project_id: str, aspect: str, number: int) -> EditPlanRevision | None:
    return db.scalars(
        select(EditPlanRevision).where(
            EditPlanRevision.project_id == project_id,
            EditPlanRevision.aspect == aspect,
            EditPlanRevision.revision == number,
        ).limit(1)
    ).first()


def _doc_of(rev: EditPlanRevision) -> PlanDoc:
    return PlanDoc.model_validate_json(rev.doc_json)


def get_state(db: Session, project) -> EditPlanState:
    st = db.get(EditPlanState, project.id)
    if st is None:
        st = EditPlanState(project_id=project.id, active_aspect=DEFAULT_ASPECT)
        db.add(st)
        db.commit()
        db.refresh(st)
    return st


def get_or_create_doc(db: Session, project, aspect: str | None = None) -> tuple[str, PlanDoc, dict]:
    aspect = _normalize_aspect(aspect)
    head = db.get(EditPlanHead, (project.id, aspect))
    if head is None:
        doc = default_plan(aspect, assets_for_default(db, project), fps=_project_fps(project))
        rev = EditPlanRevision(
            id=new_id(), project_id=project.id, aspect=aspect, revision=1,
            doc_json=doc.model_dump_json(), source="init", label="Initial layout from imported media",
        )
        head = EditPlanHead(project_id=project.id, aspect=aspect, cursor=1, max_revision=1)
        db.add(rev)
        db.add(head)
        try:
            db.commit()
        except IntegrityError:
            # Two first-hit requests raced to create the same aspect head/revision.
            db.rollback()
            head = db.get(EditPlanHead, (project.id, aspect))
            if head is None:
                raise
        else:
            db.refresh(head)
    cur = _revision(db, project.id, aspect, head.cursor)
    if cur is None:
        raise PlanError("edit-plan revision missing")
    return aspect, _doc_of(cur), {"cursor": head.cursor, "max_revision": head.max_revision}


def save_doc(
    db: Session, project, aspect: str, doc: PlanDoc, source: str = "edit",
    label: str | None = None, *, expected_revision: int | None = None,
    actor: str | None = None, ops_json: str | None = None,
) -> dict:
    aspect = _normalize_aspect(aspect)
    get_or_create_doc(db, project, aspect)
    head = db.get(EditPlanHead, (project.id, aspect))
    if expected_revision is not None and int(expected_revision) != int(head.cursor):
        raise RevisionConflict(int(expected_revision), int(head.cursor))
    parent = head.cursor
    db.execute(
        delete(EditPlanRevision).where(
            EditPlanRevision.project_id == project.id,
            EditPlanRevision.aspect == aspect,
            EditPlanRevision.revision > head.cursor,
        )
    )
    number = head.cursor + 1
    db.add(EditPlanRevision(
        id=new_id(), project_id=project.id, aspect=aspect, revision=number,
        doc_json=doc.model_dump_json(), source=source, label=(label or "")[:200] or None,
        parent_revision=parent, actor=(actor or ("ai" if source == "ai" else "user"))[:80],
        ops_json=ops_json,
    ))
    head.cursor = number
    head.max_revision = number
    head.updated_at = utcnow_iso()
    st = get_state(db, project)
    st.active_aspect = aspect
    st.updated_at = utcnow_iso()
    try:
        project.active_aspect = aspect
    except Exception:
        pass
    db.commit()
    return {
        "aspect": aspect, "doc": doc.model_dump(), "revision": number,
        "cursor": head.cursor, "max_revision": head.max_revision,
    }


def undo_doc(db: Session, project, aspect: str | None) -> dict:
    aspect = _normalize_aspect(aspect)
    get_or_create_doc(db, project, aspect)
    head = db.get(EditPlanHead, (project.id, aspect))
    if head.cursor <= 1:
        raise PlanError("nothing to undo")
    head.cursor -= 1
    head.updated_at = utcnow_iso()
    db.commit()
    doc = _doc_of(_revision(db, project.id, aspect, head.cursor))
    return {"aspect": aspect, "doc": doc.model_dump(), "revision": head.cursor, "cursor": head.cursor, "max_revision": head.max_revision}


def redo_doc(db: Session, project, aspect: str | None) -> dict:
    aspect = _normalize_aspect(aspect)
    get_or_create_doc(db, project, aspect)
    head = db.get(EditPlanHead, (project.id, aspect))
    if head.cursor >= head.max_revision:
        raise PlanError("nothing to redo")
    head.cursor += 1
    head.updated_at = utcnow_iso()
    db.commit()
    doc = _doc_of(_revision(db, project.id, aspect, head.cursor))
    return {"aspect": aspect, "doc": doc.model_dump(), "revision": head.cursor, "cursor": head.cursor, "max_revision": head.max_revision}


def list_revisions(db: Session, project, aspect: str | None = None) -> list[dict]:
    q = select(EditPlanRevision).where(EditPlanRevision.project_id == project.id)
    if is_valid_aspect(aspect):
        q = q.where(EditPlanRevision.aspect == aspect)
    rows = db.scalars(q.order_by(EditPlanRevision.revision.desc(), EditPlanRevision.created_at.desc()).limit(80)).all()
    heads = {h.aspect: h.cursor for h in db.scalars(select(EditPlanHead).where(EditPlanHead.project_id == project.id)).all()}
    return [
        {
            "id": r.id, "aspect": r.aspect, "revision": r.revision, "source": r.source,
            "label": r.label, "parent_revision": r.parent_revision, "actor": r.actor,
            "ops": json.loads(r.ops_json) if r.ops_json else None,
            "created_at": r.created_at,
            "current": heads.get(r.aspect) == r.revision,
        }
        for r in rows
    ]


def copy_aspect(db: Session, project, src: str | None, dst: str | None) -> dict:
    src, dst = _normalize_aspect(src), _normalize_aspect(dst)
    if src == dst:
        raise PlanError("source and destination aspect are the same")
    _, doc, _ = get_or_create_doc(db, project, src)
    data = doc.model_dump()
    data["aspect"] = dst
    new_doc = PlanDoc.model_validate(data)
    return save_doc(db, project, dst, new_doc, source="edit", label=f"Copied timeline from {src}")


def current_doc_for_render(db: Session, project) -> tuple[str, PlanDoc, dict]:
    st = get_state(db, project)
    aspect, doc, meta = get_or_create_doc(db, project, st.active_aspect)
    if timeline_duration(doc) <= 0.0:
        raise PlanError("the timeline is empty — add clips before rendering")
    validate_references(doc, asset_info(db, project), music_info(project))
    return aspect, doc, meta
