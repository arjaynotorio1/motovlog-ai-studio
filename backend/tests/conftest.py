import os
import subprocess
import uuid
from pathlib import Path

import pytest

_EXISTING_RUN = os.environ.get("STUDIO_PYTEST_RUN_ROOT", "").strip()
if _EXISTING_RUN:
    _TMP_ROOT = Path(_EXISTING_RUN)
    _TMP_ROOT.mkdir(parents=True, exist_ok=True)
else:
    _TMP_ROOT = Path(__file__).resolve().parent.parent / "data" / "test-run" / uuid.uuid4().hex[:8]
    _TMP_ROOT.mkdir(parents=True, exist_ok=True)
    os.environ["STUDIO_PYTEST_RUN_ROOT"] = str(_TMP_ROOT)

os.environ["STUDIO_DATA_DIR"] = str(_TMP_ROOT / "data")
os.environ["STUDIO_PROJECTS_ROOT"] = str(_TMP_ROOT / "projects")
os.environ.setdefault("STUDIO_ALLOW_TEST_HOST", "1")

from fastapi.testclient import TestClient  # noqa: E402

from app.config import settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Base, Project, Job  # noqa: E402
from app.db import engine  # noqa: E402

Base.metadata.create_all(engine)


def upload_fixture(client, project_id: str, fixture_clip: Path, name: str | None = None):
    """Browser-upload path: stores a project-local copy (optional alternative)."""
    return client.post(
        f"/api/projects/{project_id}/media/upload",
        files={"file": (name or fixture_clip.name, fixture_clip.read_bytes(), "video/mp4")},
    )


@pytest.fixture(scope="session")
def fixture_clip() -> Path:
    path = _TMP_ROOT / "fixture-clip.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=20",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=20",
            "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest",
            str(path),
        ],
        check=True,
        timeout=180,
    )
    assert path.is_file() and path.stat().st_size > 0
    return path


