"""Cached media derivatives (thumbnails, waveforms, preview proxies).

Everything here is derived from the real media files with ffmpeg/numpy and
cached outside the project so the suite's INPUT/REFERENCES stay untouched.
"""
from __future__ import annotations

import hashlib
import json
import os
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


def _configured_cache_root() -> Path:
    try:
        p = DATA_DIR / "app_settings.json"
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8")) or {}
            raw = str((data.get("storage") or {}).get("cache_dir") or "").strip()
            if raw:
                cand = Path(raw).expanduser()
                if cand.is_absolute():
                    return cand
    except (OSError, json.JSONDecodeError, ValueError):
        pass
    return CACHE_ROOT


def _apply_cache_root() -> None:
    global CACHE_ROOT, THUMB_DIR, WAVE_DIR, PROXY_DIR, ANALYSIS_DIR
    root = _configured_cache_root()
    CACHE_ROOT = root
    THUMB_DIR = root / "thumbs"
    WAVE_DIR = root / "waveforms"
    PROXY_DIR = root / "proxies"
    ANALYSIS_DIR = root / "analysis"


def refresh_cache_root() -> Path:
    _apply_cache_root()
    return CACHE_ROOT

_guard = threading.Lock()
_locks: dict[str, threading.Lock] = {}
_semaphores: dict[str, threading.Semaphore] = {}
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


def _semaphore(name: str, limit: int) -> threading.Semaphore:
    with _guard:
        sem = _semaphores.get(name)
        if sem is None:
            sem = threading.Semaphore(max(1, limit))
            _semaphores[name] = sem
        return sem


def _stamp(path: Path) -> str:
    st = path.stat()
    return f"{st.st_size}-{int(st.st_mtime)}"


def source_key(path: Path) -> str:
    """Stable key for a source file location (case-insensitive on Windows).

    Cache entries are keyed by location + file stamp + processing settings, so
    multiple projects referencing the same original share derivatives and a
    moved/replaced file gets fresh derivatives.
    """
    resolved = str(path.resolve()) if path.exists() else str(path.absolute())
    norm = os.path.normcase(resolved)
    return hashlib.sha1(norm.encode("utf-8")).hexdigest()[:20]


def _key(path: Path, settings: str) -> str:
    return f"{source_key(path)}-{_stamp(path)}-{settings}"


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


THUMB_SETTINGS = "w480-q4-v1"
WAVE_SETTINGS = "sr8000-b600-v1"
PROXY_SETTINGS = "h480-fps30-x264u-crf28-v2"


def _proxy_settings() -> str:
    return f"h{_perf_height()}-fps30-x264u-crf28-v2-{_perf_encoder()}"


def thumb_file(asset_id: str, path: Path, t: float) -> Path:
    refresh_cache_root()
    key = _key(path, THUMB_SETTINGS)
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
    refresh_cache_root()
    key = _key(path, WAVE_SETTINGS)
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
    refresh_cache_root()
    key = _key(path, _proxy_settings())
    return _ensure_dir(PROXY_DIR) / f"{key}.mp4"


_PROXY_STATE: dict[str, dict] = {}
_PROXY_JOBS: set[str] = set()
_PROXY_PROCS: dict[str, subprocess.Popen] = {}
_CANCELLED: set[str] = set()
_SAFE_PIX_FMTS = {"yuv420p", "yuvj420p", "nv12"}


def _app_settings() -> dict:
    try:
        p = DATA_DIR / "app_settings.json"
        if p.is_file():
            return json.loads(p.read_text(encoding="utf-8")) or {}
    except (OSError, json.JSONDecodeError):
        pass
    return {}


def _perf_height() -> int:
    try:
        h = int(((_app_settings().get("performance") or {}).get("proxy_height") or 480))
        return max(240, min(1080, h))
    except (TypeError, ValueError):
        return 480


def _perf_encoder() -> str:
    return str(((_app_settings().get("performance") or {}).get("encoder") or "auto")).lower()


def _proxy_policy() -> str:
    return str(((_app_settings().get("storage") or {}).get("proxy_policy") or "auto")).lower()


def needs_browser_proxy(entry: dict | None) -> bool:
    """True when Chromium cannot reliably decode this source directly.

    HEVC and 10-bit H.264 play audio but stay black in Chromium under many
    Windows setups, so those need a one-time H.264 proxy before previewing.
    """
    if not isinstance(entry, dict):
        return False
    policy = _proxy_policy()
    if policy == "never":
        return False
    if policy == "always" and entry.get("width"):
        return True
    vcodec = str(entry.get("vcodec") or "").strip().lower()
    if not vcodec:
        return False
    if vcodec in ("h264", "avc1"):
        pix = str(entry.get("pix_fmt") or "").strip().lower()
        return bool(pix) and pix not in _SAFE_PIX_FMTS
    return vcodec not in ("vp8", "vp9", "av1")


