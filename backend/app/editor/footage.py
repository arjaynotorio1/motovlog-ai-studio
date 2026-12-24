"""Footage understanding: keyframes, contact sheet, scene cuts and (when the
provider accepts images) a vision-model description. Everything cached per
project/asset under backend/data/cache/analysis."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

from ..config import DATA_DIR
from ..providers import clients
from . import media_cache

ANALYSIS_DIR = DATA_DIR / "cache" / "analysis"
SCENE_THRESHOLD = 0.35
VISION_SYSTEM = (
    "You analyse a few sampled frames from a motorcycle ride clip. Describe only what is "
    "visibly on screen; do not guess from the filename. Respond with ONLY a JSON object, "
    "no markdown: {\"summary\": \"<=2 sentences\", \"scenes\": [{\"start_s\": <seconds>, "
    "\"end_s\": <seconds>, \"description\": \"<=1 sentence\"}]}. Use the provided scene cut "
    "times to segment the clip."
)


def _ffmpeg() -> str:
    return shutil.which("ffmpeg") or "ffmpeg"


def analysis_file(project_id: str, asset_id: str) -> Path:
    return ANALYSIS_DIR / project_id / f"{asset_id}.json"


def contact_file(project_id: str, asset_id: str) -> Path:
    return ANALYSIS_DIR / project_id / f"{asset_id}-contact.jpg"


def load_analysis(project_id: str, asset_id: str) -> dict | None:
    p = analysis_file(project_id, asset_id)
    if not p.is_file():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def detect_scene_cuts(path: Path, cancel_event=None) -> list[float]:
    cmd = [
        _ffmpeg(), "-hide_banner", "-nostdin", "-i", str(path),
        "-vf", f"select='gt(scene,{SCENE_THRESHOLD})',showinfo",
        "-an", "-f", "null", "-",
    ]
    try:
        if cancel_event is None:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
            stderr, stdout = proc.stderr or "", proc.stdout or ""
        else:
            child = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                     encoding="utf-8", errors="replace")
            started = time.monotonic()
            while child.poll() is None:
                if cancel_event.is_set():
                    child.kill()
                    child.wait(timeout=10)
                    return []
                if time.monotonic() - started > 600:
                    child.kill()
                    child.wait(timeout=10)
                    return []
                time.sleep(0.15)
            stdout, stderr = child.communicate()
    except (OSError, subprocess.SubprocessError):
        return []
    text = (stderr or "") + (stdout or "")
    cuts = sorted({round(float(m), 2) for m in re.findall(r"pts_time:([0-9]+\.?[0-9]*)", text)})
    return [c for c in cuts if c > 0.05][:300]


def _contact_sheet(thumbs: list[Path], dest: Path) -> bool:
    if not thumbs:
        return False
    try:
        from PIL import Image
        imgs = [Image.open(t).convert("RGB") for t in thumbs if t.is_file()]
        if not imgs:
            return False
        w = 320
        resized = [im.resize((w, max(1, int(im.height * w / im.width)))) for im in imgs]
        th = max(im.height for im in resized)
        cols = 3
        rows = (len(resized) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * w, rows * th), (10, 10, 14))
        for i, im in enumerate(resized):
            sheet.paste(im, ((i % cols) * w, (i // cols) * th))
        dest.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(dest, "JPEG", quality=82)
        return True
    except Exception:  # noqa: BLE001
        return False


def _parse_vision_json(text: str) -> dict | None:
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        if cleaned.lower().startswith("json"):
            cleaned = cleaned[4:]
        cleaned = cleaned.strip()
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict):
        return None
    summary = str(data.get("summary") or "").strip()
    if not summary:
        return None
    scenes = []
    for sc in data.get("scenes") or []:
        if not isinstance(sc, dict):
            continue
        desc = str(sc.get("description") or "").strip()
        if not desc:
            continue
        try:
            start = float(sc.get("start_s") or 0.0)
            end = float(sc.get("end_s") or 0.0)
        except (TypeError, ValueError):
            continue
        scenes.append({"start_s": round(start, 2), "end_s": round(end, 2), "description": desc[:300]})
    return {"summary": summary[:1200], "scenes": scenes[:20]}


def _try_vision(provider, asset_name: str, duration: float, cuts: list[float], thumbs: list[Path]) -> dict:
    defn, row, key = provider
    if row is not None and getattr(row, "supports_vision", None) == 0:
        return {"used": False, "reason": f"provider {row.provider_id} is marked as text-only (no vision)"}
    chosen = []
    for idx in (1, 2, 3):
        if idx < len(thumbs) and thumbs[idx].is_file():
            try:
                chosen.append(thumbs[idx].read_bytes())
            except OSError:
                pass
    if not chosen:
        return {"used": False, "reason": "no keyframes to send"}
    user_text = (
        f"Clip: {asset_name}, duration {duration:.1f}s. Scene cuts detected at: "
        f"{[round(c, 1) for c in cuts[:30]] or 'none detected'}. Describe what is actually on screen."
    )
    result = clients.complete(
        protocol=defn.protocol, api_key=key, base_url=row.base_url, model=row.model,
        system_prompt=VISION_SYSTEM, history=[{"role": "user", "content": user_text}],
        timeout=90.0, max_tokens=900, images=chosen,
    )
    if not result.ok:
        return {"used": False, "reason": f"{result.error_code}: {(result.error_message or '')[:200]}"}
    parsed = _parse_vision_json(result.reply_preview or "")
    if parsed is None:
        return {"used": False, "reason": "model replied without a valid JSON description"}
    return {
        "used": True, "provider": row.provider_id, "model": row.model,
        "summary": parsed["summary"], "scenes": parsed["scenes"],
    }


def cached_analysis(project, asset) -> dict | None:
    src = Path(asset.managed_path)
    if not src.is_file():
        return None
    try:
        st = src.stat()
        meta = {"path": str(src.resolve()), "size_bytes": st.st_size, "mtime": int(st.st_mtime)}
    except OSError:
        return None
    data = load_analysis(project.id, asset.id)
    if data and data.get("source") == meta:
        return data
    return None


def ensure_analysis(project, asset, provider=None, force: bool = False, cancel_event=None) -> dict:
    if cancel_event is not None and cancel_event.is_set():
        raise RuntimeError("analysis cancelled")
    src = Path(asset.managed_path)
    if not src.is_file():
        raise FileNotFoundError(f"media file missing: {src}")
    if not force:
        cached = cached_analysis(project, asset)
        if cached is not None:
            return cached
    st = src.stat()
    meta = {"path": str(src.resolve()), "size_bytes": st.st_size, "mtime": int(st.st_mtime)}
    path = analysis_file(project.id, asset.id)

    duration = media_cache.probe_duration(src)
    if duration <= 0:
        try:
            duration = float(json.loads(asset.probe_json or "{}").get("duration") or 0.0)
        except (ValueError, TypeError):
            duration = 0.0
    if duration > 1:
        kf_times = [round(duration * f, 2) for f in (0.1, 0.3, 0.5, 0.7, 0.9)]
    else:
        kf_times = [round(max(0.0, duration / 2), 2)]
    thumbs: list[Path] = []
    for t in kf_times:
        try:
            thumbs.append(media_cache.ensure_thumb(asset.id, src, t))
        except Exception:  # noqa: BLE001
            pass
    contact = contact_file(project.id, asset.id)
    has_contact = _contact_sheet(thumbs, contact)
    if cancel_event is not None and cancel_event.is_set():
        raise RuntimeError("analysis cancelled")
    cuts = detect_scene_cuts(src, cancel_event=cancel_event)
    if cancel_event is not None and cancel_event.is_set():
        raise RuntimeError("analysis cancelled")
    if provider is not None:
        try:
            vision = _try_vision(provider, src.name, duration, cuts, thumbs)
        except Exception as exc:  # noqa: BLE001
            vision = {"used": False, "reason": f"vision analysis failed: {type(exc).__name__}"}
    else:
        vision = {"used": False, "reason": "no enabled provider with a stored key"}

    data = {
        "asset_id": asset.id,
        "filename": src.name,
        "source": meta,
        "duration_s": round(duration, 3),
        "keyframes": [{"t": t} for t in kf_times],
        "has_contact_sheet": has_contact,
        "scenes": cuts,
        "vision": vision,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=1), encoding="utf-8")
    return data


def analysis_with_urls(project_id: str, asset_id: str, data: dict) -> dict:
    out = dict(data)
    out["keyframes"] = [
        {"t": k.get("t"), "url": f"/api/projects/{project_id}/media/{asset_id}/thumb?t={k.get('t')}"}
        for k in data.get("keyframes") or []
    ]
    if data.get("has_contact_sheet"):
        out["contact_sheet_url"] = f"/api/projects/{project_id}/media/{asset_id}/contact"
    return out
