import io
import json
import math
import struct
import wave
from pathlib import Path

from app.editor import renderer
from app.editor.ops import apply_operations
from app.editor.plan import PlanDoc, default_plan, timeline_duration
from tests.conftest import poll_job


def _wav_bytes(seconds: float = 2.0) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(22050)
        frames = b"".join(
            struct.pack("<h", int(12000 * math.sin(2 * math.pi * 440 * i / 22050)))
            for i in range(int(22050 * seconds))
        )
        w.writeframes(frames)
    return buf.getvalue()


def _project_with_clip(client, fixture_clip, name="Editor Test"):
    r = client.post("/api/projects", json={"name": name})
    assert r.status_code == 201, r.text
    p = r.json()
    r = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201, r.text
    return p, r.json()


def test_edit_plan_default_and_aspect_independence(client, fixture_clip):
    p, asset = _project_with_clip(client, fixture_clip, "Plan Defaults")
    pid = p["id"]

    r = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16")
    assert r.status_code == 200, r.text
    body = r.json()
    doc = body["doc"]
    assert body["aspect"] == "9:16" and body["cursor"] == 1
    assert doc["width"] == 1080 and doc["height"] == 1920
    kinds = [t["kind"] for t in doc["tracks"]]
    assert kinds == ["video", "overlay", "title", "audio_camera", "audio_music"]
    v1 = next(t for t in doc["tracks"] if t["kind"] == "video")
    a1 = next(t for t in doc["tracks"] if t["kind"] == "audio_camera")
    assert len(v1["clips"]) == 1 and len(a1["clips"]) == 1
    assert v1["clips"][0]["link_group"] == a1["clips"][0]["link_group"]
    assert abs(timeline_duration(PlanDoc.model_validate(doc)) - 20.0) < 0.5

    # modify 9:16 (trim the clip) -> revision 2
    v1["clips"][0]["duration_s"] = 10.0
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=doc)
    assert r.status_code == 200, r.text
    assert r.json()["revision"] == 2

    # 16:9 starts independent
    r = client.get(f"/api/projects/{pid}/edit-plan?aspect=16:9")
    doc169 = r.json()["doc"]
    assert r.json()["cursor"] == 1
    assert doc169["width"] == 1920 and doc169["height"] == 1080
    v1b = next(t for t in doc169["tracks"] if t["kind"] == "video")
    assert abs(v1b["clips"][0]["duration_s"] - 20.0) < 0.5

    # 9:16 unchanged by the 16:9 fetch
    r = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16")
    v1a = next(t for t in r.json()["doc"]["tracks"] if t["kind"] == "video")
    assert v1a["clips"][0]["duration_s"] == 10.0


