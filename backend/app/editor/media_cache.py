"""Cached media derivatives (thumbnails, waveforms, preview proxies).

Everything here is derived from the real media files with ffmpeg/numpy and
cached outside the project so the suite's INPUT/REFERENCES stay untouched.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import threading
from pathlib import Path

import numpy as np

from ..config import DATA_DIR

CACHE_ROOT = DATA_DIR / "cache"
THUMB_DIR = CACHE_ROOT / "thumbs"
WAVE_DIR = CACHE_ROOT / "waveforms"
PROXY_DIR = CACHE_ROOT / "proxies"
ANALYSIS_DIR = CACHE_ROOT / "analysis"

_guard = threading.Lock()
_locks: dict[str, threading.Lock] = {}
WAVE_BUCKETS = 600


def _ffmpeg() -> str:
    return shutil.which("ffmpeg") or "ffmpeg"


def _ffprobe() -> str:
    return shutil.which("ffprobe") or "ffprobe"


def _lock(key: str) -> threading.Lock:
    with _guard:
        lk = _locks.get(key)
        if lk is None:
            lk = threading.Lock()
            _locks[key] = lk
        return lk


def _stamp(path: Path) -> str:
    st = path.stat()
    return f"{st.st_size}-{int(st.st_mtime)}"


def _ensure_dir(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    return p


def probe_duration(path: Path) -> float:
    try:
        out = subprocess.run(
            [_ffprobe(), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
            capture_output=True, text=True, timeout=30,
        ).stdout.strip()
        return float(out) if out else 0.0
    except (ValueError, OSError, subprocess.SubprocessError):
        return 0.0


def thumb_file(asset_id: str, path: Path, t: float) -> Path:
    key = f"{asset_id}-{_stamp(path)}"
    t_ms = int(max(0.0, float(t)) * 1000)
    return _ensure_dir(THUMB_DIR / key) / f"t{t_ms}.jpg"


def ensure_thumb(asset_id: str, path: Path, t: float) -> Path:
    dest = thumb_file(asset_id, path, t)
    with _lock(f"thumb:{dest}"):
        if dest.is_file() and dest.stat().st_size > 0:
            return dest
        for attempt_t in (max(0.0, float(t)), 0.0):
            proc = subprocess.run(
                [_ffmpeg(), "-y", "-v", "error", "-ss", f"{attempt_t:.3f}", "-i", str(path),
                 "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "4", str(dest)],
                capture_output=True, text=True, timeout=120,
            )
            if proc.returncode == 0 and dest.is_file() and dest.stat().st_size > 0:
                return dest
        raise RuntimeError("could not extract a thumbnail frame")
    # unreachable


def waveform_file(asset_id: str, path: Path) -> Path:
    key = f"{asset_id}-{_stamp(path)}"
    return _ensure_dir(WAVE_DIR) / f"{key}.json"


def ensure_waveform(asset_id: str, path: Path) -> dict:
    dest = waveform_file(asset_id, path)
    with _lock(f"wave:{dest}"):
        if dest.is_file():
            try:
                return json.loads(dest.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                pass
        proc = subprocess.run(
            [_ffmpeg(), "-v", "error", "-i", str(path), "-ac", "1", "-ar", "8000", "-f", "s16le", "-"],
            capture_output=True, timeout=300,
        )
        if proc.returncode != 0 or not proc.stdout:
            raise RuntimeError("could not decode audio for waveform")
        samples = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32)
        n = len(samples)
        data = {
            "peaks": [],
            "sample_rate": 8000,
            "duration_s": round(n / 8000, 3),
        }
        if n > 0:
            if n <= WAVE_BUCKETS:
                data["peaks"] = [round(float(abs(v)) / 32768.0, 3) for v in samples]
            else:
                edges = np.linspace(0, n, WAVE_BUCKETS + 1, dtype=int)
                peaks = []
                for i in range(WAVE_BUCKETS):
                    chunk = samples[edges[i]:edges[i + 1]]
                    if len(chunk):
                        peaks.append(round(float(np.max(np.abs(chunk))) / 32768.0, 3))
                data["peaks"] = peaks
        dest.write_text(json.dumps(data), encoding="utf-8")
        return data


def proxy_file(asset_id: str, path: Path) -> Path:
    key = f"{asset_id}-{_stamp(path)}"
    return _ensure_dir(PROXY_DIR) / f"{key}.mp4"


def ensure_proxy(asset_id: str, path: Path) -> Path:
    dest = proxy_file(asset_id, path)
    with _lock(f"proxy:{dest}"):
        if dest.is_file() and dest.stat().st_size > 0:
            return dest
        tmp = dest.with_suffix(".tmp.mp4")
        proc = subprocess.run(
            [_ffmpeg(), "-y", "-v", "error", "-i", str(path),
             "-map", "0:v:0", "-map", "0:a:0?",
             "-vf", "scale=-2:480", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
             "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
             "-movflags", "+faststart", str(tmp)],
            capture_output=True, text=True, timeout=1800,
        )
        if proc.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
            try:
                tmp.unlink()
            except OSError:
                pass
            raise RuntimeError(f"proxy generation failed: {proc.stderr.strip()[:300]}")
        tmp.replace(dest)
        return dest
