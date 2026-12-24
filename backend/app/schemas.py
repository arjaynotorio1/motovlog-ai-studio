import json
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .config import MUSIC_MODES, PACES, PLATFORMS, PRESETS
from .editor.plan import is_valid_aspect


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    platform: str = "instagram_reels"
    duration_s: float = Field(default=45.0, gt=0, le=90)
    aspect: str = "9:16"
    fps: int = Field(default=30, ge=24, le=60)
    data_root: Optional[str] = None
    starter_media_path: Optional[str] = None

    @field_validator("platform")
    @classmethod
    def _platform(cls, v: str) -> str:
        if v not in PLATFORMS:
            raise ValueError(f"platform must be one of {sorted(PLATFORMS)}")
        return v

    @field_validator("aspect")
    @classmethod
    def _aspect(cls, v: str) -> str:
        v = str(v or "").strip()
        if not is_valid_aspect(v):
            raise ValueError("aspect must be W:H (for example 9:16, 16:9, 1:1 or 4:5)")
        return v

    @field_validator("fps")
    @classmethod
    def _fps(cls, v: int) -> int:
        if v not in (24, 25, 30, 50, 60):
            raise ValueError("fps must be one of 24, 25, 30, 50, 60")
        return v


class ProjectUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    platform: Optional[str] = None
    duration_s: Optional[float] = Field(default=None, gt=0, le=90)
    active_aspect: Optional[str] = None
    settings: Optional[dict] = None

    @field_validator("platform")
    @classmethod
    def _platform(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in PLATFORMS:
            raise ValueError(f"platform must be one of {sorted(PLATFORMS)}")
        return v

    @field_validator("active_aspect")
    @classmethod
    def _aspect(cls, v: Optional[str]) -> Optional[str]:
        if v is not None:
            v = str(v).strip()
            if not is_valid_aspect(v):
                raise ValueError("aspect must be W:H (for example 9:16, 16:9, 1:1 or 4:5)")
        return v


class ProjectOut(BaseModel):
    id: str
    name: str
    slug: str
    status: str
    platform: str
    duration_s: float
    root_path: str
    archived_at: Optional[str] = None
    settings: dict = {}
    active_aspect: str = "9:16"
    created_at: str
    updated_at: str


class MediaAssetOut(BaseModel):
    id: str
    filename: str
    managed_path: str
    original_path: Optional[str] = None
    storage_mode: Literal["linked", "copy"] = "copy"
    linked: bool = False
    missing: bool = False
    kind: str
    size_bytes: int
    fingerprint: Optional[str] = None
    probe: Optional[dict] = None
    has_audio: Optional[bool] = None
    warnings: list[str] = []
    created_at: str


class MediaLinkRequest(BaseModel):
    source_path: str = Field(min_length=1, max_length=4096)


class MediaRelinkRequest(BaseModel):
    source_path: str = Field(min_length=1, max_length=4096)


class MusicLinkRequest(BaseModel):
    source_path: str = Field(min_length=1, max_length=4096)


class JobOptions(BaseModel):
    duration_s: float = Field(default=45.0, gt=0, le=90)
    pace: str = "medium"
    reframe: str = "fit"
    music_mode: str = "none"
    music_file: Optional[str] = None
    preset: Optional[str] = None
    platform: str = "instagram_reels"

    @field_validator("pace")
    @classmethod
    def _pace(cls, v: str) -> str:
        if v not in PACES:
            raise ValueError(f"pace must be one of {sorted(PACES)}")
        return v

    @field_validator("platform")
    @classmethod
    def _platform(cls, v: str) -> str:
        if v not in PLATFORMS:
            raise ValueError(f"platform must be one of {sorted(PLATFORMS)}")
        return v

    @field_validator("reframe")
    @classmethod
    def _reframe(cls, v: str) -> str:
        if v != "fit":
            raise ValueError("only 'fit' reframe is supported in M1")
        return v

    @field_validator("music_mode")
    @classmethod
    def _music_mode(cls, v: str) -> str:
        if v not in MUSIC_MODES:
            raise ValueError(f"music_mode must be one of {sorted(MUSIC_MODES)}")
        return v

    @field_validator("preset")
    @classmethod
    def _preset(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in PRESETS:
            raise ValueError(f"preset must be one of {sorted(PRESETS)}")
        return v

    @field_validator("music_file")
    @classmethod
    def _music_file(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip()
        if not v:
            return None
        if any(sep in v for sep in ("/", "\\")) or v.startswith(".") or ".." in v:
            raise ValueError("music_file must be a bare filename inside AUDIO/music (no paths)")
        return v

    def model_validate_semantic(self) -> None:
        if self.music_mode == "none" and self.music_file:
            raise ValueError("music_file must be empty when music_mode is 'none'")
        if self.music_mode in {"licensed", "commercial"} and not self.music_file:
            raise ValueError(f"music_file is required when music_mode is '{self.music_mode}'")


class StageRunOut(BaseModel):
    name: str
    status: str
    attempt: int
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    error_details: Optional[str] = None


class QCJobOptions(BaseModel):
    artifact_id: str = Field(min_length=1)


class AnalysisJobOptions(BaseModel):
    asset_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    force: bool = False


class JobCreate(BaseModel):
    job_type: str = "fast_reel"
    options: dict = Field(default_factory=dict)

    @field_validator("job_type")
    @classmethod
    def _job_type(cls, v: str) -> str:
        if v not in {"fast_reel", "qc_check", "timeline", "analysis"}:
            raise ValueError("job_type must be 'fast_reel', 'qc_check', 'timeline' or 'analysis'")
        return v


class ExportRequest(BaseModel):
    destination_dir: str = Field(min_length=1, max_length=4096)


class EditPlanPut(BaseModel):
    model_config = ConfigDict(extra="allow")
    doc: Optional[dict] = None
    expected_revision: Optional[int] = None
    actor: Optional[str] = None


class CopyPlanRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    from_aspect: Optional[str] = Field(default=None, alias="from")
    to_aspect: Optional[str] = Field(default=None, alias="to")


class CacheClearRequest(BaseModel):
    scope: str = "all"


class AppSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="allow")


class ApprovalCreate(BaseModel):
    decision: str
    notes: Optional[str] = None
    revision_id: Optional[int] = None
    actor: str = "user"

    @field_validator("decision")
    @classmethod
    def _decision(cls, v: str) -> str:
        if v not in {"approved", "rejected"}:
            raise ValueError("decision must be 'approved' or 'rejected'")
        return v

    @field_validator("actor")
    @classmethod
    def _actor(cls, v: str) -> str:
        v = (v or "user").strip()[:80] or "user"
        return v


class ApprovalOut(BaseModel):
    id: str
    project_id: str
    artifact_id: str
    decision: str
    notes: Optional[str] = None
    artifact_path: str
    artifact_size: Optional[int] = None
    current_size: Optional[int] = None
    file_status: str = "unknown"
    revision_id: Optional[int] = None
    actor: str = "user"
    created_at: str


class ProviderOut(BaseModel):
    id: str
    display: str
    protocol: str
    default_base_url: str
    default_model: str
    key_url: str
    notes: list[str] = []
    base_url: str
    model: str
    enabled: bool
    configured: bool = False
    api_key_set: bool = False
    timeout_s: float = 60.0
    max_retries: int = 1
    supports_vision: bool = True
    updated_at: Optional[str] = None


class ProviderUpdate(BaseModel):
    base_url: Optional[str] = None
    model: Optional[str] = None
    enabled: Optional[bool] = None
    timeout_s: Optional[float] = Field(default=None, gt=0, le=300)
    max_retries: Optional[int] = Field(default=None, ge=0, le=5)
    supports_vision: Optional[bool] = None
    api_key: Optional[str] = Field(default=None, description="stored to the OS credential store; never returned")
    clear_key: bool = False


class ProviderTestRequest(BaseModel):
    api_key: Optional[str] = None
    timeout: float = Field(default=20.0, gt=0, le=60)


class JobOut(BaseModel):
    id: str
    project_id: str
    job_type: str
    status: str
    requested_options: dict
    created_at: str
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    cancel_requested: bool = False
    error: Optional[str] = None
    revision_id: Optional[int] = None
    progress: int = 0
    outputs: Optional[dict] = None
    stages: list[StageRunOut] = []


class ArtifactOut(BaseModel):
    id: str
    project_id: str
    job_id: Optional[str] = None
    type: str
    path: str
    validation: str
    revision_id: Optional[int] = None
    source_artifact_id: Optional[str] = None
    created_at: str


def options_to_json(options: JobOptions) -> str:
    return json.dumps(options.model_dump(), separators=(",", ":"))


def options_from_json(raw: str) -> dict:
    return json.loads(raw)
