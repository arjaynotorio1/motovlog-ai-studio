from fastapi import APIRouter, Depends, Query
from pydantic import ValidationError
from sqlalchemy.orm import Session

from ..db import get_db
from ..editor import service
from ..editor.plan import ASPECTS, PlanDoc
from ..editor.service import PlanError
from ..schemas import CopyPlanRequest, EditPlanPut
from .helpers import error
from .routes_projects import get_project_or_404

router = APIRouter(prefix="/api/projects/{project_id}/edit-plan", tags=["edit-plan"])


def _invalid_plan(exc: ValidationError):
    parts = []
    for e in exc.errors()[:4]:
        loc = ".".join(str(x) for x in e.get("loc", []))
        parts.append(f"{loc}: {e.get('msg')}" if loc else str(e.get("msg")))
    return error(422, "invalid_plan", "; ".join(parts))


@router.get("")
def get_plan(project_id: str, aspect: str | None = Query(default=None), db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    try:
        aspect_out, doc, meta = service.get_or_create_doc(db, project, aspect)
    except PlanError as exc:
        raise error(409, "plan_error", str(exc))
    return {"aspect": aspect_out, "doc": doc.model_dump(), **meta}


@router.put("")
def put_plan(
    project_id: str,
    body: EditPlanPut,
    aspect: str | None = Query(default=None),
    db: Session = Depends(get_db),
):
    project = get_project_or_404(project_id, db)
    expected_revision = None
    actor = "user"
    if isinstance(body.doc, dict):
        data = body.doc
        expected_revision = body.expected_revision
        actor = body.actor or "user"
    else:
        extra = dict(body.model_extra or {})
        expected_revision = body.expected_revision if body.expected_revision is not None else extra.pop("expected_revision", None)
        actor = body.actor or str(extra.pop("actor", None) or "user")
        if expected_revision is not None:
            try:
                expected_revision = int(expected_revision)
            except (TypeError, ValueError):
                raise error(422, "invalid_revision", "expected_revision must be an integer")
        data = extra
    try:
        doc = PlanDoc.model_validate(data)
    except ValidationError as exc:
        raise _invalid_plan(exc)
    if aspect in ASPECTS and doc.aspect != aspect:
        merged = doc.model_dump()
        merged["aspect"] = aspect
        try:
            doc = PlanDoc.model_validate(merged)
        except ValidationError as exc:
            raise _invalid_plan(exc)
    try:
        service.validate_references(doc, service.asset_info(db, project), service.music_info(project))
    except PlanError as exc:
        raise error(422, "invalid_references", str(exc))
    try:
        return service.save_doc(
            db, project, doc.aspect, doc, source="edit",
            expected_revision=expected_revision,
            actor=actor,
        )
    except service.RevisionConflict as exc:
        raise error(409, "revision_conflict", str(exc))


@router.post("/undo")
def undo_plan(project_id: str, aspect: str | None = Query(default=None), db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    try:
        return service.undo_doc(db, project, aspect)
    except PlanError as exc:
        raise error(409, "nothing_to_undo", str(exc))


@router.post("/redo")
def redo_plan(project_id: str, aspect: str | None = Query(default=None), db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    try:
        return service.redo_doc(db, project, aspect)
    except PlanError as exc:
        raise error(409, "nothing_to_redo", str(exc))


@router.get("/revisions")
def plan_revisions(project_id: str, aspect: str | None = Query(default=None), db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    return {"revisions": service.list_revisions(db, project, aspect)}


@router.post("/copy")
def copy_plan(project_id: str, body: CopyPlanRequest, db: Session = Depends(get_db)):
    project = get_project_or_404(project_id, db)
    try:
        return service.copy_aspect(db, project, body.from_aspect, body.to_aspect)
    except PlanError as exc:
        raise error(422, "copy_failed", str(exc))
