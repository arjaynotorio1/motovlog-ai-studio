import asyncio
import json
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select

from app import config
from app.api import routes_chat, routes_jobs, routes_publish
from app.agent import tools as agent_tools
from app.db import SessionLocal
from app.jobs import runner
from app.models import (
    Approval, Artifact, ChatExecution, ChatExecutionAction, ChatMessage, Job,
    MediaAsset, Project, PublishJob, PublishResult, new_id, utcnow_iso,
)
from app.security import is_within, validate_local_request
from app.test_cleanup import cleanup_test_run, list_disposable_test_dirs
from tests.conftest import poll_job


def _project(client, name="Remediation", **extra):
    body = {"name": f"{name} {new_id()[:6]}", "duration_s": 10}
    body.update(extra)
    r = client.post("/api/projects", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def _avatar(clip_path: str, project_id: str, **extra):
    with SessionLocal() as db:
        art = Artifact(
            id=new_id(), project_id=project_id, job_id=None, type=extra.pop("type", "final_video"),
            path=clip_path, validation="passed", created_at=utcnow_iso(), **extra,
        )
        db.add(art)
        db.commit()
        return art.id


def _proposed_message(project_id: str, actions: list[dict], content: str = "Confirm action") -> str:
    with SessionLocal() as db:
        msg = ChatMessage(
            id=new_id(), project_id=project_id, role="assistant", content=content,
            actions_json=json.dumps({"actions": actions, "question": None, "warnings": [], "tool_trail": []}),
            status="proposed",
        )
        db.add(msg)
        db.commit()
        return msg.id


def _approval_count(artifact_id: str) -> int:
    with SessionLocal() as db:
        return len(db.scalars(select(Approval).where(Approval.artifact_id == artifact_id)).all())


# --------------------------------------------------------------------------- job race

def test_concurrent_job_creation_returns_409_not_500(client, fixture_clip, monkeypatch):
    monkeypatch.setattr(runner, "enqueue_job", lambda job_id: None)
    p = _project(client, "Race", starter_media_path=str(fixture_clip))
    pid = p["id"]

    async def fire():
        transport = httpx.ASGITransport(app=__import__("app.main", fromlist=["app"]).app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            return await asyncio.gather(*[
                ac.post(f"/api/projects/{pid}/jobs", json={"job_type": "timeline", "options": {"platform": "instagram_reels", "aspect": "9:16"}})
                for _ in range(5)
            ])

    responses = asyncio.run(fire())
    statuses = sorted(r.status_code for r in responses)
    assert statuses.count(202) == 1, [(r.status_code, r.text[:200]) for r in responses]
    assert statuses.count(409) == 4
    for r in responses:
        if r.status_code == 409:
            assert r.json()["error"]["code"] == "job_active"
    with SessionLocal() as db:
        active = db.scalars(select(Job).where(Job.project_id == pid, Job.status.in_(["queued", "running"]))).all()
        assert len(active) == 1


def test_job_creation_integrity_error_maps_to_409(client, fixture_clip, monkeypatch):
    p = _project(client, "Integrity", starter_media_path=str(fixture_clip))
    pid = p["id"]
    from sqlalchemy.exc import IntegrityError
    from sqlalchemy.orm import Session

    original_commit = Session.commit
    calls = {"n": 0}

    def flaky_commit(self):
        # First commit within job creation (the insert) simulates a lost SELECT/INSERT race.
        if calls["n"] == 0 and any(isinstance(o, Job) for o in self.new):
            calls["n"] += 1
            raise IntegrityError("INSERT", {}, Exception("UNIQUE constraint failed: ix_jobs_one_active_per_project"))
        return original_commit(self)

    monkeypatch.setattr(Session, "commit", flaky_commit)
    r = client.post(f"/api/projects/{pid}/jobs", json={"job_type": "timeline", "options": {"platform": "instagram_reels"}})
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "job_active"


# --------------------------------------------------------------------------- chat execution journal

def test_execute_first_action_failure_is_journaled(client, fixture_clip, monkeypatch):
    p = _project(client, "ExecFailFirst", starter_media_path=str(fixture_clip))
    art = _avatar(str(fixture_clip), p["id"])
    msg_id = _proposed_message(p["id"], [{"type": "approve_artifact", "artifact_id": art, "notes": "ok"}])
    monkeypatch.setattr(routes_chat.agent_tools, "execute_proposed", lambda db, project, action: {"ok": False, "error": "forced first failure", "summary": "failed"})
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "failed" and body["rollback_status"] == "not_needed"
    assert _approval_count(art) == 0
    with SessionLocal() as db:
        msg = db.get(ChatMessage, msg_id)
        assert msg.status == "failed"
        ex = db.scalars(select(ChatExecution).where(ChatExecution.message_id == msg_id)).one()
        assert ex.status == "failed" and ex.rollback_status == "not_needed"
        rows = db.scalars(select(ChatExecutionAction).where(ChatExecutionAction.execution_id == ex.id)).all()
        assert [x.status for x in rows] == ["failed"]
        actions = json.loads(msg.actions_json)["actions"]
        assert actions[0]["failed"] is True and actions[0]["applied"] is False


def test_execute_mid_batch_failure_rolls_back_and_retry_completes(client, fixture_clip, monkeypatch):
    p = _project(client, "ExecMid", starter_media_path=str(fixture_clip))
    a1 = _avatar(str(fixture_clip), p["id"])
    a2 = _avatar(str(fixture_clip), p["id"])
    msg_id = _proposed_message(p["id"], [
        {"type": "approve_artifact", "artifact_id": a1, "notes": "one"},
        {"type": "approve_artifact", "artifact_id": a2, "notes": "two"},
    ])
    original = agent_tools.execute_proposed
    fail_second = {"armed": True}

    def wrapper(db, project, action):
        if action.get("artifact_id") == a2 and fail_second["armed"]:
            return {"ok": False, "error": "forced second failure", "summary": "failed"}
        return original(db, project, action)

    monkeypatch.setattr(routes_chat.agent_tools, "execute_proposed", wrapper)
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "failed" and body["rollback_status"] == "succeeded"
    assert _approval_count(a1) == 0 and _approval_count(a2) == 0
    with SessionLocal() as db:
        msg = db.get(ChatMessage, msg_id)
        assert msg.status == "failed"
        actions = json.loads(msg.actions_json)["actions"]
        assert actions[0]["rolled_back"] is True and actions[0]["applied"] is False
        assert actions[1]["failed"] is True
        ex = db.scalars(select(ChatExecution).where(ChatExecution.message_id == msg_id)).one()
        rows = {x.action_index: x for x in db.scalars(select(ChatExecutionAction).where(ChatExecutionAction.execution_id == ex.id)).all()}
        assert rows[0].status == "rolled_back" and rows[1].status == "failed"

    # Retry after the failure condition clears -> both run once, one attempt journal row each.
    fail_second["armed"] = False
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "executed" and body["execution"]["attempt"] == 2
    assert _approval_count(a1) == 1 and _approval_count(a2) == 1
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_handled"


def test_execute_final_action_failure_rolls_back_all_previous(client, fixture_clip, monkeypatch):
    p = _project(client, "ExecFinal", starter_media_path=str(fixture_clip))
    arts = [_avatar(str(fixture_clip), p["id"]) for _ in range(3)]
    msg_id = _proposed_message(p["id"], [{"type": "approve_artifact", "artifact_id": a} for a in arts])
    original = agent_tools.execute_proposed
    monkeypatch.setattr(routes_chat.agent_tools, "execute_proposed", lambda db, project, action: (
        {"ok": False, "error": "forced final failure", "summary": "failed"} if action.get("artifact_id") == arts[-1] else original(db, project, action)
    ))
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    body = r.json()
    assert body["status"] == "failed" and body["rollback_status"] == "succeeded"
    assert all(_approval_count(a) == 0 for a in arts)


def test_execute_rollback_failure_stays_partial_and_reports_truthfully(client, fixture_clip, monkeypatch):
    p = _project(client, "ExecRollbackFail", starter_media_path=str(fixture_clip))
    a1 = _avatar(str(fixture_clip), p["id"])
    a2 = _avatar(str(fixture_clip), p["id"])
    msg_id = _proposed_message(p["id"], [{"type": "approve_artifact", "artifact_id": a1}, {"type": "approve_artifact", "artifact_id": a2}])
    original = agent_tools.execute_proposed
    monkeypatch.setattr(routes_chat.agent_tools, "execute_proposed", lambda db, project, action: (
        {"ok": False, "error": "boom", "summary": "failed"} if action.get("artifact_id") == a2 else original(db, project, action)
    ))
    monkeypatch.setattr(routes_chat, "_compensate_action", lambda db, project_id, action, result: ("failed", "simulated rollback DB error"))
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    body = r.json()
    assert body["status"] == "partial" and body["rollback_status"] == "failed"
    assert _approval_count(a1) == 1
    with SessionLocal() as db:
        msg = db.get(ChatMessage, msg_id)
        actions = json.loads(msg.actions_json)["actions"]
        assert actions[0]["rollback_status"] == "failed" and actions[0]["rolled_back"] is False


def test_execute_partial_retry_skips_completed_actions_and_syncs_asset(client, fixture_clip, monkeypatch):
    p = _project(client, "ExecPartial", starter_media_path=str(fixture_clip))
    with SessionLocal() as db:
        asset = db.scalars(select(MediaAsset).where(MediaAsset.project_id == p["id"]).limit(1)).one()
        asset_id = asset.id
    art = _avatar(str(fixture_clip), p["id"])
    msg_id = _proposed_message(p["id"], [
        {"type": "delete_media", "asset_id": asset_id},
        {"type": "approve_artifact", "artifact_id": art},
    ])
    original = agent_tools.execute_proposed
    fail_second = {"armed": True}
    monkeypatch.setattr(routes_chat.agent_tools, "execute_proposed", lambda db, project, action: (
        {"ok": False, "error": "forced second failure", "summary": "failed"}
        if action.get("type") == "approve_artifact" and fail_second["armed"] else original(db, project, action)
    ))
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    body = r.json()
    assert body["status"] == "partial" and body["rollback_status"] == "not_possible"
    assert all(a["id"] != asset_id for a in client.get(f"/api/projects/{p['id']}/media").json()["assets"])
    assert _approval_count(art) == 0
    fail_second["armed"] = False
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    body = r.json()
    assert body["status"] == "executed"
    assert _approval_count(art) == 1
    with SessionLocal() as db:
        exs = db.scalars(select(ChatExecution).where(ChatExecution.message_id == msg_id).order_by(ChatExecution.attempt)).all()
        assert [e.attempt for e in exs] == [1, 2]
        rows2 = db.scalars(select(ChatExecutionAction).where(ChatExecutionAction.execution_id == exs[1].id).order_by(ChatExecutionAction.action_index)).all()
        assert rows2[0].status == "skipped" and rows2[1].status == "succeeded"


def test_execute_prevalidates_batch_and_rejects_duplicate_in_progress(client, fixture_clip):
    p = _project(client, "ExecPrecheck", starter_media_path=str(fixture_clip))
    art = _avatar(str(fixture_clip), p["id"])
    msg_id = _proposed_message(p["id"], [
        {"type": "approve_artifact", "artifact_id": art},
        {"type": "approve_artifact", "artifact_id": "missing-artifact"},
    ])
    r = client.post(f"/api/chat/messages/{msg_id}/execute")
    assert r.status_code == 409 and r.json()["error"]["code"] == "invalid_actions"
    assert _approval_count(art) == 0
    with SessionLocal() as db:
        msg = db.get(ChatMessage, msg_id)
        assert msg.status == "failed"
        ex = db.scalars(select(ChatExecution).where(ChatExecution.message_id == msg_id)).one()
        assert ex.status == "failed"
        assert all(x.status == "skipped" for x in db.scalars(select(ChatExecutionAction).where(ChatExecutionAction.execution_id == ex.id)).all())

    msg2 = _proposed_message(p["id"], [{"type": "approve_artifact", "artifact_id": art}])
    with SessionLocal() as db:
        m = db.get(ChatMessage, msg2)
        m.status = "executing"
        db.commit()
    r = client.post(f"/api/chat/messages/{msg2}/execute")
    assert r.status_code == 409 and r.json()["error"]["code"] == "execution_in_progress"


# --------------------------------------------------------------------------- pagination

def test_chat_history_pagination_returns_newest_page_and_loads_older(client, fixture_clip):
    p = _project(client, "Pagination")
    base = datetime.now(timezone.utc)
    with SessionLocal() as db:
        for i in range(230):
            db.add(ChatMessage(
                id=f"m{i:04d}" + new_id()[:8], project_id=p["id"], role="user" if i % 2 == 0 else "assistant",
                content=f"message-{i}", actions_json=json.dumps({"actions": [], "warnings": []}) if i % 2 else None,
                status="none", created_at=(base + timedelta(seconds=i)).isoformat(),
            ))
        db.commit()
    r = client.get(f"/api/projects/{p['id']}/chat")
    assert r.status_code == 200
    body = r.json()
    assert len(body["messages"]) == 60 and body["has_more"] is True and body["older_cursor"]
    assert body["messages"][-1]["content"] == "message-229"
    assert body["messages"][0]["content"] == "message-170"
    seen = [m["id"] for m in body["messages"]]
    cursor = body["older_cursor"]
    pages = 1
    while cursor:
        r = client.get(f"/api/projects/{p['id']}/chat", params={"before": cursor})
        assert r.status_code == 200
        b = r.json()
        assert b["messages"]
        seen = [m["id"] for m in b["messages"]] + seen
        cursor = b["older_cursor"] if b["has_more"] else None
        pages += 1
        assert pages < 10
    assert len(seen) == 230 and len(set(seen)) == 230
    assert pages == 4
    r = client.get(f"/api/projects/{p['id']}/chat", params={"before": "not-a-cursor"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_cursor"


# --------------------------------------------------------------------------- analysis jobs

def test_analysis_runs_as_background_job_and_is_reused(client, fixture_clip, monkeypatch):
    p = _project(client, "AnalysisJob", starter_media_path=str(fixture_clip))
    asset = client.get(f"/api/projects/{p['id']}/media").json()["assets"][0]
    r = client.get(f"/api/projects/{p['id']}/media/{asset['id']}/analysis")
    assert r.status_code == 200
    pending = r.json()
    assert pending["analysis_pending"] is True and pending["job_id"]
    job = poll_job(client, pending["job_id"], timeout_s=300)
    assert job["status"] == "succeeded" and job["job_type"] == "analysis"
    assert [s["name"] for s in job["stages"]] == ["prepare", "analysis", "validate"]
    r = client.get(f"/api/projects/{p['id']}/media/{asset['id']}/analysis")
    ready = r.json()
    assert ready["status"] == "ready" and ready["analysis_pending"] is False
    assert ready["keyframes"] and ready["duration_s"] > 0
    # cached hit does not create another job
    with SessionLocal() as db:
        before = len(db.scalars(select(Job).where(Job.project_id == p["id"])).all())
    client.get(f"/api/projects/{p['id']}/media/{asset['id']}/analysis")
    with SessionLocal() as db:
        after = len(db.scalars(select(Job).where(Job.project_id == p["id"])).all())
    assert after == before


def test_analysis_job_can_be_cancelled(client, fixture_clip, monkeypatch):
    p = _project(client, "AnalysisCancel", starter_media_path=str(fixture_clip))
    asset = client.get(f"/api/projects/{p['id']}/media").json()["assets"][0]
    monkeypatch.setattr(runner, "enqueue_job", lambda job_id: None)
    r = client.post(f"/api/projects/{p['id']}/media/{asset['id']}/analysis")
    assert r.status_code == 200 and r.json()["job_id"]
    job_id = r.json()["job_id"]
    r = client.post(f"/api/jobs/{job_id}/cancel")
    assert r.status_code == 202
    runner._process(job_id)
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        assert job.status == "cancelled" and job.finished_at


# --------------------------------------------------------------------------- security

def test_local_origin_and_host_security(client):
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/health", headers={"host": "127.0.0.1:8000", "origin": "http://127.0.0.1:8000"}).status_code == 200
    assert client.get("/api/health", headers={"host": "localhost:8000", "origin": "http://localhost:5173"}).status_code == 200
    r = client.post("/api/projects", headers={"host": "127.0.0.1:8000", "origin": "https://evil.example"}, json={"name": "Blocked"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "bad_origin"
    r = client.get("/api/health", headers={"host": "127.0.0.1:8000", "origin": "null"})
    assert r.status_code == 403
    r = client.get("/api/health", headers={"host": "127.0.0.1:8000", "sec-fetch-site": "cross-site"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "cross_site_blocked"
    r = client.get("/api/health", headers={"host": "evil.example"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_host"
    # non-browser callback/tool request (no Origin) remains allowed
    assert client.get("/api/health", headers={"host": "127.0.0.1:8000"}).status_code == 200
    assert validate_local_request("POST", {"host": "localhost:8000", "origin": "http://localhost:8000"}, []) is None
    assert validate_local_request("POST", {"host": "127.0.0.1:8000", "referer": "https://evil.example/page"}, []) is not None


def test_filesystem_boundaries_and_original_media_protection(client, fixture_clip, tmp_path):
    root = tmp_path / "root"
    inside = root / "child" / "file.mp4"
    outside = tmp_path / "root-sibling" / "file.mp4"
    inside.parent.mkdir(parents=True); inside.write_bytes(b"x")
    outside.parent.mkdir(parents=True); outside.write_bytes(b"x")
    assert is_within(inside, root) and not is_within(outside, root)
    assert not is_within(tmp_path / "root2" / "x", root)
    # linked original outside the project is untouched when deleting a project
    p = _project(client, "Boundary", starter_media_path=str(fixture_clip))
    assert client.delete(f"/api/projects/{p['id']}?delete_files=true").status_code == 200
    assert fixture_clip.is_file()
    # export destination path is validated as an explicit absolute folder
    if os.name == "nt":
        try:
            link = root / "junction"
            os.symlink(tmp_path, link, target_is_directory=True)
            assert not is_within(link / "not-in-root", root)
        except (OSError, NotImplementedError):
            pass


def test_cleanup_only_removes_disposable_test_run_sessions(tmp_path):
    base = tmp_path / "backend" / "data"
    test_run = base / "test-run"
    for name in ("a1b2c3d4", "deadbeef"):
        d = test_run / name
        (d / "data").mkdir(parents=True)
        (d / "data" / "x.bin").write_bytes(b"12345")
        (d / "fixture-clip.mp4").write_bytes(b"video")
    (test_run / "not-a-session").mkdir()
    (test_run / "not-a-session" / "keep.txt").write_text("keep")
    (base / "app.db").write_bytes(b"db")
    (base / "logs").mkdir()
    (base / "logs" / "job.log").write_text("log")
    real_project = tmp_path / "projects" / "real-project"
    real_project.mkdir(parents=True)
    (real_project / "original.mp4").write_bytes(b"original")
    export_dir = tmp_path / "Exports"
    export_dir.mkdir()
    (export_dir / "out.mp4").write_bytes(b"export")
    manifest = tmp_path / "manifest.json"
    report = cleanup_test_run(test_run, delete=False)
    assert report["sessions_found"] == 2 and report["deleted"] == []
    assert (test_run / "a1b2c3d4").is_dir()
    report2 = cleanup_test_run(test_run, delete=True, keep_latest=1)
    assert report2["deleted"] == ["a1b2c3d4"]
    assert not (test_run / "a1b2c3d4").exists()
    assert (test_run / "deadbeef").is_dir()
    assert (test_run / "not-a-session" / "keep.txt").is_file()
    assert (base / "app.db").read_bytes() == b"db"
    assert (base / "logs" / "job.log").read_text() == "log"
    assert (real_project / "original.mp4").read_bytes() == b"original"
    assert (export_dir / "out.mp4").read_bytes() == b"export"
    with pytest.raises(ValueError):
        list_disposable_test_dirs(tmp_path / "projects")


# --------------------------------------------------------------------------- publishing terminal states

def _approved_artifact(project_id: str, clip_path: str) -> tuple[str, str]:
    art_id = _avatar(clip_path, project_id)
    size = Path(clip_path).stat().st_size
    with SessionLocal() as db:
        db.add(Approval(
            id=new_id(), project_id=project_id, artifact_id=art_id, decision="approved",
            notes="ok", artifact_path=clip_path, artifact_size=size, actor="tester", created_at=utcnow_iso(),
        ))
        db.commit()
    return art_id, new_id()


def test_publish_terminal_states_callbacks_idempotent_and_order_safe(client, fixture_clip, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", "http://127.0.0.1:9/webhook")
    monkeypatch.setattr(config.settings, "n8n_webhook_secret", "s3cret")
    monkeypatch.setattr(routes_publish, "_submit_to_n8n", lambda payload: (True, "accepted"))
    p = _project(client, "PublishLifecycle")
    art, _ = _approved_artifact(p["id"], str(fixture_clip))
    r = client.post(f"/api/projects/{p['id']}/publish", json={
        "artifact_id": art, "platforms": ["youtube_shorts", "instagram_reels"], "mode": "now",
    })
    assert r.status_code == 201, r.text
    pub = r.json()
    assert pub["status"] == "submitted"
    key = pub["idempotency_key"]
    headers = {"X-Studio-Secret": "s3cret"}

    # out-of-order failure while other platform pending -> still submitted
    r = client.post("/api/publish/callback", json={"idempotency_key": key, "platform": "instagram_reels", "state": "failed", "detail": "denied"}, headers=headers)
    assert r.json()["status"] == "submitted"
    # first platform publishes while other failed -> partially_published
    r = client.post("/api/publish/callback", json={"idempotency_key": key, "platform": "youtube_shorts", "state": "published", "external_id": "yt-1"}, headers=headers)
    assert r.json()["status"] == "partially_published"
    # duplicate failed callback cannot downgrade published platform
    r = client.post("/api/publish/callback", json={"idempotency_key": key, "platform": "youtube_shorts", "state": "failed", "detail": "late"}, headers=headers)
    body = r.json()
    assert body["ignored"] is True and body["state"] == "published" and body["status"] == "partially_published"
    # failed platform recovers -> published
    r = client.post("/api/publish/callback", json={"idempotency_key": key, "platform": "instagram_reels", "state": "published", "external_id": "ig-2"}, headers=headers)
    assert r.json()["status"] == "published"
    r = client.post("/api/publish/callback", json={"idempotency_key": key, "platform": "instagram_reels", "state": "failed"}, headers=headers)
    assert r.json()["ignored"] is True and r.json()["status"] == "published"
    jobs = client.get(f"/api/projects/{p['id']}/publish-jobs").json()["publish_jobs"]
    mine = next(j for j in jobs if j["id"] == pub["id"])
    assert mine["status"] == "published"

    # all-failed job -> failed
    p2 = _project(client, "PublishAllFailed")
    art2, _ = _approved_artifact(p2["id"], str(fixture_clip))
    r = client.post(f"/api/projects/{p2['id']}/publish", json={"artifact_id": art2, "platforms": ["youtube_shorts"], "mode": "now"})
    key2 = r.json()["idempotency_key"]
    r = client.post("/api/publish/callback", json={"idempotency_key": key2, "platform": "youtube_shorts", "state": "failed"}, headers=headers)
    assert r.json()["status"] == "failed"


# --------------------------------------------------------------------------- cleanup module imported

def test_test_cleanup_module_exported():
    assert callable(cleanup_test_run)


def test_refresh_analysis_auto_action_queues_analysis_job(client, fixture_clip, monkeypatch):
    p = _project(client, "RefreshAnalysis", starter_media_path=str(fixture_clip))
    monkeypatch.setattr(runner, "enqueue_job", lambda job_id: None)
    with SessionLocal() as db:
        project = db.get(Project, p["id"])
        res = agent_tools.execute_auto(db, project, {"type": "refresh_analysis"})
        assert res["ok"] is True and res["result"]["job_type"] == "analysis"
        job = db.get(Job, res["result"]["job_id"])
        assert job is not None and job.job_type == "analysis"
        assert json.loads(job.options_json).get("force") is True


def test_changed_source_fingerprint_blocks_edit_and_original_is_never_written(client, fixture_clip, tmp_path):
    import shutil as _shutil
    src = tmp_path / "linked-original.mp4"
    _shutil.copy2(fixture_clip, src)
    p = _project(client, "Fingerprint", starter_media_path=str(src))
    doc = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()["doc"]
    before_bytes = src.read_bytes()[:64]
    # change mtime/size fingerprint without touching the app's copy
    with src.open("ab") as fh:
        fh.write(b"0")
    r = client.put(f"/api/projects/{p['id']}/edit-plan?aspect=9:16", json=doc)
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_references"
    assert src.is_file() and src.read_bytes()[:64] == before_bytes
