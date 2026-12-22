import json
import shutil
import time
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..adapters import suite_tools
from ..config import LOGS_DIR, settings
from ..db import get_db
from ..models import (
    EditPlanHead, EditPlanRevision, EditPlanState, Job, MediaAsset, Project,
    new_id, utcnow_iso,
)
from ..schemas import ProjectCreate, ProjectOut, ProjectUpdate
from .helpers import error, is_inside, slugify, unique_slug

router = APIRouter(prefix="/api/projects", tags=["projects"])


def get_project_or_404(project_id: str, db: Session) -> Project:
    project = db.get(Project, project_id)
    if project is None:
        raise error(404, "not_found", f"project {project_id} not found")
    return project


def _project_out(p: Project) -> dict:
    try:
        settings_dict = json.loads(p.settings_json or "{}")
    except (ValueError, TypeError):
        settings_dict = {}
    body = ProjectOut(
        id=p.id, name=p.name, slug=p.slug, status=p.status, platform=p.platform,
        duration_s=p.duration_s, root_path=p.root_path, archived_at=p.archived_at,
        settings=settings_dict, active_aspect=p.active_aspect or "9:16",
        created_at=p.created_at, updated_at=p.updated_at,
    )
    return body.model_dump()


@router.get("")
def list_projects(db: Session = Depends(get_db)):
    rows = db.scalars(select(Project).order_by(Project.created_at.desc())).all()
    return {"projects": [_project_out(p) for p in rows]}


def _prune_new_project_template(root: Path) -> None:
    """Keep only project data/output folders for a new project.

    INPUT/ is created on demand for browser uploads; linked originals never
    need a folder here. Existing projects are never touched by this.
    """
    optional = ("INPUT", "REFERENCES", "BRIEF", "AUDIO", "COLOR", "PREVIEW", "QC", "REVISIONS", "status")
    for name in optional:
        d = root / name
        if d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
    for name in ("ANALYSIS", "EDIT", "REPORTS", "FINAL"):
        readme = root / name / "README.md"
        try:
            if readme.is_file():
                readme.unlink()
        except OSError:
            pass


def _inside_or_same(path: Path, root: Path) -> bool:
    return path == root or is_inside(path, root)


@router.post("", status_code=201)
def create_project(body: ProjectCreate, db: Session = Depends(get_db)):
    starter_src = None
    if body.starter_media_path:
        from . import routes_media
        starter_src = routes_media._resolve_link_source(body.starter_media_path)
    from .routes_system import load_app_settings
    configured_root = str((load_app_settings().get("general") or {}).get("default_projects_root") or settings.projects_root)
    base_root = Path(configured_root)
    if body.data_root:
        cand = Path(body.data_root).expanduser()
        if not cand.is_absolute():
            raise error(400, "bad_destination", "project-data destination must be an absolute folder path")
        try:
            base_root = cand.resolve()
        except OSError as exc:
            raise error(400, "bad_destination", f"invalid project-data destination: {exc}")
    base_root.mkdir(parents=True, exist_ok=True)
    base_slug = slugify(body.name)
    slug = unique_slug(base_slug, base_root)
    root = base_root / slug

    result = suite_tools.project_init(root, body.name, body.platform, body.duration_s)
    if not result.ok:
        detail = result.output.strip()[-2000:]
        raise error(500, "project_init_failed", f"project_init.py exited {result.returncode}\n{detail}")
    _prune_new_project_template(root)

    suite_project_id = None
    try:
        pj = json.loads((root / "PROJECT.json").read_text(encoding="utf-8"))
        suite_project_id = pj.get("project_id")
    except (OSError, json.JSONDecodeError):
        pass

    project = Project(
        name=body.name,
        slug=slug,
        status="ready",
        platform=body.platform,
        duration_s=body.duration_s,
        root_path=str(root),
        suite_project_id=suite_project_id,
        settings_json=json.dumps({"fps": body.fps, "aspect": body.aspect}),
        active_aspect=body.aspect,
        archived_at=None,
    )
    db.add(project)
    db.commit()
    db.refresh(project)
    db.add(EditPlanState(project_id=project.id, active_aspect=body.aspect))
    db.commit()
    if starter_src is not None:
        from . import routes_media
        routes_media._finalize_linked(db, project, starter_src)
    return _project_out(project)


