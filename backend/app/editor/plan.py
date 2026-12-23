"""Edit-plan document model (schema v1): track-based timeline per aspect version."""
from __future__ import annotations

import re
import uuid
from typing import Annotated, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, model_validator

ASPECT_RES: dict[str, tuple[int, int]] = {
    "9:16": (1080, 1920),
    "16:9": (1920, 1080),
    "1:1": (1080, 1080),
}
ASPECTS = ("9:16", "16:9", "1:1")
ASPECT_PATTERN = r"^[0-9]{1,2}:[0-9]{1,2}$"
_ASPECT_RE = re.compile(r"^([0-9]{1,2}):([0-9]{1,2})$")


def aspect_resolution(aspect: str) -> tuple[int, int]:
    """Resolve preset or custom W:H aspect ratio to even output dimensions.

    Presets use 1080p-class canonical resolutions; custom ratios keep a 1080px
    short edge and derive the long edge (e.g. 4:5 -> 1080x1350, 21:9 -> 2520x1080).
    """
    a = str(aspect or "").strip()
    if a in ASPECT_RES:
        return ASPECT_RES[a]
    m = _ASPECT_RE.fullmatch(a)
    if not m:
        raise ValueError(f"aspect must be W:H such as 9:16, 16:9, 1:1 or 4:5 (got '{aspect}')")
    rw, rh = int(m.group(1)), int(m.group(2))
    if rw < 1 or rh < 1 or rw > 100 or rh > 100:
        raise ValueError("aspect ratio terms must be between 1 and 100")
    if rw >= rh:
        h = 1080
        w = max(2, int(round(1080 * rw / rh / 2.0) * 2))
    else:
        w = 1080
        h = max(2, int(round(1080 * rh / rw / 2.0) * 2))
    if w < 240 or h < 240 or w > 7680 or h > 7680:
        raise ValueError(f"aspect ratio {a} produces unsupported dimensions {w}x{h}")
    return w, h


def is_valid_aspect(aspect: object) -> bool:
    try:
        if not isinstance(aspect, str) or not _ASPECT_RE.fullmatch(aspect.strip()):
            return False
        aspect_resolution(aspect)
        return True
    except ValueError:
        return False
TRACK_KINDS = ("video", "overlay", "title", "audio_camera", "audio_music")
EFFECT_RANGES: dict[str, tuple[float, float, float] | None] = {
    "brightness": (-1.0, 1.0, 0.0),
    "contrast": (0.0, 2.0, 1.0),
    "saturation": (0.0, 3.0, 1.0),
    "grayscale": None,
    "blur": (0.0, 30.0, 4.0),
    "vignette": None,
    "temperature": (-1.0, 1.0, 0.0),
    "sharpen": (0.0, 5.0, 0.0),
    "crop": (0.0, 0.45, 0.15),
    "stabilize": None,
}
EFFECT_TYPES = tuple(EFFECT_RANGES.keys())
HEX_COLOR = r"^#[0-9a-fA-F]{6}$"
CLIP_KIND_FOR_TRACK = {
    "video": "media",
    "overlay": "media",
    "title": "title",
    "audio_camera": "audio",
    "audio_music": "music",
}


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Transform(Strict):
    x: float = Field(default=0.0, ge=-1.0, le=1.0)
    y: float = Field(default=0.0, ge=-1.0, le=1.0)
    scale: float = Field(default=1.0, ge=0.05, le=4.0)


class Transition(Strict):
    type: Literal["fade"] = "fade"
    duration_s: float = Field(default=0.4, ge=0.05, le=5.0)
    alignment: Literal["center", "start", "end"] = "center"