@pytest.fixture(scope="session")
def fake_provider():
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    state = {"openai_hits": 0, "anthropic_hits": 0, "vision_hits": 0}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, status: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length) or b"{}")
            if self.path.endswith("/chat/completions"):
                state["openai_hits"] += 1
                auth = self.headers.get("Authorization") or ""
                if auth != "Bearer good-key-123456":
                    self._send(401, {"error": {"message": "invalid api key", "code": "AUTH_ERROR"}})
                    return
                model = body.get("model")
                if model == "bogus-model":
                    self._send(400, {"error": {"message": "model not found"}})
                    return
                if model == "chat-model":
                    msgs = body.get("messages") or []
                    user_msgs = [(i, str(m.get("content") or "")) for i, m in enumerate(msgs) if m.get("role") == "user"]
                    dir_idx = None
                    user_text = ""
                    for i, content in reversed(user_msgs):
                        if "STEPS:" in content or "PLAN:" in content or "BAD:" in content or "REPAIR:" in content:
                            dir_idx = i
                            user_text = content
                            break
                    if dir_idx is None and user_msgs:
                        user_text = user_msgs[-1][1]
                    if "REPAIR:" in user_text:
                        rest = user_text.split("REPAIR:", 1)[1]
                        bad, _, good = rest.partition("|||")
                        corrective = any(
                            m.get("role") == "user" and "not valid JSON" in str(m.get("content") or "")
                            for m in msgs[(dir_idx or 0) + 1:]
                        )
                        reply = good.strip() if (corrective and good.strip()) else bad.strip()
                    elif "STEPS:" in user_text:
                        steps = [s.strip() for s in user_text.split("STEPS:", 1)[1].split("|||") if s.strip()]
                        tool_results = sum(
                            1
                            for m in msgs[(dir_idx or 0) + 1:]
                            if m.get("role") == "user" and str(m.get("content") or "").startswith("TOOL RESULT")
                        )
                        reply = steps[min(tool_results, len(steps) - 1)] if steps else "{}"
                    elif "PLAN:" in user_text:
                        reply = user_text.split("PLAN:", 1)[1].split("|||", 1)[0].strip()
                    elif "BAD:" in user_text:
                        reply = user_text.split("BAD:", 1)[1].split("|||", 1)[0].strip()
                    elif "caption" in user_text.lower():
                        reply = json.dumps({
                            "title": "Night Ride Through the City",
                            "description": "Full send through empty streets after midnight.",
                            "hashtags": ["#motovlog", "#night Ride!", "#streetriding", "#NightRide"],
                        })
                    else:
                        reply = json.dumps({
                            "reply": "I can cut a reel for you.",
                            "question": None,
                            "action": {"type": "none"},
                        })
                    self._send(200, {
                        "id": "chatcmpl-test",
                        "choices": [{"message": {"role": "assistant", "content": reply}}],
                    })
                    return
                if model == "vision-model":
                    has_image = False
                    for m in body.get("messages") or []:
                        content = m.get("content")
                        if isinstance(content, list) and any(
                            isinstance(part, dict) and part.get("type") == "image_url" for part in content
                        ):
                            has_image = True
                    if not has_image:
                        self._send(400, {"error": {"message": "vision model requires image_url parts"}})
                        return
                    state["vision_hits"] += 1
                    self._send(200, {
                        "id": "chatcmpl-vision",
                        "choices": [{"message": {"role": "assistant", "content": json.dumps({
                            "summary": "A rider on a street at dusk; road markings and streetlights are visible.",
                            "scenes": [{"start_s": 0, "end_s": 4, "description": "Street ahead, rider in frame."}],
                        })}}],
                    })
                    return
                if model == "caption-bad":
                    self._send(200, {
                        "id": "chatcmpl-bad",
                        "choices": [{"message": {"role": "assistant", "content": "definitely not json"}}],
                    })
                    return
                self._send(200, {
                    "id": "chatcmpl-test",
                    "choices": [{"message": {"role": "assistant", "content": "ok"}}],
                })
            elif self.path.endswith("/v1/messages") or self.path.endswith("/messages"):
                state["anthropic_hits"] += 1
                if self.headers.get("x-api-key") != "good-key-123456":
                    self._send(401, {"error": {"message": "invalid x-api-key"}})
                    return
                self._send(200, {
                    "id": "msg_test",
                    "content": [{"type": "text", "text": "ok"}],
                })
            else:
                self._send(404, {"error": {"message": "not found"}})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}", state
    server.shutdown()


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def db_session():
    with SessionLocal() as db:
        yield db


@pytest.fixture()
def project_row(db_session):
    settings.projects_root.mkdir(parents=True, exist_ok=True)
    root = settings.projects_root / "unit-proj"
    root.mkdir(parents=True, exist_ok=True)
    project = Project(
        name="Unit Proj", slug="unit-proj", status="ready",
        platform="instagram_reels", duration_s=10.0, root_path=str(root),
    )
    db_session.add(project)
    db_session.commit()
    db_session.refresh(project)
    yield project


def poll_job(client: TestClient, job_id: str, timeout_s: float = 420.0) -> dict:
    import time
    deadline = time.monotonic() + timeout_s
    terminal = {"succeeded", "failed", "cancelled"}
    while time.monotonic() < deadline:
        r = client.get(f"/api/jobs/{job_id}")
        assert r.status_code == 200, r.text
        body = r.json()
        if body["status"] in terminal:
            return body
        time.sleep(1.0)
    raise TimeoutError(f"job {job_id} did not finish in {timeout_s}s")


def pytest_sessionfinish(session, exitstatus):
    """Remove disposable test-run session dirs unless diagnostics were requested."""
    import os as _os
    import shutil as _shutil
    if _os.getenv("STUDIO_KEEP_TEST_RUN", "") == "1":
        return
    base = (Path(__file__).resolve().parent.parent / "data" / "test-run").resolve()
    try:
        target = _TMP_ROOT.resolve()
        target.relative_to(base)
    except (OSError, ValueError):
        return
    try:
        from app.db import engine as _engine
        _engine.dispose()
    except Exception:
        pass
    _shutil.rmtree(target, ignore_errors=True)
