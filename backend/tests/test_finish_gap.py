import json
import shutil
import subprocess
from pathlib import Path

from app.editor import renderer
from app.editor.plan import PlanDoc, aspect_resolution, default_plan, is_valid_aspect
from app.models import Artifact, new_id


def _project(client, name="Finish", **extra):
    body = {"name": name, "duration_s": 10}
    body.update(extra)
    r = client.post("/api/projects", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def poll_job(client, job_id: str, timeout_s: float = 420.0) -> dict:
    import time
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        body = client.get(f"/api/jobs/{job_id}").json()
        if body["status"] in ("succeeded", "failed", "cancelled"):
            return body
        time.sleep(0.5)
    raise TimeoutError(job_id)


def test_aspect_resolution_and_custom_project(client, fixture_clip):
    assert aspect_resolution("9:16") == (1080, 1920)
    assert aspect_resolution("1:1") == (1080, 1080)
    assert aspect_resolution("4:5") == (1080, 1350)
    assert aspect_resolution("21:9") == (2520, 1080)
    assert is_valid_aspect("4:5") and not is_valid_aspect("0:0") and not is_valid_aspect("bad")

    p = _project(client, "Square Project", aspect="1:1", fps=60, starter_media_path=str(fixture_clip))
    assert p["active_aspect"] == "1:1" and p["settings"]["fps"] == 60
    doc = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=1:1").json()["doc"]
    assert doc["width"] == 1080 and doc["height"] == 1080 and doc["fps"] == 60
    assets = client.get(f"/api/projects/{p['id']}/media").json()["assets"]
    assert assets and assets[0]["storage_mode"] == "linked"
    r = client.post(f"/api/projects/{p['id']}/edit-plan/copy", json={"from": "1:1", "to": "4:5"})
    assert r.status_code == 200, r.text
    assert r.json()["doc"]["width"] == 1080 and r.json()["doc"]["height"] == 1350
    r = client.post("/api/projects", json={"name": "Bad Aspect", "aspect": "0:0"})
    assert r.status_code == 422
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_music_link_in_place_and_listed(client, fixture_clip, tmp_path):
    audio = tmp_path / "linked-track.wav"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
         "-c:a", "pcm_s16le", str(audio)],
        check=True, timeout=60,
    )
    p = _project(client, "Music Link", starter_media_path=str(fixture_clip))
    r = client.post(f"/api/projects/{p['id']}/media/music/link", json={"source_path": str(audio)})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["linked"] is True and body["filename"] == "linked-track.wav"
    assert audio.is_file() and not (Path(p["root_path"]) / "AUDIO" / "music" / "linked-track.wav").exists()
    music = client.get(f"/api/projects/{p['id']}/music").json()["files"]
    row = next(m for m in music if m["file"] == "linked-track.wav")
    assert row["linked"] is True and row["source_path"] == str(audio.resolve())
    # refresh approval? can't approve; stream and waveform resolve linked original
    assert client.get(f"/api/projects/{p['id']}/music/linked-track.wav/stream").status_code == 200
    assert client.get(f"/api/projects/{p['id']}/music/linked-track.wav/waveform").status_code == 200
    # linked music is visible to edit-plan validation / AI context
    from app.editor import service
    class P: pass
    proj = P()
    from app.models import Project
    from app.db import SessionLocal
    with SessionLocal() as s:
        proj = s.get(Project, p["id"])
        assert "linked-track.wav" in service.music_list(proj)
        assert service.music_info(proj)["linked-track.wav"] > 3.5
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_library_pagination_filters_and_availability(client, fixture_clip, tmp_path):
    p1 = _project(client, "Library One", starter_media_path=str(fixture_clip))
    p2 = _project(client, "Library Two", starter_media_path=str(fixture_clip))
    r = client.get("/api/media/library", params={"limit": 1, "offset": 0})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] >= 2 and len(body["items"]) <= 1
    assert "codecs" in body["facets"] and "resolutions" in body["facets"]
    r = client.get("/api/media/library", params={"q": "fixture-clip", "resolution": "640x360", "source": "linked"})
    assert r.status_code == 200 and r.json()["total"] >= 2
    r = client.get("/api/media/library", params={"source": "copy"})
    assert r.status_code == 200
    scan = client.post("/api/media/availability/scan")
    assert scan.status_code == 200 and scan.json()["scanned"] >= 2
    shutil.rmtree(p1["root_path"], ignore_errors=True)
    shutil.rmtree(p2["root_path"], ignore_errors=True)


