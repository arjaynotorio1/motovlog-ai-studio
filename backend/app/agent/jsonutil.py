"""JSON helpers for LLM output: tolerant extraction and compact serialization."""
from __future__ import annotations

import json
import re
from typing import Any

_THINK_RE = re.compile(r"<think(?:ing)?[^>]*>.*?</think(?:ing)?\s*>", re.IGNORECASE | re.DOTALL)
_SELF_THINK_RE = re.compile(r"<think(?:ing)?[^>]*/>", re.IGNORECASE)


def strip_reasoning(text: str) -> str:
    if not text:
        return ""
    s = text.lstrip("\ufeff").strip()
    s = _THINK_RE.sub(" ", s)
    s = _SELF_THINK_RE.sub(" ", s)
    return s.strip()


def _unwrap_fences(text: str) -> str:
    s = text.strip()
    if s.startswith("```"):
        s = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
    return s.strip()


def find_json_dicts(text: str) -> list[dict]:
    dec = json.JSONDecoder()
    out: list[dict] = []
    i = 0
    while i < len(text):
        j = text.find("{", i)
        if j == -1:
            break
        try:
            obj, end = dec.raw_decode(text, j)
        except json.JSONDecodeError:
            i = j + 1
            continue
        if isinstance(obj, dict):
            out.append(obj)
        i = max(end, j + 1)
    return out


def extract_json_dict(text: str, key_hints: tuple[str, ...] = ()) -> dict | None:
    """Return the best JSON object from a possibly noisy model reply.

    Handles prose before/after the JSON, markdown fences, <think> blocks,
    duplicate concatenated JSON objects and truncated one-line outputs.
    """
    raw = strip_reasoning(text or "")
    if not raw:
        return None
    cleaned = _unwrap_fences(raw)
    candidates: list[dict] = []
    for attempt in (cleaned, raw):
        try:
            data = json.loads(attempt)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            candidates.append(data)
    if not candidates:
        candidates = find_json_dicts(cleaned) + find_json_dicts(raw)
    if not candidates:
        return None
    if key_hints:
        for d in candidates:
            if any(k in d for k in key_hints):
                return d
    return candidates[0]


def compact_json(obj: Any, limit: int | None = None) -> str:
    try:
        text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), default=str)
    except (TypeError, ValueError):
        text = str(obj)
    if limit is not None and len(text) > limit:
        return text[: max(0, limit)] + " ...(truncated)"
    return text


def clip_text(value: Any, limit: int) -> str:
    s = str(value or "")
    if len(s) <= limit:
        return s
    return s[: max(0, limit - 1)] + "…"