def test_edit_plan_validation_undo_redo_and_copy(client, fixture_clip):
    p, asset = _project_with_clip(client, fixture_clip, "Plan History")
    pid = p["id"]
    doc = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()["doc"]

    # overlap on same track rejected
    bad = json.loads(json.dumps(doc))
    v1 = next(t for t in bad["tracks"] if t["kind"] == "video")
    v1["clips"][0]["duration_s"] = 10.0
    dup = json.loads(json.dumps(v1["clips"][0]))
    dup["id"] = "clp_overlap"
    dup["timeline_start_s"] = 5.0
    dup["link_group"] = None
    v1["clips"].append(dup)
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=bad)
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_plan"

    # unknown asset rejected
    bad2 = json.loads(json.dumps(doc))
    v1b = next(t for t in bad2["tracks"] if t["kind"] == "video")
    v1b["clips"][0]["asset_id"] = "nope"
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=bad2)
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_references"

    # unknown music rejected
    bad3 = json.loads(json.dumps(doc))
    m1 = next(t for t in bad3["tracks"] if t["kind"] == "audio_music")
    m1["clips"].append({
        "id": "clp_m", "kind": "music", "file": "nothere.mp3",
        "timeline_start_s": 0.0, "duration_s": 2.0,
    })
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=bad3)
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_references"

    # rev 2 save
    doc["tracks"][0]["clips"][0]["duration_s"] = 8.0
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=doc)
    assert r.status_code == 200 and r.json()["revision"] == 2

    # undo -> revision 1, redo -> 2
    r = client.post(f"/api/projects/{pid}/edit-plan/undo?aspect=9:16")
    assert r.status_code == 200, r.text
    assert r.json()["revision"] == 1
    assert abs(r.json()["doc"]["tracks"][0]["clips"][0]["duration_s"] - 20.0) < 0.5
    r = client.post(f"/api/projects/{pid}/edit-plan/redo?aspect=9:16")
    assert r.status_code == 200 and r.json()["revision"] == 2
    r = client.post(f"/api/projects/{pid}/edit-plan/redo?aspect=9:16")
    assert r.status_code == 409 and r.json()["error"]["code"] == "nothing_to_redo"

    # save after undo truncates redo history -> new revision 2
    client.post(f"/api/projects/{pid}/edit-plan/undo?aspect=9:16")
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=doc)
    assert r.status_code == 200 and r.json()["revision"] == 2 and r.json()["max_revision"] == 2

    revs = client.get(f"/api/projects/{pid}/edit-plan/revisions?aspect=9:16").json()["revisions"]
    assert {r["revision"] for r in revs if r["aspect"] == "9:16"} == {1, 2}

    # explicit copy to 16:9
    r = client.post(f"/api/projects/{pid}/edit-plan/copy", json={"from": "9:16", "to": "16:9"})
    assert r.status_code == 200, r.text
    assert r.json()["aspect"] == "16:9" and r.json()["doc"]["width"] == 1920
    assert r.json()["doc"]["tracks"][0]["clips"][0]["duration_s"] == 8.0


def test_ops_engine_core_operations():
    assets = {"A": {"duration_s": 30.0, "has_audio": True, "name": "A.mp4"}}
    music = {"song.mp3": 40.0}
    doc = default_plan("9:16", [{"asset_id": "A", "name": "A.mp4", "duration_s": 30.0, "has_audio": True}])
    doc = PlanDoc.model_validate(doc.model_dump())
    v1 = next(t for t in doc.tracks if t.kind == "video")
    base_clip = v1.clips[0]

    ops = [
        {"op": "add_clip", "asset_id": "A", "in_s": 2.0, "duration_s": 4.0, "timeline_start_s": 31.0},
        {"op": "trim_clip", "clip_id": base_clip.id, "in_s": 1.0, "duration_s": 5.0},
        {"op": "split_clip", "clip_id": base_clip.id, "at_s": 2.0},
        {"op": "add_title", "text": "Hello Baguio", "timeline_start_s": 0.5, "duration_s": 2.0},
        {"op": "set_music", "file": "song.mp3", "timeline_start_s": 0.0, "duration_s": 8.0},
        {"op": "set_track", "track_kind": "audio_music", "duck": True, "volume": 0.7},
        {"op": "set_framing", "mode": "fill", "zoom": 1.2},
        {"op": "bogus_op", "x": 1},
        {"op": "delete_clip", "clip_id": "missing"},
    ]
    new_doc, applied, warnings = apply_operations(doc, ops, asset_info=assets, music_info=music)
    assert len(applied) == 7 and len(warnings) == 2
    v1n = next(t for t in new_doc.tracks if t.kind == "video")
    # trim to 5s then split at 2.0 -> 2.0 + 3.0; plus added clip at 31.0..35.0
    durations = sorted(round(c.duration_s, 2) for c in v1n.clips)
    assert durations == [2.0, 3.0, 4.0]
    # duration = maximum end (35.0), not sum
    assert abs(timeline_duration(new_doc) - 35.0) < 0.01
    title = next(t for t in new_doc.tracks if t.kind == "title")
    assert title.clips[0].text == "Hello Baguio"
    m1 = next(t for t in new_doc.tracks if t.kind == "audio_music")
    assert m1.clips[0].file == "song.mp3" and m1.duck and m1.volume == 0.7
    assert new_doc.framing.zoom == 1.2

    # duplicate + add_effect + set_transition + delete via ops
    target = v1n.clips[0].id
    ops2 = [
        {"op": "duplicate_clip", "clip_id": target, "timeline_start_s": 40.0},
        {"op": "add_effect", "clip_id": target, "type": "brightness", "value": 0.1},
        {"op": "set_transition", "clip_id": target, "edge": "out", "type": "fade", "duration_s": 0.3},
        {"op": "delete_clip", "clip_id": target},
    ]
    doc2, applied2, warnings2 = apply_operations(new_doc, ops2, asset_info=assets, music_info=music)
    # duplicate then delete: clip removed from original but duplicate stays; effect/transition applied before delete
    assert len(applied2) == 4 and not warnings2
    assert all(c.id != target for t in doc2.tracks for c in t.clips)
    assert any(c.id != target for c in next(t for t in doc2.tracks if t.kind == "video").clips)