class Effect(Strict):
    id: str = Field(min_length=1, max_length=64)
    type: Literal["brightness", "contrast", "saturation", "grayscale", "blur", "vignette", "temperature", "sharpen", "crop", "stabilize"]
    params: dict[str, float] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _check_params(self) -> "Effect":
        rng = EFFECT_RANGES[self.type]
        if rng is None:
            if self.params:
                raise ValueError(f"effect '{self.type}' takes no params")
            return self
        allowed = {k: v for k, v in self.params.items() if k == "value"}
        if set(self.params) - {"value"}:
            raise ValueError(f"effect '{self.type}' only supports params.value")
        if "value" not in allowed:
            allowed["value"] = rng[2]
            self.params = allowed
        lo, hi, _ = rng
        if not (lo <= allowed["value"] <= hi):
            raise ValueError(f"effect '{self.type}' value must be within [{lo}, {hi}]")
        return self


class ClipBase(Strict):
    id: str = Field(min_length=1, max_length=64)
    timeline_start_s: float = Field(ge=0.0, le=86400.0)
    duration_s: float = Field(gt=0.0, le=86400.0)
    speed: float = Field(default=1.0, ge=0.25, le=4.0)
    group_id: Optional[str] = Field(default=None, max_length=64)


class MediaClip(ClipBase):
    kind: Literal["media"] = "media"
    asset_id: str = Field(min_length=1, max_length=64)
    name: str = Field(default="", max_length=255)
    in_s: float = Field(default=0.0, ge=0.0)
    link_group: Optional[str] = Field(default=None, max_length=64)
    volume: float = Field(default=1.0, ge=0.0, le=3.0)
    opacity: float = Field(default=1.0, ge=0.0, le=1.0)
    transform: Transform = Field(default_factory=Transform)
    transition_in: Optional[Transition] = None
    transition_out: Optional[Transition] = None
    effects: list[Effect] = Field(default_factory=list)


class AudioClip(ClipBase):
    kind: Literal["audio"] = "audio"
    asset_id: str = Field(min_length=1, max_length=64)
    in_s: float = Field(default=0.0, ge=0.0)
    link_group: Optional[str] = Field(default=None, max_length=64)
    volume: float = Field(default=1.0, ge=0.0, le=3.0)
    fade_in_s: float = Field(default=0.0, ge=0.0, le=30.0)
    fade_out_s: float = Field(default=0.0, ge=0.0, le=30.0)


class TitleStyle(Strict):
    size_px: int = Field(default=72, ge=12, le=240)
    color: str = Field(default="#ffffff", pattern=HEX_COLOR)
    background: str = Field(default="#000000", pattern=HEX_COLOR)
    background_opacity: float = Field(default=0.55, ge=0.0, le=1.0)
    position: Literal["center", "top", "bottom"] = "center"
    bold: bool = True
    font: Literal["sans", "serif", "mono"] = "sans"
    align: Literal["left", "center", "right"] = "center"
    animation: Literal["none", "fade"] = "fade"


class TitleClip(ClipBase):
    kind: Literal["title"] = "title"
    text: str = Field(min_length=1, max_length=240)
    style: TitleStyle = Field(default_factory=TitleStyle)
    fade_in_s: float = Field(default=0.0, ge=0.0, le=10.0)
    fade_out_s: float = Field(default=0.0, ge=0.0, le=10.0)


class MusicClip(ClipBase):
    kind: Literal["music"] = "music"
    file: str = Field(min_length=1, max_length=255)
    in_s: float = Field(default=0.0, ge=0.0)
    volume: float = Field(default=1.0, ge=0.0, le=3.0)
    fade_in_s: float = Field(default=0.0, ge=0.0, le=30.0)
    fade_out_s: float = Field(default=0.0, ge=0.0, le=30.0)


Clip = Annotated[Union[MediaClip, AudioClip, TitleClip, MusicClip], Field(discriminator="kind")]


class Track(Strict):
    id: str = Field(min_length=1, max_length=64)
    kind: Literal["video", "overlay", "title", "audio_camera", "audio_music"]
    name: str = Field(default="", max_length=120)
    locked: bool = False
    hidden: bool = False
    muted: bool = False
    solo: bool = False
    order: int = Field(default=0, ge=0, le=999)
    height: int = Field(default=58, ge=36, le=160)
    volume: float = Field(default=1.0, ge=0.0, le=3.0)
    opacity: float = Field(default=1.0, ge=0.0, le=1.0)
    duck: bool = False
    clips: list[Clip] = Field(default_factory=list)


