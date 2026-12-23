"""System-level settings, cache management, health diagnostics."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

from fastapi import APIRouter, Depends
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from ..config import DATA_DIR, settings
from ..db import get_db
from ..editor import media_cache
from ..models import Job, ProviderConfig
from ..providers import registry
from ..schemas import AppSettingsUpdate, CacheClearRequest
from .helpers import error

router = APIRouter(prefix="/api", tags=["system"])

APP_SETTINGS_PATH = DATA_DIR / "app_settings.json"

DEFAULT_APP_SETTINGS = {
    "general": {
        "theme": "Dark cinematic",
        "accent": "Purple",
        "autosave": True,
        "startup_behavior": "home",
        "default_projects_root": str(settings.projects_root),
        "confirm_destructive": True,
    },
    "editor": {
        "default_aspect": "9:16",
        "default_fps": 30,
        "preview_quality": "proxy-auto",
        "snapping": True,
        "timeline_zoom": 32,
        "track_height": "normal",
        "title_size_px": 72,
        "title_color": "#ffffff",
    },
    "storage": {
        "proxy_policy": "auto",
        "cache_dir": str(DATA_DIR / "cache"),
    },
    "performance": {
        "encoder": "auto",
        "proxy_height": 480,
        "max_parallel_jobs": 1,
        "max_proxy_jobs": 1,
    },
    "camera": {
        "insv_policy": "reframe-in-insta360-studio",
        "audio_stream": "first",
        "relink_mode": "manual-validate",
    },
    "advanced": {
        "debug_mode": False,
        "feature_flags": {
            "export": True,
            "linked_media": True,
            "sse_progress": True,
            "settings_cache": True,
            "music_link": True,
            "new_aspects": True,
        },
    },
}


def _merge(base: dict, patch: dict) -> dict:
    out = json.loads(json.dumps(base))
    for k, v in (patch or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load_app_settings() -> dict:
    data = DEFAULT_APP_SETTINGS
    try:
        if APP_SETTINGS_PATH.is_file():
            raw = json.loads(APP_SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                data = _merge(DEFAULT_APP_SETTINGS, raw)
    except (OSError, json.JSONDecodeError):
        pass
    return data


def save_app_settings(data: dict) -> dict:
    merged = _merge(DEFAULT_APP_SETTINGS, data or {})
    APP_SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    APP_SETTINGS_PATH.write_text(json.dumps(merged, indent=2), encoding="utf-8")
    try:
        media_cache.refresh_cache_root()
    except Exception:
        pass
    return merged


@router.get("/settings/app")
def get_app_settings():
    return load_app_settings()


@router.put("/settings/app")
def put_app_settings(body: AppSettingsUpdate):
    current = load_app_settings()
    patch = body.model_dump(exclude_unset=True)
    storage = patch.get("storage") if isinstance(patch.get("storage"), dict) else None
    if storage and storage.get("cache_dir"):
        raw = str(storage["cache_dir"]).strip()
        cand = Path(raw).expanduser()
        if not cand.is_absolute():
            raise error(400, "bad_cache_dir", "cache_dir must be an absolute folder path")
        storage["cache_dir"] = str(cand)
    updated = _merge(current, patch)
    return save_app_settings(updated)


def _dir_stats(path: Path) -> tuple[int, int]:
    files = 0
    size = 0
    if path.is_dir():
        for f in path.rglob("*"):
            if f.is_file():
                try:
                    files += 1
                    size += f.stat().st_size
                except OSError:
                    pass
    return files, size


def cache_info() -> dict:
    media_cache.refresh_cache_root()
    cache_root = media_cache.CACHE_ROOT
    entries = {}
    total_size = 0
    total_files = 0
    for name, d in (
        ("thumbs", media_cache.THUMB_DIR),
        ("waveforms", media_cache.WAVE_DIR),
        ("proxies", media_cache.PROXY_DIR),
        ("analysis", media_cache.ANALYSIS_DIR),
    ):
        files, size = _dir_stats(d)
        entries[name] = {"files": files, "size_bytes": size, "path": str(d)}
        total_size += size
        total_files += files
    usage = shutil.disk_usage(cache_root if cache_root.exists() else DATA_DIR)
    return {
        "root": str(cache_root),
        "total_files": total_files,
        "total_size_bytes": total_size,
        "entries": entries,
        "disk_free_bytes": usage.free,
        "disk_total_bytes": usage.total,
    }


@router.get("/cache")
def get_cache_info():
    return cache_info()


@router.post("/cache/clear")
def clear_cache(body: CacheClearRequest | None = None):
    scope = str((body.scope if body is not None else "all") or "all")
    dirs = {
        "all": [media_cache.THUMB_DIR, media_cache.WAVE_DIR, media_cache.PROXY_DIR, media_cache.ANALYSIS_DIR],
        "thumbs": [media_cache.THUMB_DIR],
        "waveforms": [media_cache.WAVE_DIR],
        "proxies": [media_cache.PROXY_DIR],
        "analysis": [media_cache.ANALYSIS_DIR],
    }
    if scope not in dirs:
        raise error(400, "bad_scope", "scope must be all, thumbs, waveforms, proxies or analysis")
    before = cache_info()["total_size_bytes"]
    for d in dirs[scope]:
        if d.is_dir():
            for child in d.iterdir():
                try:
                    if child.is_dir():
                        shutil.rmtree(child, ignore_errors=True)
                    else:
                        child.unlink()
                except OSError:
                    pass
    if scope in ("all", "proxies"):
        media_cache._PROXY_STATE.clear()
    after = cache_info()
    return {"cleared": scope, "freed_bytes": max(0, before - after["total_size_bytes"]), "cache": after}


def gpu_checks() -> dict:
    encoders: list[str] = []
    hwaccels: list[str] = []
    try:
        ff = shutil.which("ffmpeg") or "ffmpeg"
        enc = subprocess.run([ff, "-hide_banner", "-encoders"], capture_output=True, text=True, timeout=20)
        out = enc.stdout or enc.stderr or ""
        encoders = [n for n in ("h264_nvenc", "h264_qsv", "h264_amf", "hevc_cuvid") if n in out]
        hw = subprocess.run([ff, "-hide_banner", "-hwaccels"], capture_output=True, text=True, timeout=20)
        hwaccels = [ln.strip() for ln in (hw.stdout or "").splitlines()[1:] if ln.strip()]
    except (OSError, subprocess.SubprocessError):
        pass
    return {
        "nvenc": "h264_nvenc" in encoders,
        "hardware_encoders": encoders,
        "hwaccels": hwaccels,
        "proxy_pipeline": "nvenc-cuvid+libx264-fallback" if "h264_nvenc" in encoders else "libx264-cpu",
    }


@router.get("/health/diagnostics")
def health_diagnostics(db: Session = Depends(get_db)):
    import json as _json
    from .routes_health import health as health_fn
    h = health_fn(db)
    providers = []
    for d in registry.PROVIDERS.values():
        row = db.get(ProviderConfig, d.id)
        providers.append({
            "id": d.id, "display": d.display, "enabled": bool(row.enabled) if row else False,
            "configured": row is not None, "api_key_set": False,
            "base_url": row.base_url if row else d.default_base_url,
            "model": row.model if row else d.default_model,
            "supports_vision": bool(row.supports_vision) if row is not None and row.supports_vision is not None else bool(getattr(d, "supports_vision", True)),
        })
    try:
        from ..providers import secrets
        for p in providers:
            p["api_key_set"] = secrets.has_secret(p["id"])
    except Exception:
        pass
    failed = db.scalars(
        select(Job).where(Job.status == "failed").order_by(Job.finished_at.desc()).limit(10)
    ).all()
    recent_errors = [
        {"job_id": j.id, "project_id": j.project_id, "job_type": j.job_type,
         "error": j.error_summary, "finished_at": j.finished_at}
        for j in failed
    ]
    alembic_version = None
    try:
        alembic_version = db.execute(text("SELECT version_num FROM alembic_version")).scalar()
    except Exception:
        pass
    return {
        "generated_at": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
        "health": h,
        "gpu": gpu_checks(),
        "providers": providers,
        "recent_errors": recent_errors,
        "cache": cache_info(),
        "alembic_version": alembic_version,
        "app_settings": load_app_settings(),
        "env": {"projects_root": str(settings.projects_root), "data_dir": str(DATA_DIR)},
        "feature_flags": (load_app_settings().get("advanced") or {}).get("feature_flags") or {
            "export": True, "linked_media": True, "sse_progress": True, "settings_cache": True,
        },
        "debug_mode": bool((load_app_settings().get("advanced") or {}).get("debug_mode")),
    }
