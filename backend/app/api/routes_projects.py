import json
from pathlib import Path

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..adapters import suite_tools
from ..config import settings
from ..db import get_db
from ..models import Project
from ..schemas import ProjectCreate, ProjectOut
from .helpers import error, slugify, unique_slug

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
