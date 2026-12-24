import io
import json
import math
import struct
import uuid
import wave

from app.providers import secrets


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


def _enable_provider(client, base_url, monkeypatch, model="chat-model"):
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioDirectorTest")
    r = client.put(
        "/api/settings/providers/zai_glm",
        json={"base_url": base_url, "model": model, "enabled": True, "api_key": "good-key-123456"},
    )
    assert r.status_code == 200, r.text


def _setup_project(client, fixture_clip):
    r = client.post("/api/projects", json={"name": f"Director {uuid.uuid4().hex[:6]}", "duration_s": 10})
    assert r.status_code == 201, r.text
    project = r.json()
    r = client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201, r.text
    return project["id"], r.json()


def _chat(client, pid, plan: dict) -> dict:
    r = client.post(f"/api/projects/{pid}/chat", json={"message": "PLAN: " + json.dumps(plan)})
    assert r.status_code == 200, r.text
    return r.json()


def test_analysis_with_vision_provider(client, fixture_clip, fake_provider, monkeypatch):
    base, state = fake_provider
    _enable_provider(client, base, monkeypatch, model="vision-model")
    pid, asset = _setup_project(client, fixture_clip)
    before = state["vision_hits"]

    from tests.conftest import poll_job
    r = client.get(f"/api/projects/{pid}/media/{asset['id']}/analysis")
    assert r.status_code == 200, r.text
    pending = r.json()
    assert pending["analysis_pending"] is True and pending["job_id"], pending
    job = poll_job(client, pending["job_id"], timeout_s=300)
    assert job["status"] == "succeeded", job
    r = client.get(f"/api/projects/{pid}/media/{asset['id']}/analysis")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "ready"
    assert body["vision"]["used"] is True, body
    assert "rider" in body["vision"]["summary"].lower()
    assert body["vision"]["scenes"]
    assert body["keyframes"] and all("url" in k for k in body["keyframes"])
    assert body["has_contact_sheet"] is True
    assert state["vision_hits"] == before + 1

    r = client.get(f"/api/projects/{pid}/media/{asset['id']}/contact")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("image/jpeg")

    r = client.get(f"/api/projects/{pid}/media/{asset['id']}/analysis")
    assert r.status_code == 200
    assert r.json()["status"] == "ready"
    assert state["vision_hits"] == before + 1

    r = client.post(f"/api/projects/{pid}/media/{asset['id']}/analysis")
    assert r.status_code == 200, r.text
    assert r.json()["job_id"]
    job2 = poll_job(client, r.json()["job_id"], timeout_s=300)
    assert job2["status"] == "succeeded", job2
    assert state["vision_hits"] == before + 2


