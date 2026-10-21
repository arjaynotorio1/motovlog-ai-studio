import json

from tests.conftest import poll_job


def _run_fast_reel(client, project_id: str, duration: float = 6) -> dict:
    r = client.post(
        f"/api/projects/{project_id}/jobs",
        json={"job_type": "fast_reel", "options": {"duration_s": duration, "pace": "fast", "music_mode": "none"}},
    )
    assert r.status_code == 202, r.text
    return poll_job(client, r.json()["id"])


def test_rerun_is_safe_and_versions_outputs(client, fixture_clip):
    r = client.post("/api/projects", json={"name": "Rerun Safety", "duration_s": 10})
    project = r.json()
    r = client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201, r.text

    job1 = _run_fast_reel(client, project["id"])
    assert job1["status"] == "succeeded", json.dumps(job1)[:2000]
    job2 = _run_fast_reel(client, project["id"])
    assert job2["status"] == "succeeded", json.dumps(job2)[:2000]
    assert job2["id"] != job1["id"]

    r = client.get(f"/api/projects/{project['id']}/artifacts")
    artifacts = r.json()["artifacts"]
    mixes = [a for a in artifacts if a["type"] == "master_mix"]
    finals = [a for a in artifacts if a["type"] == "final_video"]
    assert len(mixes) == 2, "each run must leave its own versioned master mix"
    assert {m["path"] for m in mixes} and mixes[0]["path"] != mixes[1]["path"]
    assert len(finals) == 2
    for a in artifacts:
        assert a["validation"] == "passed"


def test_job_history_and_retry(client, fixture_clip, db_session):
    r = client.post("/api/projects", json={"name": "History Retry", "duration_s": 10})
    project = r.json()
    client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})

    job1 = _run_fast_reel(client, project["id"])
    assert job1["status"] == "succeeded"

    r = client.get(f"/api/projects/{project['id']}/jobs")
    assert r.status_code == 200
    history = r.json()["jobs"]
    assert len(history) == 1 and history[0]["id"] == job1["id"]
    assert [s["name"] for s in history[0]["stages"]] == ["probe", "fast_run", "validate"]

    r = client.post(f"/api/jobs/{job1['id']}/retry")
    assert r.status_code == 202, r.text
    retry = r.json()
    assert retry["status"] == "queued"
    assert retry["requested_options"] == job1["requested_options"]
    retry_done = poll_job(client, retry["id"])
    assert retry_done["status"] == "succeeded", json.dumps(retry_done)[:2000]

    from app.models import Job, new_id
    busy = Job(
        id=new_id(), project_id=project["id"], job_type="fast_reel",
        status="running", options_json="{}",
    )
    db_session.add(busy)
    db_session.commit()
    r = client.post(f"/api/jobs/{job1['id']}/retry")
    assert r.status_code == 409, "retry must refuse while a job is active"
    db_session.get(Job, busy.id).status = "failed"


def test_approval_flow(client, fixture_clip):
    r = client.post("/api/projects", json={"name": "Approvals", "duration_s": 10})
    project = r.json()
    client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    job = _run_fast_reel(client, project["id"])
    assert job["status"] == "succeeded"

    r = client.get(f"/api/projects/{project['id']}/artifacts")
    final = next(a for a in r.json()["artifacts"] if a["type"] == "final_video")

    r = client.post(
        f"/api/projects/{project['id']}/artifacts/{final['id']}/approve",
        json={"decision": "maybe"},
    )
    assert r.status_code == 422

    r = client.post(
        f"/api/projects/{project['id']}/artifacts/{final['id']}/approve",
        json={"decision": "approved", "notes": "looked good"},
    )
    assert r.status_code == 201, r.text
    approval = r.json()
    assert approval["decision"] == "approved"
    assert approval["file_status"] == "intact"
    assert approval["artifact_size"] > 0

    r = client.get(f"/api/projects/{project['id']}/approvals")
    approvals = r.json()["approvals"]
    assert len(approvals) == 1 and approvals[0]["id"] == approval["id"]

    r = client.post(
        f"/api/projects/{project['id']}/artifacts/nonexistent/approve",
        json={"decision": "approved"},
    )
    assert r.status_code == 404

    r = client.get(f"/api/projects/{project['id']}/artifacts")
    report = next(a for a in r.json()["artifacts"] if a["type"] == "fast_run_report")
    r = client.post(
        f"/api/projects/{project['id']}/artifacts/{report['id']}/approve",
        json={"decision": "approved"},
    )
    assert r.status_code == 422, "JSON reports must not be approvable"


def test_qc_check_end_to_end(client, fixture_clip):
    r = client.post("/api/projects", json={"name": "QC Check", "duration_s": 10})
    project = r.json()
    client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    job = _run_fast_reel(client, project["id"])
    assert job["status"] == "succeeded"

    r = client.get(f"/api/projects/{project['id']}/artifacts")
    final = next(a for a in r.json()["artifacts"] if a["type"] == "final_video")

    r = client.post(
        f"/api/projects/{project['id']}/jobs",
        json={"job_type": "qc_check", "options": {"artifact_id": final["id"]}},
    )
    assert r.status_code == 202, r.text
    qc_job = poll_job(client, r.json()["id"])
    assert qc_job["status"] == "succeeded", json.dumps(qc_job)[:3000]
    assert [s["name"] for s in qc_job["stages"]] == ["qc_measure", "validate_qc"]

    r = client.get(f"/api/projects/{project['id']}/artifacts")
    qc_reports = [a for a in r.json()["artifacts"] if a["type"] == "qc_report"]
    assert len(qc_reports) == 1
    r = client.get(f"/api/artifacts/{qc_reports[0]['id']}/preview")
    assert r.status_code == 200
    report = r.json()
    assert report["status"] in {"PASS", "REVISION_REQUIRED", "FAIL"}
    assert "overall_score" in report


def test_qc_check_rejects_foreign_artifact(client, fixture_clip):
    r = client.post("/api/projects", json={"name": "QC Foreign A", "duration_s": 10})
    p1 = r.json()
    client.post(f"/api/projects/{p1['id']}/media", json={"source_path": str(fixture_clip)})
    job = _run_fast_reel(client, p1["id"])
    assert job["status"] == "succeeded"
    r = client.get(f"/api/projects/{p1['id']}/artifacts")
    final = next(a for a in r.json()["artifacts"] if a["type"] == "final_video")

    r = client.post("/api/projects", json={"name": "QC Foreign B", "duration_s": 10})
    p2 = r.json()
    client.post(f"/api/projects/{p2['id']}/media", json={"source_path": str(fixture_clip)})

    r = client.post(
        f"/api/projects/{p2['id']}/jobs",
        json={"job_type": "qc_check", "options": {"artifact_id": final["id"]}},
    )
    assert r.status_code == 404