def _custom_plan(doc, asset_id, music_file):
    data = json.loads(json.dumps(doc))
    for t in data["tracks"]:
        t["clips"] = []
    v1 = next(t for t in data["tracks"] if t["kind"] == "video")
    v2 = next(t for t in data["tracks"] if t["kind"] == "overlay")
    t1 = next(t for t in data["tracks"] if t["kind"] == "title")
    a1 = next(t for t in data["tracks"] if t["kind"] == "audio_camera")
    m1 = next(t for t in data["tracks"] if t["kind"] == "audio_music")
    v1["clips"] = [
        {"id": "clp_a", "kind": "media", "asset_id": asset_id, "name": "fixture.mp4",
         "timeline_start_s": 0.0, "duration_s": 2.0, "in_s": 0.0, "link_group": "lg1",
         "transition_out": {"type": "fade", "duration_s": 0.3},
         "effects": [{"id": "fx1", "type": "brightness", "params": {"value": 0.05}}]},
        {"id": "clp_b", "kind": "media", "asset_id": asset_id, "name": "fixture.mp4",
         "timeline_start_s": 2.5, "duration_s": 2.0, "in_s": 3.0, "link_group": "lg2",
         "transition_in": {"type": "fade", "duration_s": 0.25}},
    ]
    v2["clips"] = [
        {"id": "clp_o", "kind": "media", "asset_id": asset_id, "name": "fixture.mp4",
         "timeline_start_s": 0.5, "duration_s": 1.0, "in_s": 5.0,
         "transform": {"x": 0.2, "y": 0.1, "scale": 0.5}},
    ]
    t1["clips"] = [
        {"id": "clp_t", "kind": "title", "text": "Test Title",
         "timeline_start_s": 0.2, "duration_s": 1.5, "fade_in_s": 0.1},
    ]
    a1["clips"] = [
        {"id": "clp_aa", "kind": "audio", "asset_id": asset_id, "in_s": 0.0,
         "timeline_start_s": 0.0, "duration_s": 2.0, "link_group": "lg1"},
        {"id": "clp_ab", "kind": "audio", "asset_id": asset_id, "in_s": 3.0,
         "timeline_start_s": 2.5, "duration_s": 2.0, "link_group": "lg2"},
    ]
    m1["duck"] = True
    m1["clips"] = [
        {"id": "clp_m", "kind": "music", "file": music_file,
         "timeline_start_s": 0.0, "duration_s": 2.0, "in_s": 0.0, "volume": 0.8,
         "fade_out_s": 0.3},
    ]
    return data


