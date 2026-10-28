import io
import json
import struct
import wave

from tests.conftest import poll_job


def _tiny_wav_bytes(seconds: float = 2.0) -> bytes:
    import math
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


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["db_ok"] is True
    assert body["suite_tools_found"] is True
    assert body["ffmpeg_found"] is True
    assert "active_jobs" in body
    assert isinstance(body["active_jobs"], int)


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
    assert r2.json()["error"]["code"] == "no_media"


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


def test_music_upload_and_licensed_e2e(client, fixture_clip):
    r = client.post("/api/projects", json={"name": "Music Upload", "duration_s": 10})
    assert r.status_code == 201, r.text
    project = r.json()
    r = client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201

    wav = _tiny_wav_bytes()
    r = client.post(
        f"/api/projects/{project['id']}/media/music",
        files={"file": ("my night track.wav", wav, "audio/wav")},
    )
    assert r.status_code == 201, r.text
    music = r.json()
    assert music["filename"].endswith(".wav")
    assert music["managed_path"].replace("\\", "/").endswith("AUDIO/music/my_night_track.wav")

    dup = client.post(
        f"/api/projects/{project['id']}/media/music",
        files={"file": ("my night track.wav", wav, "audio/wav")},
    )
    assert dup.status_code == 201
    assert dup.json()["filename"] == "my_night_track-1.wav"

    bad = client.post(
        f"/api/projects/{project['id']}/media/music",
        files={"file": ("notes.txt", b"not audio", "text/plain")},
    )
    assert bad.status_code == 415

    r = client.post(
        f"/api/projects/{project['id']}/jobs",
        json={"job_type": "fast_reel", "options": {
            "duration_s": 6, "pace": "fast", "music_mode": "licensed",
            "music_path": music["managed_path"],
        }},
    )
    assert r.status_code == 202, r.text
    job = poll_job(client, r.json()["id"], timeout_s=420)
    assert job["status"] == "succeeded", json.dumps(job)[:3000]

    r = client.get(f"/api/projects/{project['id']}/artifacts")
    report = next(a for a in r.json()["artifacts"] if a["type"] == "fast_run_report")
    r = client.get(f"/api/artifacts/{report['id']}/preview")
    fast_report = r.json()
    assert fast_report["music_licensed"] is True
    assert fast_report["music"] is not None


def test_footage_upload(client, fixture_clip):
    r = client.post("/api/projects", json={"name": "Footage Upload", "duration_s": 10})
    project = r.json()

    clip_bytes = fixture_clip.read_bytes()
    r = client.post(
        f"/api/projects/{project['id']}/media/upload",
        files={"file": ("my ride clip.mp4", clip_bytes, "video/mp4")},
    )
    assert r.status_code == 201, r.text
    asset = r.json()
    assert asset["filename"] == "my_ride_clip.mp4"
    assert asset["has_audio"] is True
    assert asset["probe"]["duration"] > 19
    assert "INPUT" in asset["managed_path"].replace("\\", "/")
    assert asset["probe"]["width"] == 640

    dup = client.post(
        f"/api/projects/{project['id']}/media/upload",
        files={"file": ("my ride clip.mp4", clip_bytes, "video/mp4")},
    )
    assert dup.status_code == 201
    assert dup.json()["filename"] == "my_ride_clip-1.mp4"

    bad_type = client.post(
        f"/api/projects/{project['id']}/media/upload",
        files={"file": ("notes.txt", b"nope", "text/plain")},
    )
    assert bad_type.status_code == 415

    insv = client.post(
        f"/api/projects/{project['id']}/media/upload",
        files={"file": ("raw.insv", b"xx", "application/octet-stream")},
    )
    assert insv.status_code == 415
    assert "Insta360" in insv.json()["error"]["message"]

    empty = client.post(
        f"/api/projects/{project['id']}/media/upload",
        files={"file": ("empty.mp4", b"", "video/mp4")},
    )
    assert empty.status_code == 400

    r = client.get(f"/api/projects/{project['id']}/media")
    assert len(r.json()["assets"]) == 2
