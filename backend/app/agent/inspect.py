"""Render inspection: sampled frames, scene cuts, near-duplicate frames and vision review."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..editor import footage, media_cache
from ..models import Artifact, Project
from ..providers import clients
from .jsonutil import extract_json_dict

INSPECT_PROMPT = (
    "You are reviewing sampled frames from a rendered motorcycle reel to check its visual quality and catch "
    "repeated or broken scenes. Use only what is visible in the frames and the supplied measurements. "
    "Respond with ONLY a JSON object, no markdown: {\"summary\": \"<=2 sentences\", \"repeated\": <true|false>, "
    "\"issues\": [\"<=1 sentence each\"], \"scenes\": [{\"start_s\": <seconds>, \"end_s\": <seconds>, "
    "\"description\": \"<=1 sentence\"}]}."
)


def _inspect_cache(project_id: str, artifact_id: str, frames: int) -> Path:
    return media_cache.ANALYSIS_DIR / project_id / f"inspect-{artifact_id}-{frames}.json"


def _resolve_artifact(db: Session, project: Project, artifact_id: str | None) -> Artifact | None:
    if artifact_id:
        art = db.get(Artifact, artifact_id)
        if art is None or art.project_id != project.id:
            return None
        return art
    for typ in ("final_video", "master_mix"):
        art = db.scalars(
            select(Artifact)
            .where(Artifact.project_id == project.id, Artifact.type == typ)
            .order_by(Artifact.created_at.desc())
            .limit(1)
        ).first()
        if art is not None:
            return art
    return None


def _dhash(path: Path) -> int | None:
    try:
        from PIL import Image

        im = Image.open(path).convert("L").resize((9, 8))
        px = list(im.tobytes())
        bits = 0
        for row in range(8):
            base = row * 9
            for col in range(8):
                bits = (bits << 1) | (1 if px[base + col] > px[base + col + 1] else 0)
        return bits
    except Exception:  # noqa: BLE001
        return None


def _hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


def _vision_review(
    provider,
    artifact: Artifact,
    duration: float,
    pairs: list[tuple[float, Path | None]],
    cuts: list[float],
    dup_pairs: list[dict],
) -> dict:
    defn, row, key = provider
    if row is not None and getattr(row, "supports_vision", None) == 0:
        return {"used": False, "reason": f"provider {row.provider_id} is marked as text-only (no vision)"}
    chosen: list[bytes] = []
    chosen_times: list[float] = []
    for t, p in pairs:
        if p is None or not p.is_file() or len(chosen) >= 4:
            continue
        try:
            chosen.append(p.read_bytes())
            chosen_times.append(t)
        except OSError:
            pass
    if not chosen:
        return {"used": False, "reason": "no frames could be extracted"}
    dup_txt = ", ".join(
        f"{d['t1']}s~{d['t2']}s (sim {d['similarity']})" for d in dup_pairs[:6]
    ) or "none flagged"
    user_text = (
        f"Rendered {artifact.type} file, duration {duration:.1f}s. Frames sampled at {chosen_times} seconds. "
        f"Scene cuts detected at: {[round(c, 1) for c in cuts[:30]] or 'none detected'}. "
        f"Deterministic near-duplicate frame pairs: {dup_txt}. "
        "Does the reel repeat a scene or look broken? Describe what is on screen and flag concrete issues."
    )
    try:
        result = clients.complete(
            protocol=defn.protocol,
            api_key=key,
            base_url=row.base_url,
            model=row.model,
            system_prompt=INSPECT_PROMPT,
            history=[{"role": "user", "content": user_text}],
            timeout=90.0,
            max_tokens=900,
            images=chosen,
        )
    except Exception as exc:  # noqa: BLE001
        return {"used": False, "reason": f"vision call failed: {type(exc).__name__}"}
    if not result.ok:
        return {"used": False, "reason": f"{result.error_code}: {(result.error_message or '')[:200]}"}
    data = extract_json_dict(result.reply_preview or "", key_hints=("summary", "repeated", "issues", "scenes"))
    if data is None or not str(data.get("summary") or "").strip():
        return {"used": False, "reason": "model replied without a valid JSON description"}
    issues = []
    for it in data.get("issues") or []:
        s = str(it).strip()
        if s:
            issues.append(s[:300])
    scenes = []
    for sc in data.get("scenes") or []:
        if not isinstance(sc, dict):
            continue
        desc = str(sc.get("description") or "").strip()
        if not desc:
            continue
        try:
            st = float(sc.get("start_s") or 0.0)
            en = float(sc.get("end_s") or 0.0)
        except (TypeError, ValueError):
            continue
        scenes.append({"start_s": round(st, 2), "end_s": round(en, 2), "description": desc[:300]})
    return {
        "used": True,
        "provider": row.provider_id,
        "model": row.model,
        "summary": str(data.get("summary")).strip()[:1200],
        "repeated": bool(data.get("repeated")),
        "issues": issues[:10],
        "scenes": scenes[:16],
    }


def inspect_render(
    db: Session,
    project: Project,
    artifact_id: str | None = None,
    frames: int = 6,
    provider=None,
    force: bool = False,
) -> dict:
    artifact = _resolve_artifact(db, project, artifact_id)
    if artifact is None:
        return {
            "ok": False,
            "summary": "No rendered final exists yet - render the timeline or run a fast reel first.",
            "error": "no final render artifact exists for this project",
        }
    if artifact_id and artifact.type not in ("final_video", "master_mix"):
        return {
            "ok": False,
            "summary": f"Artifact type '{artifact.type}' is not a rendered video.",
            "error": "inspect_render needs a final_video or master_mix artifact",
        }
    path = Path(artifact.path or "")
    if not path.is_file():
        return {
            "ok": False,
            "summary": f"Artifact file is missing on disk: {path.name}",
            "error": "artifact file missing on disk",
        }
    try:
        frames = max(3, min(10, int(frames or 6)))
    except (TypeError, ValueError):
        frames = 6
    st = path.stat()
    cache_path = _inspect_cache(project.id, artifact.id, frames)
    if not force and cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            src = cached.get("source") or {}
            if src.get("size_bytes") == st.st_size and int(src.get("mtime") or 0) == int(st.st_mtime):
                out = {k: v for k, v in cached.items() if k != "source"}
                out["cached"] = True
                return out
        except (OSError, json.JSONDecodeError):
            pass

    duration = media_cache.probe_duration(path)
    if duration <= 0:
        return {"ok": False, "summary": "Could not read the render duration.", "error": "ffprobe failed"}
    try:
        cuts = footage.detect_scene_cuts(path)
    except Exception:  # noqa: BLE001
        cuts = []

    times = [round(duration * (i + 0.5) / frames, 2) for i in range(frames)]
    thumb_key = f"render-{artifact.id}"
    thumbs: list[Path | None] = []
    for t in times:
        try:
            thumbs.append(media_cache.ensure_thumb(thumb_key, path, t))
        except Exception:  # noqa: BLE001
            thumbs.append(None)
    hashes = [(t, _dhash(p) if p is not None else None) for t, p in zip(times, thumbs)]
    dup_pairs = []
    for i in range(len(hashes)):
        for j in range(i + 1, len(hashes)):
            t1, h1 = hashes[i]
            t2, h2 = hashes[j]
            if h1 is None or h2 is None:
                continue
            dist = _hamming(h1, h2)
            if dist <= 8:
                dup_pairs.append({
                    "t1": t1, "t2": t2, "difference_bits": dist,
                    "similarity": round(1 - dist / 64.0, 3),
                })
    dup_pairs.sort(key=lambda d: d["difference_bits"])
    dup_pairs = dup_pairs[:12]

    vision = {"used": False, "reason": "no vision-capable provider configured"}
    if provider is not None:
        try:
            vision = _vision_review(provider, artifact, duration, list(zip(times, thumbs)), cuts, dup_pairs)
        except Exception as exc:  # noqa: BLE001
            vision = {"used": False, "reason": f"vision review failed: {type(exc).__name__}"}

    bits = [
        f"Inspected {artifact.type} ({duration:.1f}s): {len(cuts)} scene cut(s)",
        f"{len(dup_pairs)} near-duplicate frame pair(s) flagged",
        "vision review done" if vision.get("used") else f"vision unavailable ({str(vision.get('reason') or '')[:60]})",
    ]
    out = {
        "ok": True,
        "summary": "; ".join(bits),
        "artifact_id": artifact.id,
        "artifact_type": artifact.type,
        "file": path.name,
        "duration_s": round(duration, 2),
        "scene_cuts_s": cuts[:30],
        "sampled_frames_s": times,
        "duplicate_suspects": dup_pairs,
        "vision": vision,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "cached": False,
    }
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(
        json.dumps({**out, "source": {"size_bytes": st.st_size, "mtime": int(st.st_mtime)}}, indent=1),
        encoding="utf-8",
    )
    return out
