"""Validated edit-plan operations (used by the autonomous AI Director).

Every op is a plain dict with an "op" name. Invalid ops are skipped with a
warning; valid ones mutate a copy of the document. All-or-nothing at the end:
the caller validates the resulting PlanDoc.
"""
from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from .plan import (
    AudioClip, Clip, Effect, Framing, MediaClip, MusicClip, PlanDoc, TitleClip,
    TitleStyle, Track, Transition, new_id,
)

LANE = {"video": "media", "overlay": "media"}


def _track(doc: PlanDoc, track_id: str) -> Track | None:
    return next((t for t in doc.tracks if t.id == track_id), None)


def _first_track(doc: PlanDoc, kind: str) -> Track | None:
    return next((t for t in doc.tracks if t.kind == kind), None)


def _find_clip(doc: PlanDoc, clip_id: str) -> tuple[Track, Clip] | None:
    for trk in doc.tracks:
        for c in trk.clips:
            if c.id == clip_id:
                return trk, c
    return None


def _resolve_start(trk: Track, exclude: set[str], desired: float, duration: float) -> float | None:
    others = sorted((c for c in trk.clips if c.id not in exclude), key=lambda c: c.timeline_start_s)
    desired = max(0.0, float(desired))
    cands = [0.0, desired]
    for c in others:
        cands.append(round(c.timeline_start_s + c.duration_s, 3))
        cands.append(max(0.0, round(c.timeline_start_s - duration, 3)))
    valid = []
    for cand in cands:
        end = cand + duration
        ok = all(
            end <= c.timeline_start_s + 1e-6 or cand >= c.timeline_start_s + c.duration_s - 1e-6
            for c in others
        )
        if ok:
            valid.append(round(cand, 3))
    if not valid:
        return None
    return min(valid, key=lambda x: (abs(x - desired), x))


def _next_track_name(doc: PlanDoc, kind: str) -> str:
    prefixes = {"video": "V", "overlay": "V", "title": "T", "audio_music": "M", "audio_camera": "A"}
    n = sum(1 for t in doc.tracks if t.kind == kind) + 1
    labels = {"video": "Video", "overlay": "Overlay", "title": "Titles", "audio_music": "Music", "audio_camera": "Camera audio"}
    return f"{prefixes[kind]}{n} · {labels[kind]}"


def _fmt(x: float) -> str:
    return f"{x:.1f}s"


