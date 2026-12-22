import hashlib
import json
import shutil
import subprocess
from pathlib import Path

from app.editor import media_cache
from app.models import Job, new_id


def _project(client, name: str) -> dict:
    r = client.post("/api/projects", json={"name": name, "duration_s": 10})
    assert r.status_code == 201, r.text
    return r.json()


def _link(client, project_id: str, path: Path) -> dict:
    r = client.post(f"/api/projects/{project_id}/media", json={"source_path": str(path)})
    assert r.status_code == 201, r.text
    return r.json()


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_new_project_has_no_input_folder(client):
    p = _project(client, "Linked Layout")
    root = Path(p["root_path"])
    assert (root / "PROJECT.json").is_file()
    for name in ("ANALYSIS", "EDIT", "REPORTS", "FINAL"):
        assert (root / name).is_dir(), f"missing project folder {name}"
    assert not (root / "INPUT").exists(), "new linked projects must not create an INPUT folder"
    assert not (root / "AUDIO").exists(), "optional music folder must not be mandatory"


def test_link_by_path_registers_original_without_copy(client, fixture_clip):
    p = _project(client, "Direct Link")
    root = Path(p["root_path"])
    before_hash = _sha(fixture_clip)
    asset = _link(client, p["id"], fixture_clip)

    assert asset["storage_mode"] == "linked" and asset["linked"] is True
    assert asset["missing"] is False
    assert Path(asset["managed_path"]) == fixture_clip.resolve()
    assert asset["original_path"] == str(fixture_clip.resolve())
    assert asset["probe"]["duration"] > 19
    assert asset["probe"]["vcodec"] == "h264"
    assert not (root / "INPUT").exists(), "linking must not create INPUT or copy the video"
    assert fixture_clip.is_file() and _sha(fixture_clip) == before_hash
    # no duplicate copy anywhere in the project folder
    assert not any(f.suffix.lower() == ".mp4" for f in root.rglob("*.mp4"))

    # The linked file is used directly by stream/thumb/waveform/proxy.
    r = client.get(f"/api/projects/{p['id']}/media/{asset['id']}/stream", headers={"Range": "bytes=0-1023"})
    assert r.status_code == 206 and len(r.content) == 1024
    r = client.get(f"/api/projects/{p['id']}/media/{asset['id']}/thumb?t=1")
    assert r.status_code == 200 and r.content[:2] == b"\xff\xd8"
    r = client.get(f"/api/projects/{p['id']}/media/{asset['id']}/waveform")
    assert r.status_code == 200 and max(r.json()["peaks"]) > 0.1
    r = client.get(f"/api/projects/{p['id']}/media/{asset['id']}/proxy")
    assert r.status_code == 200 and len(r.content) > 1000
    shutil.rmtree(root, ignore_errors=True)


