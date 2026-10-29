import json
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app import config
from app.jobs import scheduler
from app.providers import secrets
from tests.conftest import poll_job


@pytest.fixture(scope="module")
def fake_n8n():
    received = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length) or b"{}")
            received.append({
                "path": self.path,
                "secret": self.headers.get("X-Studio-Secret"),
                "body": body,
            })
            if self.path.endswith("/fail"):
                self.send_response(500)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield {
        "url": f"http://127.0.0.1:{server.server_address[1]}/webhook",
        "fail_url": f"http://127.0.0.1:{server.server_address[1]}/fail",
        "received": received,
    }
    server.shutdown()


def _approved_final(client, fixture_clip) -> tuple[str, str]:
    r = client.post("/api/projects", json={"name": f"Pub {fixture_clip.name}", "duration_s": 10})
    project = r.json()
    client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    r = client.post(
        f"/api/projects/{project['id']}/jobs",
        json={"job_type": "fast_reel", "options": {"duration_s": 6, "pace": "fast", "music_mode": "none"}},
    )
    job = poll_job(client, r.json()["id"])
    assert job["status"] == "succeeded", json.dumps(job)[:1500]
    r = client.get(f"/api/projects/{project['id']}/artifacts")
    final = next(a for a in r.json()["artifacts"] if a["type"] == "final_video")
    r = client.post(
        f"/api/projects/{project['id']}/artifacts/{final['id']}/approve",
        json={"decision": "approved", "notes": "e2e"},
    )
    assert r.status_code == 201
    return project["id"], final["id"]


def test_publish_requires_approval(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["url"])
    monkeypatch.setattr(config.settings, "n8n_webhook_secret", "s3cret")
    r = client.post("/api/projects", json={"name": f"NoApprove {fixture_clip.name}"})
    project = r.json()
    client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    r = client.post(
        f"/api/projects/{project['id']}/jobs",
        json={"job_type": "fast_reel", "options": {"duration_s": 6, "pace": "fast", "music_mode": "none"}},
    )
    job = poll_job(client, r.json()["id"])
    assert job["status"] == "succeeded"
    r = client.get(f"/api/projects/{project['id']}/artifacts")
    final = next(a for a in r.json()["artifacts"] if a["type"] == "final_video")

    r = client.post(
        f"/api/projects/{project['id']}/publish",
        json={"artifact_id": final["id"], "platforms": ["instagram_reels"], "mode": "now"},
    )
    assert r.status_code == 403, r.text
    assert r.json()["error"]["code"] == "not_approved"

    r = client.post(
        f"/api/projects/{project['id']}/publish",
        json={"artifact_id": final["id"], "platforms": ["instagram_reels"], "mode": "dry_run"},
    )
    assert r.status_code == 201, r.text
    pub = r.json()
    assert pub["status"] == "dry_run"
    assert pub["results"][0]["state"] == "dry_run"


def test_publish_now_submits_with_idempotency(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["url"])
    monkeypatch.setattr(config.settings, "n8n_webhook_secret", "s3cret")
    project_id, final_id = _approved_final(client, fixture_clip)

    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["instagram_reels", "tiktok"],
              "mode": "now", "title": "Night ride", "hashtags": ["#motovlog"]},
    )
    assert r.status_code == 201, r.text
    pub = r.json()
    assert pub["status"] == "submitted"
    assert {res["state"] for res in pub["results"]} == {"submitted"}

    hits = [h for h in fake_n8n["received"] if h["body"].get("publish_job_id") == pub["id"]]
    assert len(hits) == 1
    assert hits[0]["secret"] == "s3cret"
    payload = hits[0]["body"]
    assert payload["idempotency_key"] == pub["idempotency_key"]
    assert payload["media_delivery"] == "local_path"
    assert sorted(payload["platforms"]) == ["instagram_reels", "tiktok"]

    r2 = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["tiktok", "instagram_reels"], "mode": "now",
              "title": "Night ride", "hashtags": ["#motovlog"]},
    )
    assert r2.status_code == 409
    assert r2.json()["error"]["code"] == "duplicate_publish"
    assert pub["id"] in r2.json()["error"]["message"]

    r = client.post(
        "/api/publish/callback",
        json={"idempotency_key": pub["idempotency_key"], "platform": "instagram_reels",
              "state": "published", "external_id": "ig-123"},
        headers={"X-Studio-Secret": "s3cret"},
    )
    assert r.status_code == 200
    r = client.get(f"/api/projects/{project_id}/publish-jobs")
    pub_list = r.json()["publish_jobs"]
    ig = next(p for p in pub_list[0]["results"] if p["platform"] == "instagram_reels")
    assert ig["state"] == "published"
    assert ig["external_id"] == "ig-123"

    r = client.post(
        "/api/publish/callback",
        json={"idempotency_key": pub["idempotency_key"], "platform": "instagram_reels", "state": "published"},
        headers={"X-Studio-Secret": "wrong"},
    )
    assert r.status_code == 401