def apply_operations(
    doc_in: PlanDoc,
    ops: list[Any],
    *,
    asset_info: dict[str, dict] | None = None,
    music_info: dict[str, float] | None = None,
) -> tuple[PlanDoc, list[str], list[str]]:
    """Returns (new_doc, applied_descriptions, warnings)."""
    doc = doc_in.model_copy(deep=True)
    applied: list[str] = []
    warnings: list[str] = []
    assets = asset_info if asset_info is not None else {}
    music = music_info if music_info is not None else {}

    def warn(opidx: int, msg: str) -> None:
        warnings.append(f"operation {opidx + 1} skipped: {msg}")

    for idx, raw in enumerate(ops or []):
        if not isinstance(raw, dict):
            warn(idx, "not an object")
            continue
        op = raw.get("op")
        try:
            if op == "add_clip":
                aid = raw.get("asset_id")
                info = assets.get(aid)
                if not info:
                    warn(idx, f"unknown asset_id '{aid}'")
                    continue
                total = float(info.get("duration_s") or 0.0)
                in_s = max(0.0, float(raw.get("in_s") or 0.0))
                dur = raw.get("duration_s")
                dur = float(dur) if dur is not None else max(0.1, total - in_s)
                if total > 0:
                    if in_s >= total - 0.05:
                        in_s = max(0.0, total - 0.5)
                    dur = min(dur, total - in_s)
                if dur <= 0.05:
                    warn(idx, "clip duration too short")
                    continue
                tid = raw.get("track_id")
                trk = _track(doc, tid) if tid else None
                if trk is None or trk.kind not in ("video", "overlay"):
                    trk = _first_track(doc, "video")
                if trk is None:
                    trk = Track(id=new_id("trk"), kind="video", name=_next_track_name(doc, "video"))
                    doc.tracks.insert(0, trk)
                desired = float(raw.get("timeline_start_s") or 0.0)
                start = _resolve_start(trk, set(), desired, dur)
                if start is None:
                    warn(idx, "no free space on the target track")
                    continue
                lg = new_id("lg") if trk.kind == "video" else None
                cid = new_id("clp")
                trk.clips.append(MediaClip(
                    id=cid, timeline_start_s=start, duration_s=round(dur, 3), asset_id=aid,
                    name=str(raw.get("name") or info.get("name") or ""), in_s=round(in_s, 3), link_group=lg,
                ))
                if lg and info.get("has_audio"):
                    cam = _first_track(doc, "audio_camera")
                    if cam is not None:
                        astart = _resolve_start(cam, set(), start, dur)
                        if astart is not None and abs(astart - start) < 0.01:
                            cam.clips.append(AudioClip(
                                id=new_id("clp"), timeline_start_s=start, duration_s=round(dur, 3),
                                asset_id=aid, in_s=round(in_s, 3), link_group=lg,
                            ))
                applied.append(
                    f"Add clip '{raw.get('name') or info.get('name') or aid}' on {trk.name or trk.kind} at {_fmt(start)}"
                    + (f" (requested {_fmt(desired)}, moved to free space)" if abs(start - desired) > 0.01 else "")
                    + f" for {_fmt(dur)}"
                )

            elif op == "move_clip":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found:
                    warn(idx, f"clip '{cid}' not found")
                    continue
                trk, clip = found
                desired = max(0.0, float(raw.get("timeline_start_s") or 0.0))
                group = getattr(clip, "link_group", None)
                linked = []
                if group:
                    for t2 in doc.tracks:
                        for c2 in t2.clips:
                            if getattr(c2, "link_group", None) == group and c2.id != clip.id:
                                linked.append((t2, c2))
                delta = desired - clip.timeline_start_s
                if clip.timeline_start_s + delta < 0:
                    delta = -clip.timeline_start_s
                target = round(clip.timeline_start_s + delta, 3)
                exclude = {clip.id} | {c.id for _, c in linked}
                ok = True
                new_positions: list[tuple[Track, Clip, float]] = []
                start = _resolve_start(trk, exclude, target, clip.duration_s)
                if start is None:
                    warn(idx, "no free space on track")
                    continue
                if abs(start - target) > 0.01:
                    delta = start - clip.timeline_start_s
                for t2, c2 in [(trk, clip)] + linked:
                    new_start = round(c2.timeline_start_s + delta, 3)
                    if new_start < 0 or _resolve_start(t2, exclude, new_start, c2.duration_s) not in (None, new_start):
                        # linked clip collides -> try to resolve independently, else reject
                        resolved = _resolve_start(t2, exclude, new_start, c2.duration_s)
                        if resolved is None or abs(resolved - new_start) > 0.01:
                            ok = False
                            break
                        new_start = resolved
                    new_positions.append((t2, c2, new_start))
                if not ok:
                    warn(idx, "linked clips collide when moving")
                    continue
                for t2, c2, ns in new_positions:
                    c2.timeline_start_s = ns
                applied.append(f"Move clip '{getattr(clip, 'name', '') or clip.id}' to {_fmt(clip.timeline_start_s)}")

            elif op == "trim_clip":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found:
                    warn(idx, f"clip '{cid}' not found")
                    continue
                trk, clip = found
                old_in = getattr(clip, "in_s", None)
                new_in = float(raw.get("in_s")) if raw.get("in_s") is not None else (old_in if old_in is not None else 0.0)
                new_in = max(0.0, new_in)
                new_dur = float(raw.get("duration_s")) if raw.get("duration_s") is not None else clip.duration_s
                new_dur = max(0.1, new_dur)
                if old_in is not None:
                    total = 0.0
                    if clip.kind in ("media", "audio"):
                        total = float((assets.get(clip.asset_id) or {}).get("duration_s") or 0.0)
                    elif clip.kind == "music":
                        total = float(music.get(clip.file) or 0.0)
                    if total > 0:
                        new_in = min(new_in, max(0.0, total - 0.1))
                        new_dur = min(new_dur, max(0.1, total - new_in))
                others = sorted((c for c in trk.clips if c.id != clip.id), key=lambda c: c.timeline_start_s)
                nxt = next((c for c in others if c.timeline_start_s >= clip.timeline_start_s - 1e-6), None)
                if nxt is not None:
                    room = nxt.timeline_start_s - clip.timeline_start_s
                    if room > 0.1:
                        new_dur = min(new_dur, room)
                delta_out = new_dur - clip.duration_s
                group = getattr(clip, "link_group", None)
                clip.duration_s = round(new_dur, 3)
                if old_in is not None:
                    clip.in_s = round(new_in, 3)
                if group:
                    for t2 in doc.tracks:
                        for c2 in t2.clips:
                            if c2 is clip or getattr(c2, "link_group", None) != group:
                                continue
                            if getattr(c2, "in_s", None) is not None:
                                c2.in_s = round(new_in, 3)
                            if c2.timeline_start_s != clip.timeline_start_s:
                                c2.duration_s = round(max(0.1, c2.duration_s + delta_out), 3)
                            else:
                                c2.duration_s = round(new_dur, 3)
                applied.append(f"Trim clip '{getattr(clip, 'name', clip.id)}' to {_fmt(new_dur)} (in {new_in:.1f}s)")

            elif op == "split_clip":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found:
                    warn(idx, f"clip '{cid}' not found")
                    continue
                trk, clip = found
                at = float(raw.get("at_s") or 0.0)
                if not (clip.timeline_start_s + 0.15 < at < clip.timeline_start_s + clip.duration_s - 0.15):
                    warn(idx, "split point must be inside the clip")
                    continue
                left_dur = round(at - clip.timeline_start_s, 3)
                right_dur = round(clip.duration_s - left_dur, 3)
                right = clip.model_copy(deep=True)
                right.id = new_id("clp")
                right.timeline_start_s = round(at, 3)
                right.duration_s = right_dur
                if getattr(clip, "in_s", None) is not None:
                    right.in_s = round(clip.in_s + left_dur, 3)
                group = getattr(clip, "link_group", None)
                clip.duration_s = left_dur
                if group:
                    new_group = new_id("lg")
                    right.link_group = new_group
                    for t2 in doc.tracks:
                        for c2 in list(t2.clips):
                            if c2.id == clip.id or getattr(c2, "link_group", None) != group:
                                continue
                            part = c2.model_copy(deep=True)
                            part.id = new_id("clp")
                            part.timeline_start_s = round(at, 3)
                            part.duration_s = round(c2.duration_s - left_dur, 3)
                            if getattr(part, "in_s", None) is not None:
                                part.in_s = round(c2.in_s + left_dur, 3)
                            part.link_group = new_group
                            c2.duration_s = left_dur
                            t2.clips.append(part)
                trk.clips.append(right)
                applied.append(f"Split clip '{getattr(clip, 'name', clip.id)}' at {_fmt(at)}")

            elif op == "delete_clip":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found:
                    warn(idx, f"clip '{cid}' not found")
                    continue
                trk, clip = found
                group = getattr(clip, "link_group", None)
                user_group = getattr(clip, "group_id", None)
                for t2 in doc.tracks:
                    t2.clips = [
                        c for c in t2.clips
                        if c.id != clip.id
                        and not (group and getattr(c, "link_group", None) == group)
                        and not (user_group and getattr(c, "group_id", None) == user_group)
                    ]
                applied.append(f"Delete clip '{getattr(clip, 'name', clip.id)}'")

            elif op == "duplicate_clip":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found:
                    warn(idx, f"clip '{cid}' not found")
                    continue
                trk, clip = found
                desired = raw.get("timeline_start_s")
                desired = float(desired) if desired is not None else round(clip.timeline_start_s + clip.duration_s, 3)
                start = _resolve_start(trk, set(), desired, clip.duration_s)
                if start is None:
                    warn(idx, "no free space for duplicate")
                    continue
                copy = clip.model_copy(deep=True)
                copy.id = new_id("clp")
                copy.timeline_start_s = start
                copy.group_id = None
                group = getattr(clip, "link_group", None)
                new_group = new_id("lg") if group else None
                copy.link_group = new_group
                trk.clips.append(copy)
                if group:
                    for t2 in doc.tracks:
                        for c2 in list(t2.clips):
                            if c2.id == clip.id or getattr(c2, "link_group", None) != group:
                                continue
                            part = c2.model_copy(deep=True)
                            part.id = new_id("clp")
                            part.timeline_start_s = start
                            part.link_group = new_group
                            part.group_id = None
                            t2.clips.append(part)
                applied.append(f"Duplicate clip '{getattr(clip, 'name', clip.id)}' at {_fmt(start)}")

            elif op == "add_title":
                text = str(raw.get("text") or "").strip()
                if not text:
                    warn(idx, "title text is required")
                    continue
                trk = _first_track(doc, "title")
                if trk is None:
                    trk = Track(id=new_id("trk"), kind="title", name=_next_track_name(doc, "title"))
                    doc.tracks.append(trk)
                start = max(0.0, float(raw.get("timeline_start_s") or 0.0))
                dur = max(0.3, float(raw.get("duration_s") or 3.0))
                style_raw = raw.get("style") or {}
                try:
                    style = TitleStyle.model_validate({**TitleStyle().model_dump(), **style_raw})
                except ValidationError as exc:
                    warn(idx, f"invalid title style: {exc.errors()[0].get('msg')}")
                    continue
                st = _resolve_start(trk, set(), start, dur)
                if st is None:
                    warn(idx, "no free space on the title track")
                    continue
                trk.clips.append(TitleClip(
                    id=new_id("clp"), timeline_start_s=st, duration_s=round(dur, 3),
                    text=text[:240], style=style,
                ))
                applied.append(f"Add title '{text[:60]}' at {_fmt(st)} for {_fmt(dur)}")

            elif op == "update_title":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found or not isinstance(found[1], TitleClip):
                    warn(idx, f"title clip '{cid}' not found")
                    continue
                _, clip = found
                if raw.get("text") is not None and str(raw.get("text")).strip():
                    clip.text = str(raw.get("text")).strip()[:240]
                if isinstance(raw.get("style"), dict):
                    try:
                        clip.style = TitleStyle.model_validate({**clip.style.model_dump(), **raw["style"]})
                    except ValidationError as exc:
                        warn(idx, f"invalid title style: {exc.errors()[0].get('msg')}")
                        continue
                if raw.get("duration_s") is not None:
                    clip.duration_s = max(0.3, float(raw["duration_s"]))
                if raw.get("timeline_start_s") is not None:
                    clip.timeline_start_s = max(0.0, float(raw["timeline_start_s"]))
                applied.append(f"Update title '{clip.text[:60]}'")

            elif op == "set_transition":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found or not isinstance(found[1], MediaClip):
                    warn(idx, f"media clip '{cid}' not found")
                    continue
                trk, clip = found
                edge = raw.get("edge") or "in"
                if edge not in ("in", "out", "between"):
                    warn(idx, "edge must be 'in', 'out' or 'between'")
                    continue
                ttype = raw.get("type") or "fade"
                alignment = raw.get("alignment") or "center"
                if alignment not in ("center", "start", "end"):
                    warn(idx, "alignment must be center, start or end")
                    continue

                def make_trans(obj):
                    if ttype == "none":
                        return None
                    if ttype == "fade":
                        try:
                            tr = Transition(type="fade", duration_s=float(raw.get("duration_s") or 0.4), alignment=alignment)
                        except ValidationError as exc:
                            warn(idx, str(exc.errors()[0].get("msg")))
                            return "ERR"
                        tr.duration_s = min(tr.duration_s, max(0.05, obj.duration_s / 2))
                        return tr
                    warn(idx, f"unknown transition type '{ttype}'")
                    return "ERR"

                if edge == "between":
                    ordered = sorted(trk.clips, key=lambda c: c.timeline_start_s)
                    pos = next((i for i, c in enumerate(ordered) if c.id == clip.id), None)
                    nxt = ordered[pos + 1] if pos is not None and pos + 1 < len(ordered) else None
                    if not isinstance(nxt, MediaClip):
                        warn(idx, "no adjacent next clip on this track for between transition")
                        continue
                    t_out = make_trans(clip)
                    if t_out == "ERR":
                        continue
                    t_in = make_trans(nxt)
                    if t_in == "ERR":
                        continue
                    clip.transition_out = t_out
                    nxt.transition_in = t_in
                    applied.append(f"Set between transition '{clip.name or clip.id}' -> '{nxt.name or nxt.id}' to {ttype}")
                    continue
                trans = make_trans(clip)
                if trans == "ERR":
                    continue
                if edge == "in":
                    clip.transition_in = trans
                else:
                    clip.transition_out = trans
                applied.append(f"Set {edge} transition on '{clip.name or clip.id}' to {ttype}")

            elif op == "add_effect":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found or not isinstance(found[1], MediaClip):
                    warn(idx, f"media clip '{cid}' not found")
                    continue
                _, clip = found
                params = dict(raw.get("params") or {})
                if "value" not in params and raw.get("value") is not None:
                    params["value"] = raw.get("value")
                try:
                    fx = Effect(id=new_id("fx"), type=raw.get("type"), params=params)
                except ValidationError as exc:
                    warn(idx, f"invalid effect: {exc.errors()[0].get('msg')}")
                    continue
                if len(clip.effects) >= 8:
                    warn(idx, "effect limit reached on clip")
                    continue
                clip.effects.append(fx)
                applied.append(f"Add effect '{fx.type}' to '{clip.name or clip.id}'")

            elif op == "remove_effect":
                cid = raw.get("clip_id")
                found = _find_clip(doc, cid)
                if not found or not isinstance(found[1], MediaClip):
                    warn(idx, f"media clip '{cid}' not found")
                    continue
                _, clip = found
                eid = raw.get("effect_id")
                before = len(clip.effects)
                clip.effects = [e for e in clip.effects if e.id != eid]
                if len(clip.effects) == before:
                    warn(idx, f"effect '{eid}' not found")
                    continue
                applied.append(f"Remove effect '{eid}' from '{clip.name or clip.id}'")

            elif op == "group_clips":
                ids = raw.get("clip_ids")
                if not isinstance(ids, list) or len(ids) < 2:
                    warn(idx, "group_clips requires a clip_ids list with at least 2 clips")
                    continue
                clips = []
                seen: set[str] = set()
                for cid in ids:
                    found = _find_clip(doc, str(cid))
                    if found and found[1].id not in seen:
                        seen.add(found[1].id)
                        clips.append(found[1])
                if len(clips) < 2:
                    warn(idx, "group_clips needs at least 2 valid clips")
                    continue
                gid = new_id("grp")
                for c in clips:
                    c.group_id = gid
                applied.append(f"Group {len(clips)} clips")

            elif op == "ungroup_clips":
                ids = raw.get("clip_ids")
                gid = raw.get("group_id")
                target_ids: set[str] = set()
                group_ids: set[str] = set()
                if isinstance(ids, list) and ids:
                    for cid in ids:
                        found = _find_clip(doc, str(cid))
                        if found:
                            target_ids.add(found[1].id)
                            if getattr(found[1], "group_id", None):
                                group_ids.add(str(found[1].group_id))
                elif gid:
                    group_ids.add(str(gid))
                else:
                    warn(idx, "ungroup_clips requires clip_ids or group_id")
                    continue
                count = 0
                for t2 in doc.tracks:
                    for c in t2.clips:
                        cg = getattr(c, "group_id", None)
                        if cg and (c.id in target_ids or cg in group_ids):
                            c.group_id = None
                            count += 1
                if not count:
                    warn(idx, "no grouped clips found to ungroup")
                    continue
                applied.append(f"Ungroup {count} clip(s)")

            elif op == "set_track":
                trk = _track(doc, raw.get("track_id")) if raw.get("track_id") else _first_track(doc, raw.get("track_kind") or "")
                if trk is None:
                    warn(idx, "track not found")
                    continue
                for fld in ("muted", "hidden", "locked", "duck", "solo"):
                    if fld in raw and raw[fld] is not None:
                        setattr(trk, fld, bool(raw[fld]))
                for fld in ("volume", "opacity"):
                    if fld in raw and raw[fld] is not None:
                        setattr(trk, fld, max(0.0, min(3.0, float(raw[fld]))))
                if raw.get("order") is not None:
                    trk.order = max(0, int(raw["order"]))
                if raw.get("height") is not None:
                    trk.height = max(36, min(160, int(raw["height"])))
                if raw.get("name"):
                    trk.name = str(raw["name"])[:120]
                applied.append(f"Update track '{trk.name or trk.kind}'")

            elif op == "add_track":
                kind = raw.get("kind")
                if kind not in ("video", "overlay", "title", "audio_music"):
                    warn(idx, "add_track supports video|overlay|title|audio_music")
                    continue
                trk = Track(id=new_id("trk"), kind=kind, name=str(raw.get("name") or _next_track_name(doc, kind)))
                doc.tracks.append(trk)
                applied.append(f"Add {kind} track '{trk.name}'")

            elif op == "remove_track":
                trk = _track(doc, raw.get("track_id"))
                if trk is None:
                    warn(idx, "track not found")
                    continue
                if trk.kind == "audio_camera":
                    warn(idx, "the camera audio track cannot be removed")
                    continue
                if trk.kind == "video" and sum(1 for t in doc.tracks if t.kind == "video") <= 1:
                    warn(idx, "cannot remove the last video track")
                    continue
                doc.tracks = [t for t in doc.tracks if t.id != trk.id]
                applied.append(f"Remove track '{trk.name or trk.kind}'")

            elif op == "set_music":
                fname = str(raw.get("file") or "")
                if fname not in music:
                    warn(idx, f"music file '{fname}' is not in AUDIO/music")
                    continue
                total = float(music.get(fname) or 0.0)
                in_s = max(0.0, float(raw.get("in_s") or 0.0))
                dur = raw.get("duration_s")
                dur = float(dur) if dur is not None else max(0.1, total - in_s)
                if total > 0:
                    in_s = min(in_s, max(0.0, total - 0.1))
                    dur = min(dur, max(0.1, total - in_s))
                if dur <= 0.05:
                    warn(idx, "music clip duration too short")
                    continue
                trk = _first_track(doc, "audio_music")
                if trk is None:
                    trk = Track(id=new_id("trk"), kind="audio_music", name=_next_track_name(doc, "audio_music"))
                    doc.tracks.append(trk)
                desired = max(0.0, float(raw.get("timeline_start_s") or 0.0))
                start = _resolve_start(trk, set(), desired, dur)
                if start is None:
                    warn(idx, "no free space on the music track")
                    continue
                try:
                    clip = MusicClip(
                        id=new_id("clp"), timeline_start_s=start, duration_s=round(dur, 3), file=fname,
                        in_s=round(in_s, 3),
                        volume=float(raw.get("volume") or 1.0),
                        fade_in_s=float(raw.get("fade_in_s") or 0.0),
                        fade_out_s=float(raw.get("fade_out_s") or 0.0),
                    )
                except ValidationError as exc:
                    warn(idx, f"invalid music clip: {exc.errors()[0].get('msg')}")
                    continue
                trk.clips.append(clip)
                applied.append(f"Add music '{fname}' at {_fmt(start)} for {_fmt(dur)}")

            elif op == "set_speed":
                cid = str(raw.get("clip_id") or "")
                found = _find_clip(doc, cid)
                if not found:
                    warn(idx, f"clip '{cid}' not found")
                    continue
                _, clip = found
                try:
                    speed = float(raw.get("speed") or 1.0)
                except (TypeError, ValueError):
                    warn(idx, "set_speed requires numeric speed")
                    continue
                if not (0.25 <= speed <= 4.0):
                    warn(idx, "speed must be within 0.25-4.0")
                    continue
                clip.speed = round(speed, 3)
                applied.append(f"Set speed {speed:.2f}x on clip '{getattr(clip, 'name', '') or clip.id}'")

            elif op == "set_framing":
                cur = doc.framing.model_dump()
                for fld in ("mode", "zoom", "offset_x", "offset_y"):
                    if fld in raw and raw[fld] is not None:
                        cur[fld] = raw[fld]
                try:
                    doc.framing = Framing.model_validate(cur)
                except ValidationError as exc:
                    warn(idx, f"invalid framing: {exc.errors()[0].get('msg')}")
                    continue
                applied.append(f"Update framing ({doc.framing.mode}, zoom {doc.framing.zoom})")

            else:
                warn(idx, f"unknown op '{op}'")
        except (TypeError, ValueError) as exc:
            warn(idx, str(exc))

    # final document validation (no overlaps, kinds, unique ids)
    result = PlanDoc.model_validate(doc.model_dump())
    return result, applied, warnings