def test_chat_edit_timeline_applies_autonomously_and_undo(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable_provider(client, base, monkeypatch, model="chat-model")
    pid, _asset = _setup_project(client, fixture_clip)
    doc = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()["doc"]
    v1 = next(t for t in doc["tracks"] if t["kind"] == "video")
    clip_id = v1["clips"][0]["id"]

    plan = {
        "reply": "Trimmed the clip, added a title and a slight zoom.",
        "question": None,
        "action": {
            "type": "edit_timeline",
            "operations": [
                {"op": "trim_clip", "clip_id": clip_id, "in_s": 1.0, "duration_s": 6.0},
                {"op": "move_clip", "clip_id": clip_id, "timeline_start_s": 0.0},
                {"op": "add_title", "text": "Night Ride", "timeline_start_s": 0.5, "duration_s": 3.0},
                {"op": "set_framing", "mode": "fill", "zoom": 1.2},
            ],
        },
    }
    msg = _chat(client, pid, plan)
    assert msg["status"] == "executed", msg
    assert len(msg["actions"]) == 1
    applied = msg["actions"][0]
    assert applied["type"] == "edit_timeline" and applied["applied"] is True
    assert applied["revision"] == 2
    assert len(applied["operations"]) == 4

    body = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()
    assert body["cursor"] == 2
    doc2 = body["doc"]
    v1b = next(t for t in doc2["tracks"] if t["kind"] == "video")
    assert v1b["clips"][0]["duration_s"] == 6.0
    assert v1b["clips"][0]["in_s"] == 1.0
    a1b = next(t for t in doc2["tracks"] if t["kind"] == "audio_camera")
    assert a1b["clips"][0]["duration_s"] == 6.0
    t_trk = next(t for t in doc2["tracks"] if t["kind"] == "title")
    assert any(c["text"] == "Night Ride" for c in t_trk["clips"])
    assert doc2["framing"]["zoom"] == 1.2

    r = client.post(f"/api/chat/messages/{msg['id']}/execute")
    assert r.status_code == 409

    r = client.post(f"/api/projects/{pid}/edit-plan/undo?aspect=9:16")
    assert r.status_code == 200, r.text
    assert r.json()["revision"] == 1
    v1c = next(t for t in r.json()["doc"]["tracks"] if t["kind"] == "video")
    assert v1c["clips"][0]["duration_s"] == 20.0
    r = client.post(f"/api/projects/{pid}/edit-plan/redo?aspect=9:16")
    assert r.status_code == 200 and r.json()["revision"] == 2

    hist = client.get(f"/api/projects/{pid}/chat").json()["messages"]
    ai_msgs = [m for m in hist if m["role"] == "assistant"]
    assert ai_msgs[-1]["status"] == "executed"
    assert ai_msgs[-1]["actions"][0]["revision"] == 2


def test_chat_edit_timeline_invalid_ops_warn_and_leave_timeline_unchanged(
    client, fixture_clip, fake_provider, monkeypatch
):
    base, _ = fake_provider
    _enable_provider(client, base, monkeypatch, model="chat-model")
    pid, _asset = _setup_project(client, fixture_clip)

    plan = {
        "reply": "Done.",
        "question": None,
        "action": {
            "type": "edit_timeline",
            "operations": [
                {"op": "delete_clip", "clip_id": "missing-clip"},
                {"op": "fly_to_moon"},
            ],
        },
    }
    msg = _chat(client, pid, plan)
    assert msg["status"] == "none", msg
    assert msg["actions"] == []
    assert msg["warnings"]

    head = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()
    assert head["cursor"] == 1

    hist = client.get(f"/api/projects/{pid}/chat").json()["messages"]
    assert any(m["role"] == "assistant" and m["warnings"] for m in hist)


def test_music_file_by_filename_in_chat_and_jobs(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable_provider(client, base, monkeypatch, model="chat-model")
    pid, _asset = _setup_project(client, fixture_clip)

    r = client.post(
        f"/api/projects/{pid}/media/music",
        files={"file": ("night track.wav", _wav_bytes(), "audio/wav")},
    )
    assert r.status_code == 201, r.text
    filename = r.json()["filename"]
    assert filename.endswith(".wav") and "/" not in filename

    plan = {
        "reply": "Added the music track under the edit.",
        "question": None,
        "action": {
            "type": "edit_timeline",
            "operations": [
                {"op": "set_music", "file": filename, "timeline_start_s": 0.0, "duration_s": 5.0, "volume": 0.6},
            ],
        },
    }
    msg = _chat(client, pid, plan)
    assert msg["status"] == "executed", msg
    assert any("Add music" in op for op in msg["actions"][0]["operations"])

    doc = client.get(f"/api/projects/{pid}/edit-plan?aspect=9:16").json()["doc"]
    m_trk = next(t for t in doc["tracks"] if t["kind"] == "audio_music")
    assert len(m_trk["clips"]) == 1 and m_trk["clips"][0]["file"] == filename

    r = client.post(
        f"/api/projects/{pid}/jobs",
        json={"job_type": "fast_reel", "options": {
            "duration_s": 6, "pace": "fast", "music_mode": "licensed",
            "music_file": "does-not-exist.mp3",
        }},
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "music_missing"

    r = client.post(
        f"/api/projects/{pid}/jobs",
        json={"job_type": "fast_reel", "options": {
            "duration_s": 6, "pace": "fast", "music_mode": "licensed",
            "music_file": "../escape.mp3",
        }},
    )
    assert r.status_code == 422