def test_multiple_projects_reference_same_original_and_reuse_cache(client, fixture_clip):
    p1 = _project(client, "Shared Original A")
    p2 = _project(client, "Shared Original B")
    a1 = _link(client, p1["id"], fixture_clip)
    a2 = _link(client, p2["id"], fixture_clip)
    assert a1["id"] != a2["id"]
    assert a1["managed_path"] == a2["managed_path"] == str(fixture_clip.resolve())
    assert not (Path(p1["root_path"]) / "INPUT").exists()
    assert not (Path(p2["root_path"]) / "INPUT").exists()

    src = fixture_clip.resolve()
    assert media_cache.thumb_file(a1["id"], src, 1) == media_cache.thumb_file(a2["id"], src, 1)
    assert media_cache.waveform_file(a1["id"], src) == media_cache.waveform_file(a2["id"], src)
    assert media_cache.proxy_file(a1["id"], src) == media_cache.proxy_file(a2["id"], src)
    assert client.get(f"/api/projects/{p1['id']}/media/{a1['id']}/thumb?t=1").status_code == 200
    assert media_cache.thumb_file(a2["id"], src, 1).is_file(), "cached thumbnail must be reused"
    assert client.get(f"/api/projects/{p1['id']}/media/{a1['id']}/waveform").status_code == 200
    assert media_cache.waveform_file(a2["id"], src).is_file(), "cached waveform must be reused"

    # removing the asset from one project must not touch the shared original
    r = client.delete(f"/api/projects/{p1['id']}/media/{a1['id']}")
    assert r.status_code == 200 and r.json()["original_kept"] is True
    assert fixture_clip.is_file()
    r = client.get(f"/api/projects/{p2['id']}/media/{a2['id']}/stream", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206
    shutil.rmtree(p1["root_path"], ignore_errors=True)
    shutil.rmtree(p2["root_path"], ignore_errors=True)


def test_missing_original_is_marked_and_relink_keeps_asset_id(client, fixture_clip, tmp_path):
    source = tmp_path / "original.mp4"
    shutil.copy2(fixture_clip, source)
    p = _project(client, "Missing Relink")
    asset = _link(client, p["id"], source)
    aid = asset["id"]
    old_plan = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()["doc"]
    v1 = next(t for t in old_plan["tracks"] if t["kind"] == "video")
    assert v1["clips"][0]["asset_id"] == aid

    moved = tmp_path / "moved" / "renamed.mp4"
    moved.parent.mkdir()
    source.unlink()
    moved.write_bytes(fixture_clip.read_bytes())

    listing = client.get(f"/api/projects/{p['id']}/media").json()["assets"]
    assert len(listing) == 1 and listing[0]["missing"] is True
    assert listing[0]["managed_path"] == str(source.resolve()), "old registered location must be shown"
    assert listing[0]["id"] == aid
    assert client.get(f"/api/projects/{p['id']}/media/{aid}/stream").status_code == 404

    # relinking must validate the replacement
    bad_missing = client.post(
        f"/api/projects/{p['id']}/media/{aid}/relink",
        json={"source_path": str(tmp_path / "nope.mp4")},
    )
    assert bad_missing.status_code == 400 and bad_missing.json()["error"]["code"] == "source_missing"
    rel = client.post(
        f"/api/projects/{p['id']}/media/{aid}/relink",
        json={"source_path": "relative.mp4"},
    )
    assert rel.status_code == 400 and rel.json()["error"]["code"] == "source_not_absolute"
    txt = tmp_path / "notes.txt"
    txt.write_text("not a video", encoding="utf-8")
    bad_type = client.post(
        f"/api/projects/{p['id']}/media/{aid}/relink",
        json={"source_path": str(txt)},
    )
    assert bad_type.status_code == 415

    other = tmp_path / "other.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=5",
         "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(other)],
        check=True, timeout=120,
    )
    mismatch = client.post(
        f"/api/projects/{p['id']}/media/{aid}/relink",
        json={"source_path": str(other)},
    )
    assert mismatch.status_code == 409 and mismatch.json()["error"]["code"] == "relink_mismatch"
    assert fixture_clip.is_file() and other.is_file()

    fixed = client.post(
        f"/api/projects/{p['id']}/media/{aid}/relink",
        json={"source_path": str(moved)},
    )
    assert fixed.status_code == 200, fixed.text
    body = fixed.json()
    assert body["id"] == aid
    assert body["managed_path"] == str(moved.resolve())
    assert body["missing"] is False and body["storage_mode"] == "linked"
    assert client.get(f"/api/projects/{p['id']}/media").json()["assets"][0]["missing"] is False
    assert client.get(f"/api/projects/{p['id']}/media/{aid}/stream", headers={"Range": "bytes=0-99"}).status_code == 206

    plan = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()["doc"]
    v1b = next(t for t in plan["tracks"] if t["kind"] == "video")
    assert v1b["clips"][0]["asset_id"] == aid, "timeline clip references survive relink"
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_relink_blocked_while_job_active(client, fixture_clip, tmp_path, db_session):
    p = _project(client, "Relink Busy")
    asset = _link(client, p["id"], fixture_clip)
    job = Job(id=new_id(), project_id=p["id"], job_type="timeline", status="running", options_json="{}")
    db_session.add(job)
    db_session.commit()
    r = client.post(
        f"/api/projects/{p['id']}/media/{asset['id']}/relink",
        json={"source_path": str(fixture_clip)},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "job_active"
    job.status = "failed"
    db_session.commit()
    shutil.rmtree(p["root_path"], ignore_errors=True)


def test_delete_project_with_files_protects_linked_original_inside_project(client, fixture_clip):
    p = _project(client, "Protected Original")
    root = Path(p["root_path"])
    inside = root / "originals" / "keep-me.mp4"
    inside.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(fixture_clip, inside)
    asset = _link(client, p["id"], inside)

    r = client.delete(f"/api/projects/{p['id']}?delete_files=true")
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "linked_media_protected"
    assert inside.is_file(), "linked original inside project folder must not be deleted"
    assert root.is_dir()

    r = client.delete(f"/api/projects/{p['id']}?delete_files=false")
    assert r.status_code == 200, r.text
    assert inside.is_file() and root.is_dir()
    shutil.rmtree(root, ignore_errors=True)


def test_linked_media_render_reads_original(client, fixture_clip):
    """Timeline render resolves the registered linked original directly."""
    p = _project(client, "Linked Render")
    asset = _link(client, p["id"], fixture_clip)
    # The default plan on a new linked project fills V1 + A1 with the clip.
    plan = client.get(f"/api/projects/{p['id']}/edit-plan?aspect=9:16").json()
    assert plan["cursor"] == 1
    v1 = next(t for t in plan["doc"]["tracks"] if t["kind"] == "video")
    assert v1["clips"][0]["asset_id"] == asset["id"]
    r = client.post(
        f"/api/projects/{p['id']}/jobs",
        json={"job_type": "timeline", "options": {"platform": "instagram_reels", "aspect": "9:16"}},
    )
    assert r.status_code == 202, r.text
    from tests.conftest import poll_job
    job = poll_job(client, r.json()["id"], timeout_s=240)
    assert job["status"] == "succeeded", json.dumps(job)[:2000]
    artifacts = client.get(f"/api/projects/{p['id']}/artifacts").json()["artifacts"]
    final = next(a for a in artifacts if a["type"] == "final_video")
    assert Path(final["path"]).is_file()
    assert "FINAL" in final["path"].replace("\\", "/")
    assert not (Path(p["root_path"]) / "INPUT").exists()
    assert fixture_clip.is_file()
    shutil.rmtree(p["root_path"], ignore_errors=True)