def test_timeline_render_e2e_both_aspects(client, fixture_clip):
    p, asset = _project_with_clip(client, fixture_clip, "Timeline Render")
    pid = p["id"]
    r = client.post(
        f"/api/projects/{pid}/media/music",
        files={"file": ("track.wav", _wav_bytes(), "audio/wav")},
    )
    assert r.status_code == 201, r.text
    music_file = r.json()["filename"]

    doc = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()["doc"]
    plan = _custom_plan(doc, asset["id"], music_file)
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=plan)
    assert r.status_code == 200, r.text
    rev = r.json()["revision"]

    r = client.post(f"/api/projects/{pid}/jobs", json={"job_type": "timeline", "options": {}})
    assert r.status_code == 202, r.text
    job = poll_job(client, r.json()["id"], timeout_s=420)
    assert job["status"] == "succeeded", json.dumps(job)[:3000]
    assert [s["name"] for s in job["stages"]] == ["prepare", "render", "validate"]

    arts = client.get(f"/api/projects/{pid}/artifacts").json()["artifacts"]
    final = next(a for a in arts if a["type"] == "final_video")
    final_path = final["path"].replace("\\", "/")
    assert final_path.endswith("FINAL/Vertical_9x16.mp4"), final_path
    assert any(a["type"] == "master_mix" for a in arts)
    info = renderer.ffprobe_info(__import__("pathlib").Path(final["path"]))
    assert abs(info["duration_s"] - 4.5) < 0.45, info
    assert (info["width"], info["height"]) == (1080, 1920)

    # copy plan to 16:9 and render -> 1920x1080 (must not overwrite the 9:16 final)
    r = client.post(f"/api/projects/{pid}/edit-plan/copy", json={"from": "9:16", "to": "16:9"})
    assert r.status_code == 200, r.text
    r = client.post(f"/api/projects/{pid}/jobs", json={"job_type": "timeline", "options": {}})
    assert r.status_code == 202, r.text
    job2 = poll_job(client, r.json()["id"], timeout_s=420)
    assert job2["status"] == "succeeded", json.dumps(job2)[:3000]
    arts2 = client.get(f"/api/projects/{pid}/artifacts").json()["artifacts"]
    finals2 = [a for a in arts2 if a["type"] == "final_video"]
    latest = max(finals2, key=lambda a: a["created_at"])
    assert latest["path"].replace("\\", "/").endswith("FINAL/Landscape_16x9.mp4")
    info2 = renderer.ffprobe_info(__import__("pathlib").Path(latest["path"]))
    assert (info2["width"], info2["height"]) == (1920, 1080), info2
    assert abs(info2["duration_s"] - 4.5) < 0.45, info2
    assert __import__("pathlib").Path(final["path"]).is_file(), "9:16 final must remain alongside 16:9"
    assert rev == 2


def test_timeline_render_refuses_empty_plan(client):
    r = client.post("/api/projects", json={"name": "Empty Timeline"})
    p = r.json()
    r = client.post(f"/api/projects/{p['id']}/jobs", json={"job_type": "timeline", "options": {}})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "timeline_unavailable"


def _trim_all_clips(doc: dict, duration_s: float) -> dict:
    data = json.loads(json.dumps(doc))
    for t in data["tracks"]:
        for c in t["clips"]:
            c["duration_s"] = duration_s
    return data


def test_timeline_job_explicit_aspect_overrides_active_version(client, fixture_clip):
    p, _asset = _project_with_clip(client, fixture_clip, "Timeline Aspect")
    pid = p["id"]

    doc916 = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()["doc"]
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=9:16", json=_trim_all_clips(doc916, 4.0))
    assert r.status_code == 200, r.text
    assert r.json()["revision"] == 2

    doc169 = client.get(f"/api/projects/{pid}/edit-plan?aspect=16:9").json()["doc"]
    r = client.put(f"/api/projects/{pid}/edit-plan?aspect=16:9", json=_trim_all_clips(doc169, 6.0))
    assert r.status_code == 200, r.text
    # the last save made 16:9 the active version for legacy renders
    r = client.post(
        f"/api/projects/{pid}/jobs",
        json={"job_type": "timeline", "options": {"platform": "instagram_reels", "aspect": "9:16"}},
    )
    assert r.status_code == 202, r.text
    job = poll_job(client, r.json()["id"], timeout_s=300)
    assert job["status"] == "succeeded", json.dumps(job)[:2500]

    r = client.get(f"/api/projects/{pid}/artifacts")
    finals = [a for a in r.json()["artifacts"] if a["type"] == "final_video"]
    assert finals
    latest = max(finals, key=lambda a: a["created_at"])
    info = renderer.ffprobe_info(Path(latest["path"]))
    assert (info["width"], info["height"]) == (1080, 1920), info
    assert abs(info["duration_s"] - 4.0) < 0.35, info

    r = client.post(
        f"/api/projects/{pid}/jobs",
        json={"job_type": "timeline", "options": {"platform": "instagram_reels", "aspect": "4:3"}},
    )
    assert r.status_code == 422
