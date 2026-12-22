import io
import math
import struct
import wave

from app.editor import media_cache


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


def _project_with_clip(client, fixture_clip, name="Media Ext") -> tuple[dict, dict]:
    r = client.post("/api/projects", json={"name": name})
    assert r.status_code == 201, r.text
    p = r.json()
    r = client.post(f"/api/projects/{p['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201, r.text
    return p, r.json()


def test_thumb_stream_waveform_proxy(client, fixture_clip):
    p, asset = _project_with_clip(client, fixture_clip)
    pid, aid = p["id"], asset["id"]

    r = client.get(f"/api/projects/{pid}/media/{aid}/thumb?t=1")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("image/jpeg")
    assert r.content[:2] == b"\xff\xd8"
    cached = media_cache.thumb_file(aid, media_cache.Path(asset["managed_path"]), 1)
    assert cached.is_file()

    r = client.get(f"/api/projects/{pid}/media/{aid}/waveform")
    assert r.status_code == 200, r.text
    data = r.json()
    assert len(data["peaks"]) > 50 and max(data["peaks"]) > 0.1
    assert 19 < data["duration_s"] < 21

    r = client.get(f"/api/projects/{pid}/media/{aid}/stream", headers={"Range": "bytes=0-1023"})
    assert r.status_code == 206
    assert len(r.content) == 1024
    assert r.headers["content-range"].startswith("bytes 0-1023/")
    assert r.headers["content-type"] == "video/mp4"

    r = client.get(f"/api/projects/{pid}/media/{aid}/proxy")
    assert r.status_code == 200, r.text[:300]
    assert r.headers["content-type"] == "video/mp4"
    assert len(r.content) > 1000
    r2 = client.get(f"/api/projects/{pid}/media/{aid}/proxy", headers={"Range": "bytes=0-99"})
    assert r2.status_code == 206 and len(r2.content) == 100


def test_music_list_stream_waveform(client):
    r = client.post("/api/projects", json={"name": "Music Ext"})
    p = r.json()
    wav = _wav_bytes()
    r = client.post(
        f"/api/projects/{p['id']}/media/music",
        files={"file": ("track one.wav", wav, "audio/wav")},
    )
    assert r.status_code == 201, r.text
    name = r.json()["filename"]

    r = client.get(f"/api/projects/{p['id']}/music")
    assert r.status_code == 200
    assert [f["file"] for f in r.json()["files"]] == [name]

    r = client.get(f"/api/projects/{p['id']}/music/{name}/stream", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100

    r = client.get(f"/api/projects/{p['id']}/music/{name}/waveform")
    assert r.status_code == 200
    assert len(r.json()["peaks"]) > 10

    assert client.get(f"/api/projects/{p['id']}/music/notes.txt/stream").status_code == 415
    assert client.get(f"/api/projects/{p['id']}/music/missing.mp3/stream").status_code == 404


def test_media_ext_cross_project_404(client, fixture_clip):
    a, asset = _project_with_clip(client, fixture_clip, "Media Ext A")
    r = client.post("/api/projects", json={"name": "Media Ext B"})
    b = r.json()
    assert client.get(f"/api/projects/{b['id']}/media/{asset['id']}/thumb").status_code == 404
    assert client.get(f"/api/projects/{b['id']}/media/{asset['id']}/stream").status_code == 404
    assert client.get(f"/api/projects/{a['id']}/media/nope/stream").status_code == 404
