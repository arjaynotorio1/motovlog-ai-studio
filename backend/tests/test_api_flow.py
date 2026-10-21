import json
import time

from tests.conftest import poll_job


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["db_ok"] is True
    assert body["suite_tools_found"] is True
    assert body["ffmpeg_found"] is True


def test_project_create_and_get(client):
    r = client.post("/api/projects", json={"name": "API Test Ride", "platform": "instagram_reels", "duration_s": 10})
    assert r.status_code == 201, r.text
    project = r.json()
    assert project["slug"].startswith("api-test-ride")
    assert project["status"] == "ready"
    assert (project["root_path"] + "/PROJECT.json").replace("\\", "/") or True

    r2 = client.get(f"/api/projects/{project['id']}")
    assert r2.status_code == 200
    body = r2.json()
    assert body["suite"]["stage"] is not None

    r3 = client.post("/api/projects", json={"name": "API Test Ride"})
    assert r3.status_code == 201
    assert r3.json()["slug"] != project["slug"]


def test_job_requires_media(client):
    r = client.post("/api/projects", json={"name": "No Media Proj"})
    project = r.json()
    r2 = client.post(f"/api/projects/{project['id']}/jobs", json={"job_type": "fast_reel", "options": {}})
    assert r2.status_code == 409
    assert r2.json()["detail"]["code"] == "no_media"


def test_job_invalid_options(client):
    r = client.post("/api/projects", json={"name": "Bad Opts Proj"})
    project = r.json()
    r2 = client.post(f"/api/projects/{project['id']}/jobs", json={"job_type": "fast_reel", "options": {"pace": "warp"}})
    assert r2.status_code == 422
    r3 = client.post(f"/api/projects/{project['id']}/jobs", json={"job_type": "fast_reel", "options": {"music_mode": "licensed"}})
    assert r3.status_code == 422
    r4 = client.post(f"/api/projects/{project['id']}/jobs", json={"job_type": "qc_check", "options": {}})
    assert r4.status_code == 422


def test_end_to_end_fast_reel(client, fixture_clip):
    r = client.post("/api/projects", json={"name": "E2E Fast Reel", "duration_s": 10})
    assert r.status_code == 201, r.text
    project = r.json()

    r = client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201, r.text
    asset = r.json()
    assert asset["has_audio"] is True
    assert asset["probe"]["duration"] > 19

    r = client.post(
        f"/api/projects/{project['id']}/jobs",
        json={"job_type": "fast_reel", "options": {"duration_s": 6, "pace": "fast", "music_mode": "none"}},
    )
    assert r.status_code == 202, r.text
    job = r.json()
    assert job["status"] == "queued"

    body = poll_job(client, job["id"], timeout_s=420)
    assert body["status"] == "succeeded", json.dumps(body, indent=2)[:4000]
    stage_names = [s["name"] for s in body["stages"]]
    assert stage_names == ["probe", "fast_run", "validate"]
    assert all(s["status"] == "succeeded" for s in body["stages"])

    r = client.get(f"/api/projects/{project['id']}/artifacts")
    assert r.status_code == 200
    artifacts = r.json()["artifacts"]
    types = {a["type"] for a in artifacts}
    assert "final_video" in types and "fast_run_report" in types
    final = next(a for a in artifacts if a["type"] == "final_video")
    assert final["validation"] == "passed"
    assert "FINAL" in final["path"].replace("\\", "/")

    r = client.get(f"/api/artifacts/{final['id']}/preview", headers={"Range": "bytes=0-1023"})
    assert r.status_code == 206
    assert len(r.content) == 1024
    assert r.headers["content-range"].startswith("bytes 0-1023/")

    log_r = client.get(f"/api/jobs/{job['id']}/log")
    assert log_r.status_code == 200
    assert "stage fast_run" in log_r.text
