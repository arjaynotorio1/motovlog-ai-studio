"""Direct ffprobe-based metadata for videos referenced in place.

Linked originals can live anywhere (C:, D:, E:, external drives, SD cards), so
we cannot rely on the suite's project-scoped scripts that only scan INPUT/.
The returned dict mirrors the fields the rest of the app already consumes.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

VIDEO_CODECS_LINKED = {".mp4", ".mov", ".m4v", ".mkv", ".webm"}


def _ffprobe() -> str:
    return shutil.which("ffprobe") or "ffprobe"


def _frac(value: object) -> float:
    text = str(value or "0/0")
    try:
        if "/" in text:
            a, b = text.split("/", 1)
            den = float(b)
            return float(a) / den if den else 0.0
        return float(text)
    except (ValueError, ZeroDivisionError):
        return 0.0


def _int_or_none(value: object) -> int | None:
    try:
        return int(float(str(value)))
    except (ValueError, TypeError):
        return None


def probe_video_file(path: Path) -> tuple[dict, list[str]]:
    """Run ffprobe on one file and return (entry, warnings).

    Raises ValueError when the file is not a readable video stream.
    """
    path = Path(path)
    warnings: list[str] = []
    try:
        proc = subprocess.run(
            [
                _ffprobe(), "-v", "error", "-print_format", "json",
                "-show_format", "-show_streams", str(path),
            ],
            capture_output=True, text=True, timeout=120,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError(f"ffprobe failed: {exc}") from exc
    if proc.returncode != 0:
        raise ValueError((proc.stderr or "ffprobe could not read this file").strip()[:400])
    try:
        data = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise ValueError("ffprobe returned invalid JSON") from exc

    streams = data.get("streams") or []
    fmt = data.get("format") or {}
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if video is None:
        raise ValueError("no video stream found")

    duration = 0.0
    for raw in (fmt.get("duration"), video.get("duration"), audio.get("duration") if audio else None):
        try:
            if raw is not None and float(raw) > 0:
                duration = float(raw)
                break
        except (TypeError, ValueError):
            continue

    rotation = 0
    for side in video.get("side_data_list") or []:
        if isinstance(side, dict) and side.get("rotation") is not None:
            try:
                rotation = int(float(side["rotation"]))
            except (TypeError, ValueError):
                pass
    if not rotation and video.get("tags", {}).get("rotate"):
        rotation = _int_or_none(video.get("tags", {}).get("rotate")) or 0

    entry = {
        "path": str(path),
        "name": path.name,
        "duration": round(duration, 3),
        "size_bytes": path.stat().st_size,
        "bitrate": _int_or_none(fmt.get("bit_rate")) or 0,
        "format_name": fmt.get("format_name") or "",
        "has_video": True,
        "width": _int_or_none(video.get("width")) or 0,
        "height": _int_or_none(video.get("height")) or 0,
        "fps": round(_frac(video.get("avg_frame_rate") or video.get("r_frame_rate")), 3),
        "vcodec": (video.get("codec_name") or "").lower(),
        "profile": video.get("profile") or "",
        "pix_fmt": (video.get("pix_fmt") or "").lower(),
        "vbitrate": _int_or_none(video.get("bit_rate")) or 0,
        "nb_frames": _int_or_none(video.get("nb_frames")),
        "rotation": rotation,
        "has_audio": audio is not None,
        "acodec": (audio.get("codec_name") or "").lower() if audio else None,
        "sample_rate": _int_or_none(audio.get("sample_rate")) if audio else None,
        "channels": _int_or_none(audio.get("channels")) if audio else None,
        "abitrate": (_int_or_none(audio.get("bit_rate")) or 0) if audio else 0,
        "aduration": round(float(audio.get("duration") or 0.0), 3) if audio else None,
        "content_crop": None,
    }
    if not entry["has_audio"]:
        warnings.append(
            f"{path.name} has NO AUDIO TRACK. Natural engine sound cannot be recovered later "
            "- check the camera setting before editing."
        )
    if duration < 3.0:
        warnings.append(f"{path.name} is only {duration:.1f}s - too short for the editor to score.")
    if not entry["width"] or not entry["height"]:
        raise ValueError("video stream has no picture dimensions")
    return entry, warnings
