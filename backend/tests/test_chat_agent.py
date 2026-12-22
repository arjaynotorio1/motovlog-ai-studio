import json
import uuid

from app.agent import tools as agent_tools
from app.api.routes_chat import _parse_model_output
from app.config import LOGS_DIR
from app.models import Artifact, Job, Project, PublishJob, StageRun, new_id, utcnow_iso
from app.providers import secrets
from tests.conftest import poll_job


def _enable(client, base_url, monkeypatch, model="chat-model"):
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioAgentTest")
    r = client.put(
        "/api/settings/providers/zai_glm",
        json={"base_url": base_url, "model": model, "enabled": True, "api_key": "good-key-123456"},
    )
    assert r.status_code == 200, r.text


def _project(client, fixture_clip, with_clip=True):
    r = client.post("/api/projects", json={"name": f"Agent {uuid.uuid4().hex[:6]}", "duration_s": 30})
    assert r.status_code == 201, r.text
    p = r.json()
    if with_clip:
        r = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)})
        assert r.status_code == 201, r.text
    return p


def _say(reply, action=None, question=None):
    return {"reply": reply, "question": question, "action": action}


def _steps(*objs):
    parts = [o if isinstance(o, str) else json.dumps(o) for o in objs]
    return "STEPS:" + "|||".join(parts)


