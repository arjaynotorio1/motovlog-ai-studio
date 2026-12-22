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
from ..models import Job, MediaAsset, Project
from ..schemas import ProjectCreate, ProjectOut
from .helpers import error, is_inside, slugify, unique_slug

router = APIRouter(prefix="/api/projects", tags=["projects"])


def get_project_or_404(project_id: str, db: Session) -> Project:
    project = db.get(Project, project_id)
    if project is None:
        raise error(404, "not_found", f"project {project_id} not found")
    return project


@router.get("")
def list_projects(db: Session = Depends(get_db)):
    rows = db.scalars(select(Project).order_by(Project.created_at.desc())).all()
    return {"projects": [ProjectOut.model_validate(p.__dict__).model_dump() for p in rows]}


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
    settings.projects_root.mkdir(parents=True, exist_ok=True)
    base_slug = slugify(body.name)
    slug = unique_slug(base_slug, settings.projects_root)
    root = settings.projects_root / slug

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
    )
    db.add(project)
    db.commit()
    db.refresh(project)
    return ProjectOut.model_validate(project.__dict__).model_dump()


@router.get("/{project_id}")
def get_project(project_id: str, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    body = ProjectOut.model_validate(project.__dict__).model_dump()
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