def _proxy_set(key: str, *, state: str, progress: int, error: str | None = None) -> None:
    with _guard:
        _PROXY_STATE[key] = {"state": state, "progress": max(0, min(100, int(progress))), "error": error}


def _probe_vcodec(path: Path) -> str:
    try:
        out = subprocess.run(
            [_ffprobe(), "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name",
             "-of", "csv=p=0", str(path)],
            capture_output=True, text=True, timeout=30,
        ).stdout.strip().lower()
        return out
    except (OSError, subprocess.SubprocessError):
        return ""


def _run_proxy_attempt(cmd: list[str], tmp: Path, key: str, duration: float) -> tuple[bool, str]:
    try:
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", errors="replace", bufsize=1,
        )
        _PROXY_PROCS[key] = proc
    except OSError as exc:
        return False, str(exc)
    last_pct = 0
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                try:
                    micros = int(line.split("=", 1)[1])
                except ValueError:
                    continue
                if duration > 0 and micros > 0:
                    pct = min(99, int((micros / 1_000_000.0) / duration * 100))
                    if pct > last_pct:
                        last_pct = pct
                        _proxy_set(key, state="running", progress=pct)
        err = proc.stderr.read() if proc.stderr is not None else ""
        rc = proc.wait()
    except Exception as exc:  # noqa: BLE001
        try:
            proc.kill()
        except OSError:
            pass
        return False, str(exc)
    finally:
        _PROXY_PROCS.pop(key, None)
    if key in _CANCELLED:
        _CANCELLED.discard(key)
        _proxy_set(key, state="cancelled", progress=last_pct, error="cancelled")
        return False, "cancelled"
    if rc != 0:
        return False, (err or f"ffmpeg exited {rc}").strip()[-500:]
    if not tmp.is_file() or tmp.stat().st_size == 0:
        return False, "ffmpeg produced no proxy output"
    return True, ""


def _proxy_commands(path: Path, tmp: Path, codec: str) -> list[list[str]]:
    cmds: list[list[str]] = []
    height = _perf_height()
    enc = _perf_encoder()
    # NVIDIA hardware decode/encode is ~3x faster on long 50fps HEVC clips;
    # it fails fast on machines without it and we fall back to CPU libx264.
    if codec in ("hevc", "h264") and enc in ("auto", "nvenc"):
        decoder = "hevc_cuvid" if codec == "hevc" else "h264_cuvid"
        cmds.append(
            [_ffmpeg(), "-y", "-v", "error", "-progress", "pipe:1", "-nostats",
             "-c:v", decoder, "-i", str(path),
             "-map", "0:v:0", "-map", "0:a:0?",
             "-vf", f"scale=-2:{height},fps=30",
             "-c:v", "h264_nvenc", "-preset", "p1", "-cq", "28",
             "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-b:a", "96k",
             "-movflags", "+faststart", str(tmp)]
        )
    if enc == "nvenc" and not cmds:
        return cmds
    cmds.append(
        [_ffmpeg(), "-y", "-v", "error", "-progress", "pipe:1", "-nostats",
         "-i", str(path),
         "-map", "0:v:0", "-map", "0:a:0?",
         "-vf", f"scale=-2:{height},fps=30",
         "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "96k",
         "-movflags", "+faststart", str(tmp)]
    )
    return cmds


def ensure_proxy(asset_id: str, path: Path) -> Path:
    dest = proxy_file(asset_id, path)
    key = dest.name
    with _lock(f"proxy:{dest}"):
        if dest.is_file() and dest.stat().st_size > 0:
            _proxy_set(key, state="ready", progress=100, error=None)
            return dest
        tmp = dest.with_suffix(".tmp.mp4")
        duration = probe_duration(path)
        codec = _probe_vcodec(path)
        _proxy_set(key, state="running", progress=0, error=None)
        last_err = "proxy generation failed"
        if key in _CANCELLED:
            _CANCELLED.discard(key)
            _proxy_set(key, state="cancelled", progress=0, error="cancelled")
            return dest
        for cmd in _proxy_commands(path, tmp, codec):
            if key in _CANCELLED:
                _CANCELLED.discard(key)
                _proxy_set(key, state="cancelled", progress=0, error="cancelled")
                return dest
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError:
                pass
            _proxy_set(key, state="running", progress=0, error=None)
            ok, err = _run_proxy_attempt(cmd, tmp, key, duration)
            if ok:
                tmp.replace(dest)
                _proxy_set(key, state="ready", progress=100, error=None)
                return dest
            last_err = err or last_err
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        if last_err == "cancelled" or key in _CANCELLED:
            _CANCELLED.discard(key)
            _proxy_set(key, state="cancelled", progress=0, error="cancelled")
            raise RuntimeError("proxy generation cancelled")
        _proxy_set(key, state="failed", progress=0, error=last_err[:300])
        raise RuntimeError(f"proxy generation failed: {last_err[:300]}")