def test_publish_failure_and_retry(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["fail_url"])
    monkeypatch.setattr(config.settings, "n8n_webhook_secret", "s3cret")
    project_id, final_id = _approved_final(client, fixture_clip)

    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["instagram_reels"], "mode": "now"},
    )
    assert r.status_code == 201
    pub = r.json()
    assert pub["status"] == "failed"
    assert "HTTP 500" in (pub["last_error"] or "")

    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["url"])
    r = client.post(f"/api/publish-jobs/{pub['id']}/retry")
    assert r.status_code == 202, r.text
    pub = r.json()
    assert pub["status"] == "submitted"
    assert pub["attempts"] == 2


def test_webhook_not_configured(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", "")
    project_id, final_id = _approved_final(client, fixture_clip)
    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["instagram_reels"], "mode": "now"},
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "webhook_not_configured"


def test_scheduled_future_and_past(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["url"])
    monkeypatch.setattr(config.settings, "n8n_webhook_secret", "s3cret")
    project_id, final_id = _approved_final(client, fixture_clip)

    future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["instagram_reels"],
              "mode": "schedule", "scheduled_at": future},
    )
    assert r.status_code == 201, r.text
    pub = r.json()
    assert pub["status"] == "scheduled"
    assert pub["scheduled_at"] is not None

    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["tiktok"],
              "mode": "schedule", "scheduled_at": "2026-10-23T18:30:00"},
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "bad_schedule"

    past_id, past_final = project_id, final_id
    past = (datetime.now(timezone(timedelta(hours=8))) - timedelta(minutes=5)).isoformat()
    r = client.post(
        f"/api/projects/{past_id}/publish",
        json={"artifact_id": past_final, "platforms": ["youtube_shorts"],
              "mode": "schedule", "scheduled_at": past},
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "schedule_past"


def test_scheduler_submits_due_jobs(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["url"])
    monkeypatch.setattr(config.settings, "n8n_webhook_secret", "s3cret")
    # The app's own background scheduler thread also polls for due jobs; stop
    # it so this test exercises submit_due() deterministically.
    scheduler.stop_scheduler()
    project_id, final_id = _approved_final(client, fixture_clip)

    almost_now = (datetime.now(timezone.utc) + timedelta(seconds=1)).isoformat()
    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["instagram_reels"],
              "mode": "schedule", "scheduled_at": almost_now},
    )
    pub = r.json()
    assert pub["status"] == "scheduled"
    import time as _time
    _time.sleep(1.5)

    result = scheduler.submit_due()
    assert pub["id"] in result["submitted"]

    r = client.get(f"/api/projects/{project_id}/publish-jobs")
    jobs = r.json()["publish_jobs"]
    mine = next(j for j in jobs if j["id"] == pub["id"])
    assert mine["status"] == "submitted"


def test_restart_recovery_marks_submitting_failed(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["url"])
    project_id, final_id = _approved_final(client, fixture_clip)
    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["instagram_reels"], "mode": "dry_run"},
    )
    pub = r.json()

    from app.db import SessionLocal
    from app.models import PublishJob
    with SessionLocal() as db:
        row = db.get(PublishJob, pub["id"])
        row.status = "submitting"
        db.commit()

    recovery = scheduler.recover_on_startup()
    assert pub["id"] in recovery["interrupted"]
    r = client.get(f"/api/projects/{project_id}/publish-jobs")
    mine = next(j for j in r.json()["publish_jobs"] if j["id"] == pub["id"])
    assert mine["status"] == "failed"
    assert "interrupted" in (mine["last_error"] or "")


def test_cancel_scheduled(client, fixture_clip, fake_n8n, monkeypatch):
    monkeypatch.setattr(config.settings, "n8n_webhook_url", fake_n8n["url"])
    project_id, final_id = _approved_final(client, fixture_clip)
    future = (datetime.now(timezone.utc) + timedelta(hours=3)).isoformat()
    r = client.post(
        f"/api/projects/{project_id}/publish",
        json={"artifact_id": final_id, "platforms": ["instagram_reels"],
              "mode": "schedule", "scheduled_at": future},
    )
    pub = r.json()
    r = client.post(f"/api/publish-jobs/{pub['id']}/cancel")
    assert r.status_code == 200
    assert r.json()["status"] == "cancelled"
    r = client.post(f"/api/publish-jobs/{pub['id']}/cancel")
    assert r.status_code == 409