@router.get("/{project_id}")
def get_project(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    body = _project_out(project)
    suite = {}
    try:
        pj = json.loads((Path(project.root_path) / "PROJECT.json").read_text(encoding="utf-8"))
        suite = {
            "stage": pj.get("stage"),
            "current_version": pj.get("current_version"),
            "source_media_count": len(pj.get("source_media") or []),
            "qc_status": (pj.get("qc") or {}).get("status"),
        }
    except (OSError, json.JSONDecodeError):
        suite = {"error": "PROJECT.json unreadable"}
    body["suite"] = suite
    return body


@router.patch("/{project_id}")
def update_project(project_id: str, body: ProjectUpdate, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    if body.name is not None:
        project.name = body.name.strip()
    if body.platform is not None:
        project.platform = body.platform
    if body.duration_s is not None:
        project.duration_s = body.duration_s
    if body.active_aspect is not None:
        project.active_aspect = body.active_aspect
        state = db.get(EditPlanState, project.id)
        if state is None:
            db.add(EditPlanState(project_id=project.id, active_aspect=body.active_aspect))
        else:
            state.active_aspect = body.active_aspect
    if body.settings is not None:
        try:
            current = json.loads(project.settings_json or "{}")
        except (ValueError, TypeError):
            current = {}
        current.update(body.settings)
        project.settings_json = json.dumps(current, separators=(",", ":"), default=str)
    project.updated_at = utcnow_iso()
    db.commit()
    db.refresh(project)
    return _project_out(project)


@router.post("/{project_id}/archive")
def archive_project(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    project.archived_at = utcnow_iso()
    project.updated_at = utcnow_iso()
    db.commit()
    db.refresh(project)
    return _project_out(project)


@router.post("/{project_id}/restore")
def restore_project(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    project.archived_at = None
    project.status = "ready"
    project.updated_at = utcnow_iso()
    db.commit()
    db.refresh(project)
    return _project_out(project)


@router.post("/{project_id}/duplicate", status_code=201)
def duplicate_project(project_id: str, db: Session = Depends(get_db)):
    source = get_project_or_404(project_id, db)
    base_root = settings.projects_root
    base_root.mkdir(parents=True, exist_ok=True)
    base_slug = slugify(f"{source.name} copy")
    slug = unique_slug(base_slug, base_root)
    root = base_root / slug
    new_name = f"{source.name} copy"
    result = suite_tools.project_init(root, new_name, source.platform, source.duration_s)
    if not result.ok:
        detail = result.output.strip()[-2000:]
        raise error(500, "project_init_failed", f"project_init.py exited {result.returncode}\n{detail}")
    _prune_new_project_template(root)
    suite_project_id = None
    try:
        pj = json.loads((root / "PROJECT.json").read_text(encoding="utf-8"))
        suite_project_id = pj.get("project_id")
    except (OSError, json.JSONDecodeError):
        pass
    new_project = Project(
        name=new_name, slug=slug, status="ready", platform=source.platform,
        duration_s=source.duration_s, root_path=str(root), suite_project_id=suite_project_id,
        settings_json=source.settings_json or "{}", active_aspect=source.active_aspect or "9:16",
    )
    db.add(new_project)
    db.flush()

    # Clone asset references without copying originals; keep timeline references valid via an id map.
    asset_map: dict[str, str] = {}
    src_assets = db.scalars(
        select(MediaAsset).where(MediaAsset.project_id == source.id).order_by(MediaAsset.created_at)
    ).all()
    for a in src_assets:
        new_id_a = new_id()
        asset_map[a.id] = new_id_a
        db.add(MediaAsset(
            id=new_id_a, project_id=new_project.id, original_path=a.original_path,
            managed_path=a.managed_path, storage_mode=a.storage_mode, kind=a.kind,
            size_bytes=a.size_bytes, fingerprint=a.fingerprint, probe_json=a.probe_json,
            has_audio=a.has_audio, missing_since=a.missing_since,
        ))

    # Clone edit metadata/revisions, rewriting asset IDs inside snapshots.
    src_state = db.get(EditPlanState, source.id)
    if src_state is not None:
        db.add(EditPlanState(project_id=new_project.id, active_aspect=src_state.active_aspect))
    src_heads = db.scalars(select(EditPlanHead).where(EditPlanHead.project_id == source.id)).all()
    for h in src_heads:
        db.add(EditPlanHead(
            project_id=new_project.id, aspect=h.aspect, cursor=h.cursor,
            max_revision=h.max_revision, updated_at=h.updated_at,
        ))
    src_revs = db.scalars(
        select(EditPlanRevision).where(EditPlanRevision.project_id == source.id)
        .order_by(EditPlanRevision.aspect, EditPlanRevision.revision)
    ).all()
    for rv in src_revs:
        try:
            doc_data = json.loads(rv.doc_json)
            for trk in doc_data.get("tracks") or []:
                for cl in trk.get("clips") or []:
                    aid = cl.get("asset_id")
                    if isinstance(aid, str) and aid in asset_map:
                        cl["asset_id"] = asset_map[aid]
            new_doc_json = json.dumps(doc_data, separators=(",", ":"))
        except (ValueError, TypeError):
            new_doc_json = rv.doc_json
        db.add(EditPlanRevision(
            id=new_id(), project_id=new_project.id, aspect=rv.aspect, revision=rv.revision,
            doc_json=new_doc_json, source=rv.source, label=rv.label,
            parent_revision=rv.parent_revision, actor=rv.actor, ops_json=rv.ops_json,
            created_at=rv.created_at,
        ))
    db.commit()
    db.refresh(new_project)
    return _project_out(new_project)


@router.delete("/{project_id}")
def delete_project(
    project_id: str,
    delete_files: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    project = get_project_or_404(project_id, db)
    active = db.scalars(
        select(Job).where(Job.project_id == project.id, Job.status.in_(["queued", "running"])).limit(1)
    ).first()
    if active:
        raise error(
            409, "job_active",
            f"project has an active job ({active.id}, {active.status}); cancel it before deleting the project",
        )

    root = Path(project.root_path).resolve()
    if delete_files:
        allowed = settings.projects_root.resolve()
        if root == allowed or not is_inside(root, allowed):
            raise error(
                409, "unsafe_path",
                "refusing to delete files: project folder is not strictly inside the configured projects root",
            )
        linked = db.scalars(
            select(MediaAsset).where(
                MediaAsset.project_id == project.id,
                MediaAsset.storage_mode == "linked",
            )
        ).all()
        protected_inside = []
        for a in linked:
            try:
                p = Path(a.managed_path).resolve()
            except OSError:
                p = Path(a.managed_path)
            if _inside_or_same(p, root):
                protected_inside.append(a.managed_path)
        if protected_inside:
            raise error(
                409, "linked_media_protected",
                "refusing to delete the project folder because linked original media lives inside it: "
                + ", ".join(protected_inside[:3]),
            )
        if root.exists():
            last_exc: OSError | None = None
            for _ in range(3):
                try:
                    shutil.rmtree(root)
                    last_exc = None
                    break
                except OSError as exc:
                    last_exc = exc
                    time.sleep(0.4)
            if last_exc is not None:
                raise error(
                    409, "file_locked",
                    f"could not delete the project folder (a file is in use): {last_exc}",
                )

    job_ids = [j.id for j in db.scalars(select(Job).where(Job.project_id == project.id)).all()]
    for job_id in job_ids:
        log_file = LOGS_DIR / f"{job_id}.log"
        try:
            if log_file.is_file():
                log_file.unlink()
        except OSError:
            pass

    db.delete(project)
    db.commit()
    return {"deleted_id": project_id, "files_deleted": bool(delete_files)}
