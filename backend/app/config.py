import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("STUDIO_DATA_DIR", BASE_DIR / "data"))
LOGS_DIR = Path(os.getenv("STUDIO_LOGS_DIR", DATA_DIR / "logs"))
DB_PATH = Path(os.getenv("STUDIO_DB_PATH", DATA_DIR / "app.db"))
DB_URL = os.getenv("STUDIO_DB_URL", f"sqlite:///{DB_PATH.as_posix()}")

PUBLISH_CONFIG_PATH = DATA_DIR / "publish_config.json"


def _n8n_webhook_url_default() -> str:
    env = os.getenv("STUDIO_N8N_WEBHOOK_URL", "").strip()
    if env:
        return env
    try:
        if PUBLISH_CONFIG_PATH.is_file():
            return str(json.loads(PUBLISH_CONFIG_PATH.read_text(encoding="utf-8")).get("webhook_url", "")).strip()
    except (OSError, ValueError):
        pass
    return ""


def _n8n_webhook_secret_default() -> str:
    env = os.getenv("STUDIO_N8N_WEBHOOK_SECRET", "").strip()
    if env:
        return env
    try:
        from .providers.secrets import SERVICE, _account

        import keyring

        return keyring.get_password(SERVICE, _account("n8n_webhook_secret")) or ""
    except Exception:
        return ""


def _default_suite_root() -> str:
    return "C:/Users/pcuser/Documents/Skills/motovlog-production-suite"


def _default_projects_root() -> str:
    return "E:/Reels"


@dataclass
class Settings:
    suite_root: Path = field(default_factory=lambda: Path(os.getenv("STUDIO_SUITE_ROOT", _default_suite_root())))
    projects_root: Path = field(default_factory=lambda: Path(os.getenv("STUDIO_PROJECTS_ROOT", _default_projects_root())))
    suite_python: str = field(default_factory=lambda: os.getenv("STUDIO_SUITE_PYTHON", sys.executable))
    timeout_short: float = float(os.getenv("STUDIO_TIMEOUT_SHORT", "600"))
    timeout_probe: float = float(os.getenv("STUDIO_TIMEOUT_PROBE", "600"))
    timeout_run: float = float(os.getenv("STUDIO_TIMEOUT_RUN", "3600"))
    cors_origins: list[str] = field(default_factory=lambda: [
        o.strip() for o in os.getenv("STUDIO_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
        if o.strip()
    ])
    n8n_webhook_url: str = field(default_factory=_n8n_webhook_url_default)
    n8n_webhook_secret: str = field(default_factory=_n8n_webhook_secret_default)
    timezone_name: str = field(default_factory=lambda: os.getenv("STUDIO_TIMEZONE", "Asia/Manila"))

    @property
    def base_dir(self) -> Path:
        return BASE_DIR

    @property
    def tools_dir(self) -> Path:
        return self.suite_root / "shared" / "tools"

    @property
    def run_fast_script(self) -> Path:
        return self.tools_dir / "run_fast.py"

    def check(self) -> dict:
        import shutil
        return {
            "suite_tools_found": self.tools_dir.is_dir() and (self.tools_dir / "run_fast.py").is_file(),
            "suite_projects_root_found": self.projects_root.parent.exists(),
            "ffmpeg_found": shutil.which("ffmpeg") is not None,
            "ffprobe_found": shutil.which("ffprobe") is not None,
        }


settings = Settings()
VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".webm"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}
PLATFORMS = {"instagram_reels", "youtube_shorts", "tiktok", "youtube"}
PACES = {"slow", "medium", "fast"}
PRESETS = {"pure", "balanced"}
MUSIC_MODES = {"none", "licensed", "commercial"}
ACTIVE_JOB_STATUSES = {"queued", "running"}