def _proxy_worker(asset_id: str, path: Path) -> None:
    dest = proxy_file(asset_id, path)
    key = dest.name
    try:
        try:
            limit = max(1, min(4, int(((_app_settings().get("performance") or {}).get("max_proxy_jobs") or 1))))
        except (TypeError, ValueError):
            limit = 1
        sem = _semaphore("proxy", limit)
        sem.acquire()
        try:
            if key in _CANCELLED:
                _CANCELLED.discard(key)
                _proxy_set(key, state="cancelled", progress=0, error="cancelled")
            else:
                ensure_proxy(asset_id, path)
        finally:
            sem.release()
    except Exception as exc:  # noqa: BLE001
        with _guard:
            cur = _PROXY_STATE.get(key) or {}
        if cur.get("state") != "cancelled":
            _proxy_set(key, state="failed", progress=0, error=str(exc)[:300])
    finally:
        with _guard:
            _PROXY_JOBS.discard(key)


def cancel_proxy(asset_id: str, path: Path) -> bool:
    dest = proxy_file(asset_id, path)
    key = dest.name
    _CANCELLED.add(key)
    with _guard:
        proc = _PROXY_PROCS.get(key)
        state = (_PROXY_STATE.get(key) or {}).get("state")
    if proc is not None:
        try:
            proc.terminate()
        except OSError:
            try:
                proc.kill()
            except OSError:
                pass
        _proxy_set(key, state="cancelled", progress=0, error="cancelled")
        return True
    if key in _PROXY_JOBS:
        _proxy_set(key, state="cancelled", progress=0, error="cancelled")
        return True
    _CANCELLED.discard(key)
    return state in ("queued", "running")


def warm_derivatives(asset_id: str, path: Path, entry: dict | None = None) -> None:
    """Regenerate thumbnails/waveform/proxy in the background after relink."""
    def work():
        try:
            ensure_thumb(asset_id, path, 1.0)
        except Exception:
            pass
        try:
            ensure_waveform(asset_id, path)
        except Exception:
            pass
        try:
            if needs_browser_proxy(entry):
                start_proxy_async(asset_id, path)
        except Exception:
            pass
    threading.Thread(target=work, daemon=True, name=f"warm-{asset_id[:8]}").start()


def start_proxy_async(asset_id: str, path: Path) -> None:
    refresh_cache_root()
    """Warm the preview proxy in the background without blocking API requests."""
    dest = proxy_file(asset_id, path)
    key = dest.name
    if dest.is_file() and dest.stat().st_size > 0:
        _proxy_set(key, state="ready", progress=100, error=None)
        return
    with _guard:
        existing = _PROXY_STATE.get(key)
        if key in _PROXY_JOBS or (existing and existing.get("state") == "failed"):
            return
        _PROXY_JOBS.add(key)
        _PROXY_STATE[key] = {"state": "queued", "progress": 0, "error": None}
    threading.Thread(target=_proxy_worker, args=(asset_id, path), daemon=True, name=f"proxy-{asset_id[:8]}").start()


def retry_proxy(asset_id: str, path: Path) -> dict:
    dest = proxy_file(asset_id, path)
    key = dest.name
    with _guard:
        _CANCELLED.discard(key)
        _PROXY_STATE.pop(key, None)
        _PROXY_JOBS.discard(key)
    start_proxy_async(asset_id, path)
    return proxy_status(asset_id, path)


def proxy_status(asset_id: str, path: Path) -> dict:
    dest = proxy_file(asset_id, path)
    key = dest.name
    if dest.is_file() and dest.stat().st_size > 0:
        return {"state": "ready", "progress": 100, "error": None}
    with _guard:
        st = _PROXY_STATE.get(key)
        if st:
            return dict(st)
        if key in _PROXY_JOBS:
            return {"state": "queued", "progress": 0, "error": None}
    return {"state": "missing", "progress": 0, "error": None}
