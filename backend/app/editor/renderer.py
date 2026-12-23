"""Deterministic FFmpeg renderer for an edit-plan document (timeline job).

The renderer never uses AI: it translates the stored plan (tracks, clips,
titles, effects, fades, framing, audio controls) into one ffmpeg filter graph.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .plan import PlanDoc, timeline_duration

FONT_CANDIDATES = (
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\arial.ttf",
)
FONT_REGULAR_CANDIDATES = (
    r"C:\Windows\Fonts\segoeui.ttf",
    r"C:\Windows\Fonts\arial.ttf",
)
FONT_SERIF_BOLD = (r"C:\Windows\Fonts\georgiab.ttf", r"C:\Windows\Fonts\timesbd.ttf")
FONT_SERIF_REGULAR = (r"C:\Windows\Fonts\georgia.ttf", r"C:\Windows\Fonts\times.ttf")
FONT_MONO_BOLD = (r"C:\Windows\Fonts\consolab.ttf", r"C:\Windows\Fonts\courbd.ttf")
FONT_MONO_REGULAR = (r"C:\Windows\Fonts\consola.ttf", r"C:\Windows\Fonts\cour.ttf")


class RenderError(RuntimeError):
    pass


def _ffmpeg() -> str:
    return shutil.which("ffmpeg") or "ffmpeg"


def _ffprobe() -> str:
    return shutil.which("ffprobe") or "ffprobe"


def _font(bold: bool, family: str = "sans") -> str:
    if family == "serif":
        cands = FONT_SERIF_BOLD if bold else FONT_SERIF_REGULAR
    elif family == "mono":
        cands = FONT_MONO_BOLD if bold else FONT_MONO_REGULAR
    else:
        cands = FONT_CANDIDATES if bold else FONT_REGULAR_CANDIDATES
    for c in cands:
        if os.path.isfile(c):
            return c
    raise RenderError("no usable title font found (expected a Windows TrueType font)")


def _esc(path: str) -> str:
    return path.replace("\\", "/").replace(":", "\\:")


def _fmt(x: float) -> str:
    return f"{x:.3f}".rstrip("0").rstrip(".") if "." in f"{x:.3f}" else f"{x:.3f}"


def _effects_chain(clip, W: int | None = None, H: int | None = None) -> list[str]:
    eq: list[str] = []
    out: list[str] = []
    for fx in clip.effects:
        v = float((fx.params or {}).get("value", 0.0))
        if fx.type == "brightness":
            eq.append(f"brightness={_fmt(v)}")
        elif fx.type == "contrast":
            eq.append(f"contrast={_fmt(v)}")
        elif fx.type == "saturation":
            eq.append(f"saturation={_fmt(v)}")
        elif fx.type == "grayscale":
            out.append("hue=s=0")
        elif fx.type == "blur":
            if v > 0.05:
                out.append(f"gblur=sigma={_fmt(v)}")
        elif fx.type == "vignette":
            out.append("vignette")
        elif fx.type == "temperature" and abs(v) > 0.001:
            out.append(f"colorbalance=rs={_fmt(v * 0.4)}:bs={_fmt(-v * 0.4)}")
        elif fx.type == "sharpen" and v > 0.01:
            out.append(f"unsharp=5:5:{_fmt(v)}:5:5:0")
        elif fx.type == "crop" and 0.005 < v < 0.48:
            w = W or 1080
            h = H or 1920
            keep = max(0.1, 1 - 2 * v)
            out.append(f"crop=iw*{_fmt(keep)}:ih*{_fmt(keep)}:(iw-iw*{_fmt(keep)})/2:(ih-ih*{_fmt(keep)})/2,scale={w}:{h}")
        elif fx.type == "stabilize":
            out.append("deshake")
    return (["eq=" + ":".join(eq)] if eq else []) + out


def _framing_chain(doc: PlanDoc) -> str:
    W, H = doc.width, doc.height
    f = doc.framing
    bg = doc.background.value.replace("#", "0x")
    if f.mode == "fit":
        return (
            f"scale={W}:{H}:force_original_aspect_ratio=decrease,"
            f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:color={bg}"
        )
    z = float(f.zoom)
    sc = int(max(W, round(W * z)))
    sr = int(max(H, round(H * z)))
    return (
        f"scale={sc}:{sr}:force_original_aspect_ratio=increase,"
        f"crop={W}:{H}:'(iw-{W})/2+({_fmt(f.offset_x)}*(iw-{W})/2)':'((ih-{H})/2)+({_fmt(f.offset_y)}*(ih-{H})/2)'"
    )


def _atempo_chain(speed: float) -> list[str]:
    if abs(speed - 1.0) < 0.001:
        return []
    out = []
    rem = speed
    while rem > 2.0:
        out.append("atempo=2.0")
        rem /= 2.0
    while rem < 0.5:
        out.append("atempo=0.5")
        rem /= 0.5
    out.append(f"atempo={_fmt(rem)}")
    return out


def _visual_clip_chain(idx: int, clip, trk, doc: PlanDoc, kind: str) -> str:
    W, H = doc.width, doc.height
    start, dur, in_s = clip.timeline_start_s, clip.duration_s, clip.in_s
    speed = float(getattr(clip, "speed", 1.0) or 1.0)
    src_dur = dur * speed
    if abs(speed - 1.0) > 0.001:
        parts = [f"trim=start={_fmt(in_s)}:end={_fmt(in_s + src_dur)}", f"setpts=(PTS-STARTPTS)/{_fmt(speed)}"]
    else:
        parts = [f"trim=start={_fmt(in_s)}:end={_fmt(in_s + dur)}", "setpts=PTS-STARTPTS"]
    if kind == "video":
        parts.append(_framing_chain(doc))
    else:
        tw = max(2, int(round(W * clip.transform.scale)))
        th = max(2, int(round(H * clip.transform.scale)))
        parts.append(f"scale={tw}:{th}:force_original_aspect_ratio=decrease")
    parts += _effects_chain(clip, W, H)
    if kind == "overlay":
        parts.append("format=rgba")
    if clip.transition_in is not None:
        d = clip.transition_in.duration_s
        align_in = getattr(clip.transition_in, "alignment", "center")
        st_in = 0.0 if align_in in ("start", "center") else max(0.0, d / 2)
        parts.append(f"fade=t=in:st={_fmt(st_in)}:d={_fmt(d)}" + (":alpha=1" if kind == "overlay" else ""))
    if clip.transition_out is not None:
        d = clip.transition_out.duration_s
        align_out = getattr(clip.transition_out, "alignment", "center")
        st_out = max(0.0, dur - d) if align_out in ("end", "center") else max(0.0, dur - d * 1.5)
        parts.append(f"fade=t=out:st={_fmt(st_out)}:d={_fmt(d)}" + (":alpha=1" if kind == "overlay" else ""))
    parts.append(f"setpts=PTS+{_fmt(start)}/TB")
    return f"[{idx}:v]" + ",".join(parts)


def _title_chain(label: str, clip, doc: PlanDoc, work_dir: Path, idx: int) -> str:
    W, H = doc.width, doc.height
    text_file = work_dir / f"title_{idx}.txt"
    text_file.write_text(clip.text, encoding="utf-8")
    st = clip.style
    if st.position == "top":
        y = "h*0.08"
    elif st.position == "bottom":
        y = "h*0.80"
    else:
        y = "(h-text_h)/2"
    align = getattr(st, "align", "center")
    if align == "left":
        x_expr = "w*0.06"
    elif align == "right":
        x_expr = "w-w*0.06-text_w"
    else:
        x_expr = "(w-text_w)/2"
    opts = [
        f"fontfile='{_esc(_font(st.bold, getattr(st, 'font', 'sans')))}'",
        f"textfile='{_esc(str(text_file))}'",
        f"fontsize={st.size_px}",
        f"fontcolor={st.color}",
        "box=1",
        f"boxcolor={st.background}@{_fmt(st.background_opacity)}",
        "boxborderw=18",
        f"x={x_expr}",
        f"y='{y}'",
        f"enable='between(t,{_fmt(clip.timeline_start_s)},{_fmt(clip.timeline_start_s + clip.duration_s)})'",
    ]
    fi, fo = clip.fade_in_s, clip.fade_out_s
    if getattr(st, "animation", "fade") == "none":
        fi, fo = 0.0, 0.0
    if fi > 0.01 or fo > 0.01:
        s = clip.timeline_start_s
        e = clip.timeline_start_s + clip.duration_s
        a_in = f"min(1,(t-{_fmt(s)})/{_fmt(fi)})" if fi > 0.01 else "1"
        a_out = f"min(1,({_fmt(e)}-t)/{_fmt(fo)})" if fo > 0.01 else "1"
        opts.append(f"alpha='min({a_in},{a_out})'")
    return f"[{label}]drawtext=" + ":".join(opts)


@dataclass
class RenderPlan:
    cmd: list[str]
    filter_script: Path
    duration_s: float
    width: int
    height: int
    fps: int
    clip_count: int


def build_render(
    doc: PlanDoc,
    resolve_asset: Callable[[str], Path | None],
    resolve_music: Callable[[str], Path | None],
    work_dir: Path,
    out_path: Path,
    settings: dict | None = None,
) -> RenderPlan:
    dur = timeline_duration(doc)
    if dur <= 0:
        raise RenderError("the timeline is empty")
    st = settings or {}
    W = int(st.get("width") or doc.width)
    H = int(st.get("height") or doc.height)
    fps = int(st.get("fps") or doc.fps)
    crf = int(st.get("crf") or 20)
    audio_bitrate = int(st.get("audio_bitrate") or 192)
    codec = str(st.get("codec") or "h264").lower()
    doc_work = doc.model_copy(update={"width": W, "height": H, "fps": fps})
    work_dir.mkdir(parents=True, exist_ok=True)

    inputs: list[str] = []

    def add_input(path: Path) -> int:
        inputs.extend(["-i", str(path)])
        return len(inputs) // 2 - 1

    visual_lines: list[str] = []
    overlay_specs: list[tuple[str, str, str, float, float]] = []  # (label, x, y, start, end)
    title_lines: list[tuple[str, str]] = []
    camera_chain: list[str] = []
    music_chain: list[str] = []
    any_ducked_music = False

    def clip_audio_gain(trk, clip) -> float:
        return max(0.0, min(3.0, float(trk.volume) * float(getattr(clip, "volume", 1.0))))

    visual_tracks = [t for t in doc.tracks if t.kind in ("video", "overlay") and not t.hidden]
    visual_tracks.sort(key=lambda t: 0 if t.kind == "video" else 1)
    vcount = 0
    for trk in visual_tracks:
        for clip in sorted(trk.clips, key=lambda c: c.timeline_start_s):
            if clip.kind != "media":
                continue
            path = resolve_asset(clip.asset_id)
            if path is None:
                raise RenderError(f"asset missing for clip '{clip.id}'")
            i = add_input(path)
            chain = _visual_clip_chain(i, clip, trk, doc_work, trk.kind)
            label = f"v{vcount}"
            visual_lines.append(f"{chain}[{label}]")
            if trk.kind == "overlay":
                x = f"(W-w)/2+({_fmt(clip.transform.x)})*W/2"
                y = f"(H-h)/2+({_fmt(clip.transform.y)})*H/2"
            else:
                x, y = "0", "0"
            overlay_specs.append((label, x, y, clip.timeline_start_s, clip.timeline_start_s + clip.duration_s))
            vcount += 1

    tcount = 0
    for trk in doc.tracks:
        if trk.kind != "title" or trk.hidden:
            continue
        for clip in sorted(trk.clips, key=lambda c: c.timeline_start_s):
            if clip.kind != "title":
                continue
            title_lines.append((_title_chain("v_cur", clip, doc_work, work_dir, tcount), clip.id))
            tcount += 1

    for trk in doc.tracks:
        if trk.kind in ("audio_camera", "audio_music") and not trk.muted:
            for clip in sorted(trk.clips, key=lambda c: c.timeline_start_s):
                if clip.kind == "audio":
                    path = resolve_asset(clip.asset_id)
                    if path is None:
                        raise RenderError(f"asset missing for audio clip '{clip.id}'")
                    i = add_input(path)
                    speed = float(getattr(clip, "speed", 1.0) or 1.0)
                    parts = [
                        f"[{i}:a]atrim=start={_fmt(clip.in_s)}:end={_fmt(clip.in_s + clip.duration_s * speed)}",
                        "asetpts=PTS-STARTPTS",
                    ] + _atempo_chain(speed) + [
                        f"volume={_fmt(clip_audio_gain(trk, clip))}",
                    ]
                    if clip.fade_in_s > 0.01:
                        parts.append(f"afade=t=in:st=0:d={_fmt(clip.fade_in_s)}")
                    if clip.fade_out_s > 0.01:
                        parts.append(f"afade=t=out:st={_fmt(max(0.0, clip.duration_s - clip.fade_out_s))}:d={_fmt(clip.fade_out_s)}")
                    ms = int(round(clip.timeline_start_s * 1000))
                    parts.append(f"adelay={ms}:all=1")
                    lab = f"ac{len(camera_chain)}"
                    camera_chain.append(",".join(parts) + f"[{lab}]")
                elif clip.kind == "music":
                    path = resolve_music(clip.file)
                    if path is None:
                        raise RenderError(f"music file missing: {clip.file}")
                    i = add_input(path)
                    speed = float(getattr(clip, "speed", 1.0) or 1.0)
                    parts = [
                        f"[{i}:a]atrim=start={_fmt(clip.in_s)}:end={_fmt(clip.in_s + clip.duration_s * speed)}",
                        "asetpts=PTS-STARTPTS",
                    ] + _atempo_chain(speed) + [
                        f"volume={_fmt(clip_audio_gain(trk, clip))}",
                    ]
                    if clip.fade_in_s > 0.01:
                        parts.append(f"afade=t=in:st=0:d={_fmt(clip.fade_in_s)}")
                    if clip.fade_out_s > 0.01:
                        parts.append(f"afade=t=out:st={_fmt(max(0.0, clip.duration_s - clip.fade_out_s))}:d={_fmt(clip.fade_out_s)}")
                    ms = int(round(clip.timeline_start_s * 1000))
                    parts.append(f"adelay={ms}:all=1")
                    lab = f"am{len(music_chain)}"
                    music_chain.append(",".join(parts) + f"[{lab}]")
                    any_ducked_music = any_ducked_music or bool(trk.duck)

    fg: list[str] = []
    bg = doc.background.value.replace("#", "0x")
    fg.append(f"color=c={bg}:s={W}x{H}:r={fps}:d={_fmt(dur)}[vbase]")
    fg.extend(visual_lines)
    cur = "vbase"
    ov_idx = 0
    for label, x, y, start, end in overlay_specs:
        nxt = f"vconn{ov_idx}"
        fg.append(
            f"[{cur}][{label}]overlay=x='{x}':y='{y}':eof_action=pass:"
            f"enable='between(t,{_fmt(start)},{_fmt(end)})'[{nxt}]"
        )
        cur = nxt
        ov_idx += 1
    for line, _cid in title_lines:
        nxt = f"vtitle{ov_idx}"
        idx_close = line.index("]")
        base = f"[{cur}]" + line[idx_close + 1:] + f"[{nxt}]"
        fg.append(base)
        cur = nxt
        ov_idx += 1
    fg.append(f"[{cur}]format=yuv420p[vfinal]")

    cam_labels = [f"ac{n}" for n in range(len(camera_chain))]
    mus_labels = [f"am{n}" for n in range(len(music_chain))]
    fg.extend(camera_chain)
    fg.extend(music_chain)
    cam_out = None
    if cam_labels:
        if len(cam_labels) == 1:
            cam_out = cam_labels[0]
        else:
            fg.append(f"{''.join('[' + x + ']' for x in cam_labels)}amix=inputs={len(cam_labels)}:normalize=0:dropout_transition=0[camix]")
            cam_out = "camix"
    mus_out = None
    if mus_labels:
        if len(mus_labels) == 1:
            mus_out = mus_labels[0]
        else:
            fg.append(f"{''.join('[' + x + ']' for x in mus_labels)}amix=inputs={len(mus_labels)}:normalize=0:dropout_transition=0[musmix]")
            mus_out = "musmix"
    if cam_out and mus_out and any_ducked_music:
        fg.append(f"[{mus_out}][{cam_out}]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=350[musduck]")
        mus_out = "musduck"
    if cam_out and mus_out:
        fg.append(f"[{cam_out}][{mus_out}]amix=inputs=2:normalize=0:dropout_transition=0[aout]")
    elif cam_out:
        fg.append(f"[{cam_out}]anull[aout]")
    elif mus_out:
        fg.append(f"[{mus_out}]anull[aout]")
    else:
        fg.append(f"anullsrc=r=48000:cl=stereo,atrim=0:{_fmt(dur)}[aout]")

    script = work_dir / "filter_complex.txt"
    script.write_text(";\n".join(fg), encoding="utf-8")

    vcodec_args = ["-c:v", "libhevc" if codec == "hevc" else "libx264", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p", "-r", str(fps)]
    if codec == "hevc":
        vcodec_args = ["-c:v", "libx265", "-preset", "fast", "-crf", str(crf), "-pix_fmt", "yuv420p", "-r", str(fps)]
    cmd = [_ffmpeg(), "-y", "-v", "info", "-nostdin", *inputs,
           "-/filter_complex", str(script),
           "-map", "[vfinal]", "-map", "[aout]",
           *vcodec_args,
           "-c:a", "aac", "-b:a", f"{audio_bitrate}k", "-ar", "48000",
           "-movflags", "+faststart", "-t", _fmt(dur), str(out_path)]
    return RenderPlan(cmd=cmd, filter_script=script, duration_s=dur, width=W, height=H, fps=fps, clip_count=vcount)


def next_timeline_dir(project_root: Path) -> tuple[Path, str]:
    root = project_root / "EDIT" / "timeline"
    root.mkdir(parents=True, exist_ok=True)
    n = 1
    for d in root.iterdir():
        m = re.fullmatch(r"v(\d+)", d.name)
        if d.is_dir() and m:
            n = max(n, int(m.group(1)) + 1)
    tag = f"v{n:03d}"
    out = root / tag
    out.mkdir(parents=True, exist_ok=False)
    return out, tag


def run_command(cmd: list[str], cwd: Path, timeout: float, on_line: Callable[[str], None] | None = None,
                cancel_event: threading.Event | None = None) -> int:
    proc = subprocess.Popen(
        cmd, cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace",
        creationflags=0x00000200 if os.name == "nt" else 0,
    )
    reader = threading.Thread(target=lambda: [on_line(ln.rstrip("\r\n")) if on_line else None for ln in (proc.stdout or [])], daemon=True)
    reader.start()
    started = time.monotonic()
    while proc.poll() is None:
        if cancel_event is not None and cancel_event.is_set():
            _kill_tree(proc.pid)
            break
        if time.monotonic() - started > timeout:
            _kill_tree(proc.pid)
            raise RenderError(f"ffmpeg timed out after {timeout:.0f}s")
        time.sleep(0.3)
    try:
        proc.wait(timeout=30)
    except subprocess.TimeoutExpired:
        proc.kill()
    reader.join(timeout=5)
    return proc.returncode if proc.returncode is not None else -1


def _kill_tree(pid: int) -> None:
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True)
    else:
        try:
            os.kill(pid, 9)
        except OSError:
            pass


def ffprobe_info(path: Path) -> dict:
    try:
        proc = subprocess.run(
            [_ffprobe(), "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height", "-show_entries", "format=duration",
             "-of", "json", str(path)],
            capture_output=True, text=True, timeout=60,
        )
        data = json.loads(proc.stdout or "{}")
        streams = data.get("streams") or []
        return {
            "duration_s": float((data.get("format") or {}).get("duration") or 0.0),
            "width": int(streams[0]["width"]) if streams else 0,
            "height": int(streams[0]["height"]) if streams else 0,
        }
    except (ValueError, OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return {"duration_s": 0.0, "width": 0, "height": 0}


FINAL_FILENAMES = {
    "9:16": "Vertical_9x16.mp4",
    "16:9": "Landscape_16x9.mp4",
    "1:1": "Square_1x1.mp4",
}


def place_final(cut: Path, project_root: Path, platform: str, aspect: str = "9:16", output_filename: str | None = None) -> Path:
    final_dir = project_root / "FINAL"
    final_dir.mkdir(parents=True, exist_ok=True)
    name = output_filename or FINAL_FILENAMES.get(aspect, f"timeline_{aspect.replace(':', 'x')}.mp4")
    dst = final_dir / name
    for _ in range(4):
        try:
            if dst.exists():
                dst.unlink()
            try:
                os.link(cut, dst)
            except OSError:
                shutil.copy2(cut, dst)
            return dst
        except PermissionError:
            time.sleep(0.4)
    raise RenderError(f"could not replace {dst} (file in use)")


def render_timeline(
    doc: PlanDoc,
    project_root: Path,
    platform: str,
    revision: int,
    aspect: str,
    resolve_asset: Callable[[str], Path | None],
    resolve_music: Callable[[str], Path | None],
    on_line: Callable[[str], None],
    cancel_event: threading.Event,
    timeout: float = 3600.0,
    settings: dict | None = None,
) -> dict:
    ver_dir, tag = next_timeline_dir(project_root)
    cut = ver_dir / "cut.mp4"
    plan = build_render(doc, resolve_asset, resolve_music, ver_dir, cut, settings=settings)
    code = run_command(plan.cmd, project_root, timeout, on_line, cancel_event)
    if cancel_event.is_set():
        raise RenderError("cancelled")
    if code != 0 or not cut.is_file() or cut.stat().st_size == 0:
        raise RenderError(f"ffmpeg failed with exit code {code}")
    final = place_final(cut, project_root, platform, aspect, (settings or {}).get("output_filename"))
    reports = project_root / "REPORTS"
    reports.mkdir(parents=True, exist_ok=True)
    report = {
        "generated": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "generated_by": "app/editor/renderer.py",
        "aspect": aspect,
        "revision": revision,
        "duration_s": plan.duration_s,
        "width": plan.width,
        "height": plan.height,
        "fps": plan.fps,
        "cut": str(cut).replace("\\", "/"),
        "output": str(final).replace("\\", "/"),
        "timeline_version": tag,
        "settings": settings or {},
    }
    (reports / "timeline-run.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return {"cut": cut, "final": final, "report": reports / "timeline-run.json", "plan": plan, "tag": tag,
            "width": plan.width, "height": plan.height, "fps": plan.fps}
