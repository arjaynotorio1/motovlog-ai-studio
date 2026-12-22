import shutil
from pathlib import Path

from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import (
    Approval,
    Artifact,
    ChatMessage,
    Job,
    MediaAsset,
    Project,
    PublishJob,
    PublishResult,
    StageRun,
    new_id,
)


def _create_project(client, name: str) -> dict:
    r = client.post("/api/projects", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


def test_delete_project_db_only_keeps_files(client):
    p = _create_project(client, "Delete Db Only")
    root = Path(p["root_path"])
    assert root.is_dir()

    r = client.delete(f"/api/projects/{p['id']}")
    assert r.status_code == 200, r.text
    assert r.json()["files_deleted"] is False
    assert root.is_dir(), "delete_files default false must keep the project folder"
    assert client.get(f"/api/projects/{p['id']}").status_code == 404
    shutil.rmtree(root, ignore_errors=True)


def test_delete_project_with_files_removes_folder(client):
    p = _create_project(client, "Delete With Files")
    root = Path(p["root_path"])
    assert root.is_dir()

    r = client.delete(f"/api/projects/{p['id']}?delete_files=true")
    assert r.status_code == 200, r.text
    assert r.json()["files_deleted"] is True
    assert not root.exists(), "delete_files=true must remove the project folder"
    assert client.get(f"/api/projects/{p['id']}").status_code == 404


def test_delete_project_refuses_active_job(client, db_session):
    p = _create_project(client, "Delete Active Job")
    job = Job(id=new_id(), project_id=p["id"], job_type="fast_reel", status="running", options_json="{}")
    db_session.add(job)
    db_session.commit()

    r = client.delete(f"/api/projects/{p['id']}?delete_files=true")
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "job_active"
    assert client.get(f"/api/projects/{p['id']}").status_code == 200
    assert Path(p["root_path"]).is_dir()

    job.status = "failed"
    db_session.commit()
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_delete_project_unsafe_path_refused(client, db_session, tmp_path):
    outside = tmp_path / "outside-project"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    project = Project(
        id=new_id(), name="Unsafe", slug="unsafe-del", status="ready",
        platform="instagram_reels", duration_s=10.0, root_path=str(outside),
    )
    db_session.add(project)
    db_session.commit()

    r = client.delete(f"/api/projects/{project.id}?delete_files=true")
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "unsafe_path"
    assert outside.is_dir() and (outside / "keep.txt").is_file(), "outside folder must not be touched"
    assert client.get(f"/api/projects/{project.id}").status_code == 200

    # DB-only delete of that row is allowed
    r = client.delete(f"/api/projects/{project.id}")
    assert r.status_code == 200, r.text
    assert outside.is_dir()


def test_delete_project_cascades_children(client):
    p = _create_project(client, "Delete Cascade")
    pid = p["id"]
    job_id = new_id()
    artifact_id = new_id()
    pub_id = new_id()
    with SessionLocal() as db:
        db.add(Job(id=job_id, project_id=pid, job_type="fast_reel", status="succeeded", options_json="{}"))
        db.add(MediaAsset(id=new_id(), project_id=pid, managed_path="x.mp4", kind="footage", size_bytes=1))
        db.flush()
        db.add(StageRun(id=new_id(), job_id=job_id, stage_name="probe", status="succeeded"))
        db.add(Artifact(id=artifact_id, project_id=pid, job_id=job_id, type="final_video", path="x.mp4", validation="passed"))
        db.flush()
        db.add(Approval(id=new_id(), project_id=pid, artifact_id=artifact_id, decision="approved",
                        artifact_path="x.mp4", artifact_size=1))
        db.add(ChatMessage(id=new_id(), project_id=pid, role="user", content="hi"))
        db.add(PublishJob(id=pub_id, project_id=pid, artifact_id=artifact_id, mode="dry_run",
                          platforms_json='["instagram_reels"]', status="dry_run", idempotency_key="k-" + pub_id))
        db.flush()
        db.add(PublishResult(id=new_id(), publish_job_id=pub_id, platform="instagram_reels", state="dry_run"))
        db.commit()

    r = client.delete(f"/api/projects/{pid}?delete_files=true")
    assert r.status_code == 200, r.text

    with SessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(Project).where(Project.id == pid)) == 0
        assert db.scalar(select(func.count()).select_from(Job).where(Job.project_id == pid)) == 0
        assert db.scalar(select(func.count()).select_from(StageRun).where(StageRun.job_id == job_id)) == 0
        assert db.scalar(select(func.count()).select_from(MediaAsset).where(MediaAsset.project_id == pid)) == 0
        assert db.scalar(select(func.count()).select_from(Artifact).where(Artifact.project_id == pid)) == 0
        assert db.scalar(select(func.count()).select_from(Approval).where(Approval.project_id == pid)) == 0
        assert db.scalar(select(func.count()).select_from(ChatMessage).where(ChatMessage.project_id == pid)) == 0
        assert db.scalar(select(func.count()).select_from(PublishJob).where(PublishJob.project_id == pid)) == 0
        assert db.scalar(select(func.count()).select_from(PublishResult).where(PublishResult.publish_job_id == pub_id)) == 0


def test_delete_project_404(client):
    assert client.delete(f"/api/projects/{new_id()}").status_code == 404


def test_delete_media_removes_file_and_row(client, fixture_clip):
    p = _create_project(client, "Delete Media")
    r = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201, r.text
    asset = r.json()
    copied = Path(asset["managed_path"])
    assert copied.is_file()

    r = client.delete(f"/api/projects/{p['id']}/media/{asset['id']}")
    assert r.status_code == 200, r.text
    assert r.json()["filename"] == copied.name
    assert not copied.exists(), "the INPUT copy must be removed"
    assert fixture_clip.is_file(), "the source/original file outside the project must stay"
    assert client.get(f"/api/projects/{p['id']}/media").json()["assets"] == []

    from app.adapters import suite_tools
    check = suite_tools.project_state(Path(p["root_path"]), "check")
    assert check.ok, check.output
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_delete_media_wrong_project_404(client, fixture_clip):
    a = _create_project(client, "Delete Media A")
    b = _create_project(client, "Delete Media B")
    r = client.post(f"/api/projects/{a['id']}/media", json={"source_path": str(fixture_clip)})
    asset = r.json()
    r = client.delete(f"/api/projects/{b['id']}/media/{asset['id']}")
    assert r.status_code == 404
    assert Path(asset["managed_path"]).is_file()
    shutil.rmtree(a["root_path"], ignore_errors=True)
    shutil.rmtree(b["root_path"], ignore_errors=True)


def test_delete_media_refuses_active_job(client, fixture_clip, db_session):
    p = _create_project(client, "Delete Media Busy")
    r = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)})
    asset = r.json()
    job = Job(id=new_id(), project_id=p["id"], job_type="fast_reel", status="queued", options_json="{}")
    db_session.add(job)
    db_session.commit()

    r = client.delete(f"/api/projects/{p['id']}/media/{asset['id']}")
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "job_active"
    assert Path(asset["managed_path"]).is_file()

    job.status = "failed"
    db_session.commit()
    shutil.rmtree(p["root_path"], ignore_errors=True)