def test_agent_repairs_prose_reply_into_json_action(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable(client, base, monkeypatch)
    p = _project(client, fixture_clip, with_clip=True)
    pid = p["id"]
    good = {
        "reply": "Framing updated to fit mode.",
        "question": None,
        "action": {"type": "edit_timeline", "operations": [{"op": "set_framing", "mode": "fit", "zoom": 1.1}]},
    }
    message = "REPAIR:I have adjusted the framing for you.|||" + json.dumps(good)
    r = client.post(f"/api/projects/{pid}/chat", json={"message": message})
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["status"] == "executed", msg
    act = msg["actions"][0]
    assert act["type"] == "edit_timeline" and act["applied"] is True and act["revision"] == 2
    assert "Framing updated" in msg["content"]
    assert not any("not valid JSON" in w for w in msg["warnings"])
    doc = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()["doc"]
    assert doc["framing"]["mode"] == "fit" and doc["framing"]["zoom"] == 1.1


def test_agent_accepts_plain_text_final_after_tool(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable(client, base, monkeypatch)
    p = _project(client, fixture_clip, with_clip=False)
    pid = p["id"]
    final_text = "All systems look healthy: ffmpeg and the suite tools are present."
    message = _steps(_say("Checking health.", {"type": "get_health"}), final_text)
    r = client.post(f"/api/projects/{pid}/chat", json={"message": message})
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["content"] == final_text
    assert msg["warnings"] == []
    assert msg["status"] == "none"
    assert msg["tool_trail"][0]["type"] == "get_health" and msg["tool_trail"][0]["ok"] is True


def test_parse_model_output_recovers_noisy_replies():
    payload = {
        "reply": "Trimmed the current timeline to 30 seconds.",
        "question": None,
        "action": {
            "type": "edit_timeline",
            "operations": [
                {"op": "trim_clip", "clip_id": "clp_a", "in_s": 0.0, "duration_s": 30.0},
                {"op": "trim_clip", "clip_id": "clp_b", "in_s": 0.0, "duration_s": 30.0},
            ],
        },
    }
    raw = "Timeline tightened: the video clip and its camera audio are trimmed.  " + json.dumps(payload)
    reply, question, action, warnings = _parse_model_output(raw)
    assert reply == payload["reply"] and question is None
    assert action is not None and action["type"] == "edit_timeline" and len(action["operations"]) == 2
    assert warnings == []

    reply, q, action, w = _parse_model_output(json.dumps(payload) + "\n" + json.dumps(payload))
    assert action is not None and action["type"] == "edit_timeline" and w == []

    fenced = "Here is the plan:\n```json\n" + json.dumps(payload) + "\n```\nThanks."
    _, _, action, w = _parse_model_output(fenced)
    assert action is not None and action["type"] == "edit_timeline" and w == []

    think = "<think >I should trim the clip now</think >\n" + json.dumps(payload)
    _, _, action, w = _parse_model_output(think)
    assert action is not None and action["type"] == "edit_timeline" and w == []

    _, _, action, w = _parse_model_output("not json at all")
    assert action is None and any("not valid JSON" in x for x in w)

    _, _, action, w = _parse_model_output('{"reply":"x","question":null,"action":{"type":"run_shell","command":"dir"}}')
    assert action is None and any("unknown action type" in x for x in w)

    _, _, action, w = _parse_model_output(
        '{"reply":"publishing","question":null,"action":{"type":"publish","mode":"now","platforms":["instagram_reels"]}}'
    )
    assert action is not None and action["type"] == "publish"
    assert action["mode"] == "dry_run" and action["forced_dry_run"] is True
    assert any("dry-run" in x for x in w)


def test_agent_reads_live_job_status_and_log(client, fixture_clip, fake_provider, monkeypatch, db_session):
    base, _ = fake_provider
    _enable(client, base, monkeypatch)
    p = _project(client, fixture_clip, with_clip=False)
    pid = p["id"]
    job_id = new_id()
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    log_file = LOGS_DIR / f"{job_id}.log"
    log_file.write_text(
        "[t] job started\n[t] stage render running\n[t] ERROR something failed at frame 10\n",
        encoding="utf-8",
    )
    db_session.add(Job(
        id=job_id, project_id=pid, job_type="timeline", status="running",
        options_json=json.dumps({"platform": "instagram_reels"}), log_path=str(log_file),
        created_at=utcnow_iso(),
    ))
    db_session.add(StageRun(
        id=new_id(), job_id=job_id, stage_name="render", status="running", attempt=1,
        started_at=utcnow_iso(),
    ))
    db_session.commit()
    p2 = _project(client, fixture_clip, with_clip=False)
    other_job = new_id()
    db_session.add(Job(
        id=other_job, project_id=p2["id"], job_type="timeline", status="succeeded",
        options_json="{}", created_at=utcnow_iso(),
    ))
    db_session.commit()
    try:
        msg_text = _steps(
            _say("Checking the running render and its log.", {"type": "get_job_log", "job_id": job_id}),
            _say(f"Render {job_id[:8]} is running and its log ends with an ERROR at frame 10."),
        )
        r = client.post(f"/api/projects/{pid}/chat", json={"message": msg_text})
        assert r.status_code == 200, r.text
        msg = r.json()
        assert msg["status"] == "none" and msg["actions"] == []
        assert msg["question"] is None
        assert "is running" in msg["content"]
        trail = msg["tool_trail"]
        assert trail and trail[0]["type"] == "get_job_log" and trail[0]["ok"] is True

        proj = db_session.get(Project, pid)
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_job", "job_id": job_id})
        assert res["ok"] and res["job"]["status"] == "running" and res["job"]["current_stage"] == "render"
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_job_log", "job_id": job_id, "tail_bytes": 4000})
        assert res["ok"] and "ERROR something failed" in res["content"]
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_jobs", "status": "active"})
        assert res["ok"] and [j["id"] for j in res["jobs"]] == [job_id]
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_health"})
        assert res["ok"] and "ffmpeg_found" in res["health"]
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_app_logs", "lines": 20})
        assert res["ok"] and "events_tail" in res and "reports" in res and "app_logs" in res
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_qc_report"})
        assert res["ok"] is False and "no QC report" in res["error"]
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_job", "job_id": other_job})
        assert res["ok"] is False, "jobs from other projects must not be readable"
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_timeline"})
        assert res["ok"] and "Current timeline" in res["text"]
        res = agent_tools.run_read_tool(db_session, proj, {"type": "get_project_state"})
        assert res["ok"] and len(res["jobs"]) == 1 and "health" in res
    finally:
        try:
            log_file.unlink()
        except OSError:
            pass


def test_agent_chains_trim_render_and_undo(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable(client, base, monkeypatch)
    p = _project(client, fixture_clip, with_clip=True)
    pid = p["id"]
    doc = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()["doc"]
    vclip = next(t for t in doc["tracks"] if t["kind"] == "video")["clips"][0]
    aclip = next(t for t in doc["tracks"] if t["kind"] == "audio_camera")["clips"][0]
    trim_ops = [
        {"op": "trim_clip", "clip_id": vclip["id"], "in_s": 0.0, "duration_s": 3.0},
        {"op": "trim_clip", "clip_id": aclip["id"], "in_s": 0.0, "duration_s": 3.0},
    ]
    steps = _steps(
        _say("Trimming to 3s.", {"type": "edit_timeline", "operations": trim_ops}),
        _say("Now rendering.", {"type": "render_timeline", "aspect": "9:16"}),
        _say("Trimmed to 3 seconds and started the 9:16 timeline render."),
    )
    r = client.post(f"/api/projects/{pid}/chat", json={"message": steps})
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["status"] == "executed"
    assert msg["content"] == "Trimmed to 3 seconds and started the 9:16 timeline render."
    assert len(msg["actions"]) == 2
    a0, a1 = msg["actions"]
    assert a0["type"] == "edit_timeline" and a0["applied"] is True and a0["revision"] == 2
    assert len(a0["operations"]) == 2
    assert a1["type"] == "render_timeline" and a1["applied"] is True
    job_id = a1["result"]["job_id"]
    assert [t["type"] for t in msg["tool_trail"]] == ["edit_timeline", "render_timeline"]

    job = poll_job(client, job_id, timeout_s=300)
    assert job["status"] == "succeeded", json.dumps(job)[:2000]
    arts = [a for a in client.get(f"/api/projects/{pid}/artifacts").json()["artifacts"] if a["type"] == "final_video"]
    assert arts
    plan = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()
    vtrk = next(t for t in plan["doc"]["tracks"] if t["kind"] == "video")
    assert vtrk["clips"][0]["duration_s"] == 3.0

    undo_msg = _steps(
        _say("Undo the trim.", {"type": "undo_timeline", "aspect": "9:16"}),
        _say("Trim undone."),
    )
    r = client.post(f"/api/projects/{pid}/chat", json={"message": undo_msg})
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["status"] == "executed" and msg["content"] == "Trim undone."
    act = msg["actions"][0]
    assert act["type"] == "undo_timeline" and act["applied"] is True and act["result"]["revision"] == 1
    plan = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()
    vtrk = next(t for t in plan["doc"]["tracks"] if t["kind"] == "video")
    assert vtrk["clips"][0]["duration_s"] == 20.0


def test_agent_confirm_first_publish_dry_run_approve_and_delete(
    client, fixture_clip, fake_provider, monkeypatch, db_session
):
    base, _ = fake_provider
    _enable(client, base, monkeypatch)
    p = _project(client, fixture_clip, with_clip=True)
    pid = p["id"]
    art_id = new_id()
    db_session.add(Artifact(
        id=art_id, project_id=pid, job_id=None, type="final_video",
        path=str(fixture_clip), validation="passed", created_at=utcnow_iso(),
    ))
    db_session.commit()

    # 1. publish requested as "now", wrapped in prose + duplicated JSON -> forced dry-run, proposed only
    pub_plan = {
        "reply": "Publishing now.",
        "question": None,
        "action": {"type": "publish", "mode": "now", "platforms": ["instagram_reels"], "title": "Night Ride"},
    }
    noisy = "Sure! " + json.dumps(pub_plan) + "\n(duplicate) " + json.dumps(pub_plan)
    r = client.post(f"/api/projects/{pid}/chat", json={"message": "STEPS:" + noisy})
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["status"] == "proposed"
    act = msg["actions"][0]
    assert act["type"] == "publish" and act["applied"] is False and act["mode"] == "dry_run"
    assert any("dry-run" in w for w in msg["warnings"])
    assert client.get(f"/api/projects/{pid}/publish-jobs").json()["publish_jobs"] == []

    r = client.post(f"/api/chat/messages/{msg['id']}/execute")
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "executed"
    assert body["results"][0]["type"] == "publish"
    res0 = body["results"][0]["result"]
    assert res0["mode"] == "dry_run" and res0["status"] == "dry_run"
    pjobs = client.get(f"/api/projects/{pid}/publish-jobs").json()["publish_jobs"]
    assert len(pjobs) == 1 and pjobs[0]["mode"] == "dry_run" and pjobs[0]["status"] == "dry_run"
    assert pjobs[0]["results"][0]["state"] == "dry_run"

    # 2. approve latest final (confirm-first)
    r = client.post(
        f"/api/projects/{pid}/chat",
        json={"message": _steps(_say("Approve it.", {"type": "approve_artifact", "notes": "looks good"}))},
    )
    msg = r.json()
    assert msg["status"] == "proposed" and msg["actions"][0]["type"] == "approve_artifact"
    r = client.post(f"/api/chat/messages/{msg['id']}/execute")
    assert r.status_code == 202, r.text
    assert r.json()["results"][0]["result"]["decision"] == "approved"
    approvals = client.get(f"/api/projects/{pid}/approvals").json()["approvals"]
    assert len(approvals) == 1 and approvals[0]["decision"] == "approved"

    # 3. cancel_publish on a scheduled publish job (direct executor check)
    pj_id = new_id()
    db_session.add(PublishJob(
        id=pj_id, project_id=pid, artifact_id=art_id, mode="schedule",
        platforms_json='["instagram_reels"]', metadata_json="{}",
        scheduled_at="2030-01-01T00:00:00+00:00", status="scheduled",
        idempotency_key=f"k-{uuid.uuid4().hex}", created_at=utcnow_iso(),
    ))
    db_session.commit()
    proj = db_session.get(Project, pid)
    res = agent_tools.execute_proposed(db_session, proj, {"type": "cancel_publish", "publish_job_id": pj_id})
    assert res["ok"] and res["result"]["status"] == "cancelled"

    # 4. delete_media removes the asset and its timeline clips (confirm-first)
    assets = client.get(f"/api/projects/{pid}/media").json()["assets"]
    aid = assets[0]["id"]
    r = client.post(
        f"/api/projects/{pid}/chat",
        json={"message": _steps(_say("Delete the clip.", {"type": "delete_media", "asset_id": aid}))},
    )
    msg = r.json()
    assert msg["status"] == "proposed" and msg["actions"][0]["type"] == "delete_media"
    r = client.post(f"/api/chat/messages/{msg['id']}/execute")
    assert r.status_code == 202, r.text
    res = r.json()["results"][0]
    assert res["result"]["deleted_id"] == aid
    assert "9:16" in res["result"]["timeline_revisions"]
    assert client.get(f"/api/projects/{pid}/media").json()["assets"] == []
    plan = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()
    remaining = sum(
        len(t["clips"]) for t in plan["doc"]["tracks"] if t["kind"] in ("video", "overlay", "audio_camera")
    )
    assert remaining == 0

    # 5. delete_project (confirm-first; files kept by default)
    r = client.post(
        f"/api/projects/{pid}/chat",
        json={"message": _steps(_say("Delete the project.", {"type": "delete_project"}))},
    )
    msg = r.json()
    assert msg["status"] == "proposed" and msg["actions"][0]["type"] == "delete_project"
    r = client.post(f"/api/chat/messages/{msg['id']}/execute")
    assert r.status_code == 202, r.text
    assert r.json()["project_deleted"] is True
    assert client.get(f"/api/projects/{pid}").status_code == 404


def test_agent_precheck_error_is_reported_back_to_model(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable(client, base, monkeypatch)
    p = _project(client, fixture_clip, with_clip=False)
    pid = p["id"]
    steps = _steps(
        _say("Approving the latest render.", {"type": "approve_artifact"}),
        _say("There is no render to approve yet - render something first."),
    )
    r = client.post(f"/api/projects/{pid}/chat", json={"message": steps})
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["status"] == "none" and msg["actions"] == []
    assert "render something first" in msg["content"]
    assert msg["tool_trail"][0]["type"] == "approve_artifact" and msg["tool_trail"][0]["ok"] is False
    assert any("not proposed" in w for w in msg["warnings"])
    assert client.get(f"/api/projects/{pid}/approvals").json()["approvals"] == []


def test_inspect_render_vision_and_cache(client, fixture_clip, fake_provider, monkeypatch, db_session):
    base, state = fake_provider
    _enable(client, base, monkeypatch, model="vision-model")
    p = _project(client, fixture_clip, with_clip=False)
    pid = p["id"]
    art_id = new_id()
    db_session.add(Artifact(
        id=art_id, project_id=pid, job_id=None, type="final_video",
        path=str(fixture_clip), validation="passed", created_at=utcnow_iso(),
    ))
    db_session.commit()
    proj = db_session.get(Project, pid)
    provider = agent_tools.resolve_provider(db_session)
    assert provider[0] is not None
    before = state["vision_hits"]

    out = agent_tools.run_read_tool(db_session, proj, {"type": "inspect_render", "frames": 6}, provider=provider)
    assert out["ok"] is True, out
    assert out["artifact_id"] == art_id and out["duration_s"] > 15
    assert len(out["sampled_frames_s"]) == 6
    assert isinstance(out["duplicate_suspects"], list)
    assert out["vision"]["used"] is True and "rider" in out["vision"]["summary"].lower()
    assert state["vision_hits"] == before + 1

    out2 = agent_tools.run_read_tool(db_session, proj, {"type": "inspect_render", "frames": 6}, provider=provider)
    assert out2.get("cached") is True and state["vision_hits"] == before + 1

    out3 = agent_tools.run_read_tool(db_session, proj, {"type": "inspect_render", "frames": 3})
    assert out3["ok"] is True and out3["vision"]["used"] is False