class Framing(Strict):
    mode: Literal["fill", "fit"] = "fill"
    zoom: float = Field(default=1.0, ge=1.0, le=3.0)
    offset_x: float = Field(default=0.0, ge=-1.0, le=1.0)
    offset_y: float = Field(default=0.0, ge=-1.0, le=1.0)


class Background(Strict):
    type: Literal["color"] = "color"
    value: str = Field(default="#000000", pattern=HEX_COLOR)


class PlanDoc(Strict):
    schema_version: Literal[1] = 1
    aspect: str = Field(default="9:16", pattern=ASPECT_PATTERN)
    width: int = 1080
    height: int = 1920
    fps: int = Field(default=30, ge=1, le=60)
    background: Background = Field(default_factory=Background)
    framing: Framing = Field(default_factory=Framing)
    tracks: list[Track] = Field(default_factory=list)

    @model_validator(mode="after")
    def _validate_doc(self) -> "PlanDoc":
        w, h = aspect_resolution(self.aspect)
        self.width, self.height = w, h
        tids: set[str] = set()
        cids: set[str] = set()
        for trk in self.tracks:
            if trk.id in tids:
                raise ValueError(f"duplicate track id '{trk.id}'")
            tids.add(trk.id)
            expected = CLIP_KIND_FOR_TRACK[trk.kind]
            for c in trk.clips:
                if c.kind != expected:
                    raise ValueError(f"track '{trk.id}' ({trk.kind}) only accepts '{expected}' clips")
                if c.id in cids:
                    raise ValueError(f"duplicate clip id '{c.id}'")
                cids.add(c.id)
            ordered = sorted(trk.clips, key=lambda x: x.timeline_start_s)
            for a, b in zip(ordered, ordered[1:]):
                if b.timeline_start_s < a.timeline_start_s + a.duration_s - 1e-6:
                    raise ValueError(
                        f"clips '{a.id}' and '{b.id}' overlap on track '{trk.id}'"
                    )
        return self


def timeline_duration(doc: PlanDoc) -> float:
    end = 0.0
    for trk in doc.tracks:
        for c in trk.clips:
            end = max(end, c.timeline_start_s + c.duration_s)
    return round(end, 3)


def default_plan(aspect: str, assets: list[dict], fps: int = 30) -> PlanDoc:
    """Sequential layout of the project's media: V1 clips + linked camera audio."""
    video_clips: list[MediaClip] = []
    audio_clips: list[AudioClip] = []
    t = 0.0
    for a in assets:
        dur = float(a.get("duration_s") or 0.0)
        if dur <= 0.05:
            continue
        lg = new_id("lg")
        cid = new_id("clp")
        video_clips.append(MediaClip(
            id=cid, timeline_start_s=round(t, 3), duration_s=round(dur, 3),
            asset_id=a["asset_id"], name=a.get("name", ""), link_group=lg,
        ))
        if a.get("has_audio"):
            audio_clips.append(AudioClip(
                id=new_id("clp"), timeline_start_s=round(t, 3), duration_s=round(dur, 3),
                asset_id=a["asset_id"], link_group=lg,
            ))
        t += dur
    tracks = [
        Track(id=new_id("trk"), kind="video", name="V1 · Video", clips=video_clips),
        Track(id=new_id("trk"), kind="overlay", name="V2 · Overlay"),
        Track(id=new_id("trk"), kind="title", name="T1 · Titles"),
        Track(id=new_id("trk"), kind="audio_camera", name="A1 · Camera audio", clips=audio_clips),
        Track(id=new_id("trk"), kind="audio_music", name="M1 · Music"),
    ]
    return PlanDoc(aspect=aspect, fps=fps, tracks=tracks)
