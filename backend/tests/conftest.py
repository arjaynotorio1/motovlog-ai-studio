import os
import subprocess
import uuid
from pathlib import Path

import pytest

_TMP_ROOT = Path(__file__).resolve().parent.parent / "data" / "test-run" / uuid.uuid4().hex[:8]
_TMP_ROOT.mkdir(parents=True, exist_ok=True)

os.environ["STUDIO_DATA_DIR"] = str(_TMP_ROOT / "data")
os.environ["STUDIO_PROJECTS_ROOT"] = str(_TMP_ROOT / "projects")

from fastapi.testclient import TestClient  # noqa: E402

from app.config import settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Base, Project, Job  # noqa: E402
from app.db import engine  # noqa: E402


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
