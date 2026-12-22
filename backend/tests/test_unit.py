from pathlib import Path

import pytest
from sqlalchemy import select

from app.api.helpers import is_inside, slugify, unique_slug
from app.config import VIDEO_EXTS
from app.models import Job
from app.schemas import JobOptions


def test_publish_config_file_fallback(tmp_path, monkeypatch):
    import json

    from app import config

    marker = tmp_path / "publish_config.json"
    marker.write_text(json.dumps({"webhook_url": "http://127.0.0.1:5678/webhook/motovlog-publish"}), encoding="utf-8")
    monkeypatch.setattr(config, "PUBLISH_CONFIG_PATH", marker)
    monkeypatch.delenv("STUDIO_N8N_WEBHOOK_URL", raising=False)
    assert config.Settings().n8n_webhook_url == "http://127.0.0.1:5678/webhook/motovlog-publish"

    monkeypatch.setenv("STUDIO_N8N_WEBHOOK_URL", "http://env-wins/webhook")
    assert config.Settings().n8n_webhook_url == "http://env-wins/webhook"

    monkeypatch.delenv("STUDIO_N8N_WEBHOOK_URL", raising=False)
    marker.unlink()
    assert config.Settings().n8n_webhook_url == ""


def test_slugify_basic():
    assert slugify("Los Banos Night Ride") == "los-banos-night-ride"


def test_slugify_strips_and_collapses():
    assert slugify("  A  -- WEIRD !! name ??  ") == "a-weird-name"
    assert slugify("!!!") == "project"


def test_unique_slug(tmp_path: Path):
    (tmp_path / "ride").mkdir()
    assert unique_slug("ride", tmp_path) == "ride-2"
    (tmp_path / "ride-2").mkdir()
    assert unique_slug("ride", tmp_path) == "ride-3"


def test_is_inside():
    parent = Path("E:/Reels/proj")
    assert is_inside(Path("E:/Reels/proj/INPUT/x.mp4"), parent)
    assert not is_inside(Path("E:/Reels/other/x.mp4"), parent)
    assert not is_inside(Path("E:/Reels/proj-other/x.mp4"), parent)


def test_video_exts_whitelist():
    assert ".mp4" in VIDEO_EXTS and ".insv" not in VIDEO_EXTS


class TestJobOptions:
    def test_defaults_valid(self):
        opts = JobOptions()
        opts.model_validate_semantic()

    def test_bad_pace(self):
        with pytest.raises(ValueError):
            JobOptions(pace="turbo")

    def test_bad_music_mode(self):
        with pytest.raises(ValueError):
            JobOptions(music_mode="cd")

    def test_music_file_required_for_licensed(self):
        opts = JobOptions(music_mode="licensed")
        with pytest.raises(ValueError):
            opts.model_validate_semantic()

    def test_music_file_forbidden_when_none(self):
        opts = JobOptions(music_mode="none", music_file="x.mp3")
        with pytest.raises(ValueError):
            opts.model_validate_semantic()

    def test_music_file_rejects_paths(self):
        with pytest.raises(ValueError):
            JobOptions(music_mode="licensed", music_file="D:/music/x.mp3")
        with pytest.raises(ValueError):
            JobOptions(music_mode="licensed", music_file="sub/x.mp3")

    def test_only_fit_reframe(self):
        with pytest.raises(ValueError):
            JobOptions(reframe="crop")

    def test_duration_bounds(self):
        with pytest.raises(ValueError):
            JobOptions(duration_s=0)
        with pytest.raises(ValueError):
            JobOptions(duration_s=120)


def test_one_active_job_per_project(db_session, project_row):
    db_session.add(Job(id="j1", project_id=project_row.id, job_type="fast_reel", status="queued", options_json="{}"))
    db_session.commit()
    db_session.add(Job(id="j2", project_id=project_row.id, job_type="fast_reel", status="queued", options_json="{}"))
    try:
        db_session.commit()
        assert False, "expected IntegrityError from partial unique index"
    except Exception:
        db_session.rollback()
    done = db_session.scalar(select(Job).where(Job.id == "j1"))
    done.status = "succeeded"
    db_session.commit()
    db_session.add(Job(id="j3", project_id=project_row.id, job_type="fast_reel", status="queued", options_json="{}"))
    db_session.commit()
    assert db_session.scalar(select(Job).where(Job.id == "j3")) is not None
