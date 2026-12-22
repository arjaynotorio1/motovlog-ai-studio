import json
import shutil
from pathlib import Path

from app.models import Artifact, Job, new_id, utcnow_iso


def _project(client, name="Completion", **extra):
    body = {"name": name, "duration_s": 10}
    body.update(extra)
    r = client.post("/api/projects", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_project_create_options_and_lifecycle(client, fixture_clip):
    p = _project(client, "Options Lifecycle", aspect="16:9", fps=25, starter_media_path=str(fixture_clip))
    assert p["active_aspect"] == "16:9"
    assert p["settings"]["fps"] == 25
    assert not (Path(p["root_path"]) / "INPUT").exists()
    assets = client.get(f"/api/projects/{p['id']}/media").json()["assets"]
    assert len(assets) == 1 and assets[0]["storage_mode"] == "linked"
    doc = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=16:9").json()["doc"]
    assert doc["fps"] == 25 and doc["width"] == 1920

    r = client.patch(f"/api/projects/{p['id']}", json={"name": "Renamed Project", "active_aspect": "9:16"})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Renamed Project" and r.json()["active_aspect"] == "9:16"

    r = client.post(f"/api/projects/{p['id']}/archive")
    assert r.status_code == 200 and r.json()["archived_at"]
    r = client.post(f"/api/projects/{p['id']}/restore")
    assert r.status_code == 200 and r.json()["archived_at"] is None

    r = client.post(f"/api/projects/{p['id']}/duplicate")
    assert r.status_code == 201, r.text
    dup = r.json()
    assert dup["id"] != p["id"] and dup["root_path"] != p["root_path"]
    assert dup["name"].endswith("copy")
    d_assets = client.get(f"/api/projects/{dup['id']}/media").json()["assets"]
    assert len(d_assets) == 1 and d_assets[0]["id"] != assets[0]["id"]
    assert d_assets[0]["managed_path"] == assets[0]["managed_path"] == str(fixture_clip.resolve())
    assert fixture_clip.is_file()
    # duplicated timeline references the duplicated asset id, not the source project's id
    d_doc = client.get(f"/api/projects/{dup['id']}/edit-plan?aspect=9:16").json()["doc"]
    v1 = next(t for t in d_doc["tracks"] if t["kind"] == "video")
    assert v1["clips"][0]["asset_id"] == d_assets[0]["id"]
    assert client.get(f"/api/projects/{p['id']}/media").json()["assets"][0]["id"] == assets[0]["id"]
    shutil.rmtree(p["root_path"], ignore_errors=True)
    shutil.rmtree(dup["root_path"], ignore_errors=True)


def test_timeline_expected_revision_conflict(client, fixture_clip):
    p = _project(client, "Revision Guard")
    client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)})
    first = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()
    assert first["cursor"] == 1
    doc = first["doc"]
    # stale expected revision rejected with 409
    r = client.put(
        f"/api/projects/{p['id']}/edit-plan?aspect=9:16",
        json={"doc": doc, "expected_revision": 99},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    # correct expected revision accepted and revision metadata stored
    r = client.put(
        f"/api/projects/{p['id']}/edit-plan?aspect=9:16",
        json={"doc": doc, "expected_revision": 1, "actor": "tester"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["revision"] == 2
    revs = client.get(f"/api/projects/{p['id']}/edit-plan/revisions?aspect=9:16").json()["revisions"]
    latest = next(x for x in revs if x["revision"] == 2)
    assert latest["parent_revision"] == 1 and latest["actor"] == "tester"
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_relink_validate_compare(client, fixture_clip, tmp_path):
    p = _project(client, "Relink Validate")
    asset = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)}).json()
    # same file -> matches
    r = client.post(
        f"/api/projects/{p['id']}/media/{asset['id']}/relink/validate",
        json={"source_path": str(fixture_clip)},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["matches"] is True and body["mismatches"] == []
    assert body["old"]["duration"] == body["new"]["duration"]
    # short other video -> mismatch returned without modifying asset
    other = tmp_path / "short.mp4"
    import subprocess
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=3",
         "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(other)],
        check=True, timeout=120,
    )
    r = client.post(
        f"/api/projects/{p['id']}/media/{asset['id']}/relink/validate",
        json={"source_path": str(other)},
    )
    assert r.status_code == 200 and r.json()["matches"] is False
    assert any("duration" in m for m in r.json()["mismatches"])
    assert client.get(f"/api/projects/{p['id']}/media").json()["assets"][0]["managed_path"] == str(fixture_clip.resolve())
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_app_settings_cache_and_diagnostics(client, fixture_clip):
    r = client.get("/api/settings/app")
    assert r.status_code == 200
    assert "editor" in r.json() and "general" in r.json()
    r = client.put("/api/settings/app", json={"editor": {"default_fps": 60}, "general": {"autosave": False}})
    assert r.status_code == 200
    assert r.json()["editor"]["default_fps"] == 60
    assert r.json()["general"]["autosave"] is False
    # restore defaults to avoid impacting other tests
    client.put("/api/settings/app", json={"editor": {"default_fps": 30}, "general": {"autosave": True}})

    p = _project(client, "Cache Diag")
    asset = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)}).json()
    client.get(f"/api/projects/{p['id']}/media/{asset['id']}/thumb?t=1")
    info = client.get("/api/cache").json()
    assert info["total_files"] >= 1 and "entries" in info
    r = client.post("/api/cache/clear", json={"scope": "thumbs"})
    assert r.status_code == 200 and r.json()["cleared"] == "thumbs"
    r = client.get("/api/health/diagnostics")
    assert r.status_code == 200
    d = r.json()
    assert "gpu" in d and "providers" in d and "recent_errors" in d and "cache" in d
    assert d["alembic_version"] is None or isinstance(d["alembic_version"], str)
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_approval_revision_confirm_fields_and_export(client, fixture_clip, tmp_path, db_session):
    p = _project(client, "Export Flow")
    aid = new_id()
    art = Artifact(
        id=aid, project_id=p["id"], job_id=None, type="final_video",
        path=str(fixture_clip), validation="passed", revision_id=3,
    )
    db_session.add(art)
    db_session.commit()

    r = client.post(
        f"/api/projects/{p['id']}/artifacts/{aid}/approve",
        json={"decision": "approved", "notes": "good", "actor": "reviewer"},
    )
    assert r.status_code == 201, r.text
    ap = r.json()
    assert ap["revision_id"] == 3 and ap["actor"] == "reviewer"

    dest = tmp_path / "exports"
    r = client.post(
        f"/api/projects/{p['id']}/artifacts/{aid}/export",
        json={"destination_dir": str(dest)},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    out = Path(body["destination_path"])
    assert out.is_file() and out.parent == dest
    assert out.read_bytes()[:4] == fixture_clip.read_bytes()[:4]
    arts = client.get(f"/api/projects/{p['id']}/artifacts").json()["artifacts"]
    exp = next(a for a in arts if a["type"] == "exported_video")
    assert exp["source_artifact_id"] == aid and exp["revision_id"] == 3

    # unapproved artifact cannot be exported
    art2_id = new_id()
    db_session.add(Artifact(
        id=art2_id, project_id=p["id"], job_id=None, type="final_video",
        path=str(fixture_clip), validation="passed", revision_id=4,
    ))
    db_session.commit()
    r = client.post(
        f"/api/projects/{p['id']}/artifacts/{art2_id}/export",
        json={"destination_dir": str(dest)},
    )
    assert r.status_code == 403 and r.json()["error"]["code"] == "not_approved"
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_provider_tuning_fields(client, monkeypatch):
    from app.providers import secrets
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioCompletionTest")
    r = client.put(
        "/api/settings/providers/zai_glm",
        json={"base_url": "https://api.z.ai/api/paas/v4", "model": "glm-test", "enabled": True,
              "api_key": "good-key-123456", "timeout_s": 45, "max_retries": 2},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["timeout_s"] == 45 and body["max_retries"] == 2
    assert body["supports_vision"] is True

def test_timeline_ops_speed_and_track_controls(client, fixture_clip):
    from app.editor.ops import apply_operations
    from app.editor.plan import PlanDoc, default_plan
    from app.editor.service import asset_info
    import json as _json
    p = _project(client, "Speed Ops")
    client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)})
    doc_data = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()["doc"]
    doc = PlanDoc.model_validate(doc_data)
    v1 = next(t for t in doc.tracks if t.kind == "video")
    clip_id = v1.clips[0].id
    new_doc, applied, warnings = apply_operations(
        doc,
        [
            {"op": "set_speed", "clip_id": clip_id, "speed": 1.5},
            {"op": "set_track", "track_id": v1.id, "locked": True, "solo": False, "height": 88},
        ],
        asset_info={}, music_info={},
    )
    assert any("speed" in a.lower() for a in applied), (applied, warnings)
    nv1 = next(t for t in new_doc.tracks if t.id == v1.id)
    assert nv1.clips[0].speed == 1.5 and nv1.locked is True and nv1.height == 88
    # invalid speed is rejected with a warning while valid op still applies
    new_doc2, applied2, warnings2 = apply_operations(
        doc, [{"op": "set_speed", "clip_id": clip_id, "speed": 9.0}], asset_info={}, music_info={},
    )
    assert not applied2 and warnings2
    shutil.rmtree(p["root_path"], ignore_errors=True)