def test_pair_detection_probe_and_library_asset(client, fixture_clip, tmp_path):
    paired = tmp_path / "insta_pair"
    paired.mkdir()
    (paired / "VID_001_00_001.insv").write_bytes(b"not real")
    (paired / "VID_001_00_002.insv").write_bytes(b"not real")
    from app.media_probe import find_insv_pair
    found = find_insv_pair(paired / "VID_001_00_001.insv")
    assert "VID_001_00_002.insv" in found["paired_insv"] and found["requires_external_reframe"] is True
    p = _project(client, "INSV Guidance")
    r = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(paired / "VID_001_00_001.insv")})
    assert r.status_code == 415 and "paired .insv" in r.json()["error"]["message"]
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_render_settings_custom_resolution_fps_and_output(client, fixture_clip, tmp_path):
    p = _project(client, "Render Settings", starter_media_path=str(fixture_clip))
    doc = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()["doc"]
    # trim to 1 second for a quick deterministic render
    data = json.loads(json.dumps(doc))
    for trk in data["tracks"]:
        for c in trk["clips"]:
            c["duration_s"] = min(float(c["duration_s"]), 1.0)
    r = client.put(f"/api/projects/{p['id']}/edit-plan?aspect=9:16", json=data)
    assert r.status_code == 200, r.text
    render_revision = r.json()["revision"]
    r = client.post(
        f"/api/projects/{p['id']}/jobs",
        json={"job_type": "timeline", "options": {
            "platform": "instagram_reels", "aspect": "9:16",
            "width": 360, "height": 640, "fps": 24, "crf": 28, "audio_bitrate": 128,
            "codec": "h264", "output_filename": "custom_360.mp4",
        }},
    )
    assert r.status_code == 202, r.text
    job = poll_job(client, r.json()["id"])
    assert job["status"] == "succeeded", json.dumps(job)[:2500]
    assert job["outputs"] and job["outputs"]["width"] == 360 and job["outputs"]["height"] == 640
    arts = client.get(f"/api/projects/{p['id']}/artifacts").json()["artifacts"]
    final = next(a for a in arts if a["type"] == "final_video")
    assert final["path"].replace("\\", "/").endswith("FINAL/custom_360.mp4")
    info = renderer.ffprobe_info(Path(final["path"]))
    assert (info["width"], info["height"]) == (360, 640), info
    probe = client.get(f"/api/artifacts/{final['id']}/probe").json()
    assert probe["width"] == 360 and abs(probe["fps"] - 24) < 0.2
    hist = client.get(f"/api/projects/{p['id']}/render-history").json()["renders"]
    assert any(x["artifact_id"] == final["id"] and x["job"]["outputs"]["width"] == 360 for x in hist)
    # deterministic golden-frame check: same timeline + settings => identical first frame
    r = client.post(
        f"/api/projects/{p['id']}/jobs",
        json={"job_type": "timeline", "options": {
            "platform": "instagram_reels", "aspect": "9:16",
            "width": 360, "height": 640, "fps": 24, "crf": 28, "audio_bitrate": 128,
            "codec": "h264", "output_filename": "custom_360_b.mp4",
        }},
    )
    assert r.status_code == 202, r.text
    job_b = poll_job(client, r.json()["id"])
    assert job_b["status"] == "succeeded", json.dumps(job_b)[:2000]
    final_b = Path(p["root_path"]) / "FINAL" / "custom_360_b.mp4"
    hashes = []
    for path in (Path(final["path"]), final_b):
        frame = tmp_path / f"frame-{path.stem}.png"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(path), "-frames:v", "1", str(frame)], check=True, timeout=60)
        import hashlib
        hashes.append(hashlib.sha256(frame.read_bytes()).hexdigest())
    assert hashes[0] == hashes[1]
    # invalid settings rejected
    r = client.post(f"/api/projects/{p['id']}/jobs", json={"job_type": "timeline", "options": {"width": 999}})
    assert r.status_code == 422
    r = client.post(f"/api/projects/{p['id']}/jobs", json={"job_type": "timeline", "options": {"output_filename": "../escape.mp4"}})
    assert r.status_code == 422
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_effects_transitions_and_pause_tool(client, fixture_clip, db_session):
    p = _project(client, "Effects Ops", starter_media_path=str(fixture_clip))
    doc = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()["doc"]
    vtrk = next(t for t in doc["tracks"] if t["kind"] == "video")
    vclip = vtrk["clips"][0]
    ops = [
        {"op": "add_effect", "clip_id": vclip["id"], "type": "temperature", "value": 0.4},
        {"op": "add_effect", "clip_id": vclip["id"], "type": "sharpen", "value": 1.2},
        {"op": "add_effect", "clip_id": vclip["id"], "type": "crop", "value": 0.1},
        {"op": "add_effect", "clip_id": vclip["id"], "type": "stabilize"},
        {"op": "set_transition", "clip_id": vclip["id"], "edge": "out", "type": "fade", "duration_s": 0.4, "alignment": "start"},
    ]
    r = client.put(f"/api/projects/{p['id']}/edit-plan?aspect=9:16", json={**doc, "tracks": [
        {**t, "clips": [({**c, "effects": [
            {"id": "fx_test_1", "type": "temperature", "params": {"value": 0.4}},
            {"id": "fx_test_2", "type": "sharpen", "params": {"value": 1.2}},
            {"id": "fx_test_3", "type": "crop", "params": {"value": 0.1}},
            {"id": "fx_test_4", "type": "stabilize", "params": {}},
        ], "transition_out": {"type": "fade", "duration_s": 0.4, "alignment": "start"}} if c["id"] == vclip["id"] else c) for c in t["clips"]]}
        if t["kind"] == "video" else t for t in doc["tracks"]
    ]})
    assert r.status_code == 200, r.text
    from app.editor.plan import PlanDoc
    parsed = PlanDoc.model_validate(r.json()["doc"])
    vc = next(t for t in parsed.tracks if t.kind == "video").clips[0]
    assert len(vc.effects) == 4 and vc.transition_out.alignment == "start"
    # ops path accepts new effect/transition shapes too
    from app.editor.ops import apply_operations
    new_doc, applied, warnings = apply_operations(parsed, [
        {"op": "add_effect", "clip_id": vclip["id"], "type": "crop", "value": 0.2},
        {"op": "set_transition", "clip_id": vclip["id"], "edge": "between", "type": "fade", "alignment": "center"},
    ], asset_info={}, music_info={})
    assert applied and not any("unknown" in w for w in warnings)
    # find_pauses tool runs on real audio
    from app.agent import tools
    from app.models import Project, MediaAsset
    proj = db_session.get(Project, p["id"])
    res = tools.run_read_tool(db_session, proj, {"type": "find_pauses"})
    assert res["ok"] is True and res["assets"]
    # create_montage auto action rebuilds timeline sequentially using source asset
    asset = db_session.query(MediaAsset).filter(MediaAsset.project_id == p["id"]).first()
    act = {"type": "create_montage", "asset_ids": [asset.id], "clip_duration_s": 1.0}
    from app.agent.tools import validate_action, execute_auto
    clean, err = validate_action(act)
    assert clean is not None and err is None
    result = execute_auto(db_session, proj, clean)
    assert result["ok"] is True, result
    assert result["result"]["clip_count"] >= 1
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_qc_normalized_report_and_gate(client, fixture_clip, tmp_path, db_session):
    p = _project(client, "QC Gate")
    asset = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)}).json()
    # create fake final artifact + failing qc report row directly
    final_id = new_id()
    db_session.add(Artifact(id=final_id, project_id=p["id"], job_id=None, type="final_video",
                            path=str(fixture_clip), validation="passed", revision_id=1))
    qc_path = tmp_path / "qc-report-normalized.json"
    qc_path.write_text(json.dumps({
        "status": "FAIL", "overall_score": 42,
        "issues": [{"severity": "critical", "issue": "black frame"}],
        "blockers": [{"severity": "critical", "issue": "black frame"}],
        "warnings": [], "evidence": {"dimensions": {"width": 1080, "height": 1920}},
    }), encoding="utf-8")
    db_session.add(Artifact(id=new_id(), project_id=p["id"], job_id=None, type="qc_report",
                            path=str(qc_path), validation="passed", revision_id=1))
    db_session.commit()
    r = client.post(f"/api/projects/{p['id']}/artifacts/{final_id}/approve", json={"decision": "approved"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "qc_blocked"
    r = client.post(f"/api/projects/{p['id']}/artifacts/{final_id}/approve", json={"decision": "rejected", "notes": "fix it"})
    assert r.status_code == 201
    # provider vision override round-trips
    r = client.put("/api/settings/providers/zai_glm", json={"supports_vision": False})
    assert r.status_code == 200 and r.json()["supports_vision"] is False
    r = client.put("/api/settings/providers/zai_glm", json={"supports_vision": True})
    assert r.status_code == 200 and r.json()["supports_vision"] is True
    # app settings advanced/debug and cache dir validation
    r = client.put("/api/settings/app", json={"advanced": {"debug_mode": True, "feature_flags": {"export": False}}})
    assert r.status_code == 200 and r.json()["advanced"]["debug_mode"] is True
    r = client.put("/api/settings/app", json={"advanced": {"debug_mode": False, "feature_flags": {"export": True}}})
    assert r.status_code == 200
    r = client.put("/api/settings/app", json={"storage": {"cache_dir": "relative/cache"}})
    assert r.status_code == 400
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_clip_grouping_ops_and_persistence(client, fixture_clip):
    from app.editor.plan import PlanDoc
    from app.editor.ops import apply_operations

    p = _project(client, "Clip Grouping", starter_media_path=str(fixture_clip))
    doc_data = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()["doc"]
    parsed = PlanDoc.model_validate(doc_data)
    vclip = next(t for t in parsed.tracks if t.kind == "video").clips[0]
    aclip = next(t for t in parsed.tracks if t.kind == "audio_camera").clips[0]

    # invalid group with <2 clips warned and not applied
    _d0, applied0, warnings0 = apply_operations(parsed, [{"op": "group_clips", "clip_ids": [vclip.id]}], asset_info={}, music_info={})
    assert not applied0 and warnings0 and any("at least 2" in w for w in warnings0)

    grouped, applied, warnings = apply_operations(
        parsed, [{"op": "group_clips", "clip_ids": [vclip.id, aclip.id]}], asset_info={}, music_info={}
    )
    assert applied and not warnings and grouped.tracks[0].clips[0].group_id
    g1 = next(t for t in grouped.tracks if t.kind == "video").clips[0].group_id
    g2 = next(t for t in grouped.tracks if t.kind == "audio_camera").clips[0].group_id
    assert g1 and g1 == g2

    # persist through API PUT/GET and verify field survives
    r = client.put(f"/api/projects/{p['id']}/edit-plan?aspect=9:16", json=grouped.model_dump())
    assert r.status_code == 200, r.text
    saved = PlanDoc.model_validate(r.json()["doc"])
    assert next(t for t in saved.tracks if t.kind == "video").clips[0].group_id == g1
    assert next(t for t in saved.tracks if t.kind == "audio_camera").clips[0].group_id == g1

    # ungroup by one member clears the whole group
    ungrouped, applied_u, warnings_u = apply_operations(
        saved, [{"op": "ungroup_clips", "clip_ids": [vclip.id]}], asset_info={}, music_info={}
    )
    assert applied_u and not warnings_u
    assert next(t for t in ungrouped.tracks if t.kind == "video").clips[0].group_id is None
    assert next(t for t in ungrouped.tracks if t.kind == "audio_camera").clips[0].group_id is None

    # ops path addition is accepted by the AI schema allowlist
    from app.agent.tools import validate_action
    clean, err = validate_action({"type": "edit_timeline", "operations": [
        {"op": "group_clips", "clip_ids": [vclip.id, aclip.id]},
        {"op": "ungroup_clips", "group_id": g1},
    ]})
    assert clean is not None and err is None and len(clean["operations"]) == 2
    shutil.rmtree(p["root_path"], ignore_errors=True)
