import time
from dataclasses import dataclass

import httpx

from .registry import PROTOCOL_ANTHROPIC, PROTOCOL_OPENAI_CHAT
from .secrets import redact

PING_PROMPT = "Reply with the single word: ok"


@dataclass
class ProviderTestResult:
    ok: bool
    protocol: str
    base_url: str
    model: str
    http_status: int | None = None
    latency_ms: int | None = None
    reply_preview: str | None = None
    error_code: str | None = None
    error_message: str | None = None

    def as_dict(self) -> dict:
        return {
            "ok": self.ok,
            "protocol": self.protocol,
            "base_url": self.base_url,
            "model": self.model,
            "http_status": self.http_status,
            "latency_ms": self.latency_ms,
            "reply_preview": self.reply_preview,
            "error": (
                {"code": self.error_code, "message": self.error_message}
                if not self.ok
                else None
            ),
        }


def complete(
    protocol: str,
    api_key: str,
    base_url: str,
    model: str,
    system_prompt: str,
    history: list[dict],
    timeout: float = 60.0,
    max_tokens: int = 1200,
    images: list[bytes] | None = None,
    json_mode: bool = False,
) -> ProviderTestResult:
    import base64

    base = (base_url or "").rstrip("/")
    hist = [dict(m) for m in history]
    if images and hist:
        last_user_idx = max((i for i, m in enumerate(hist) if m.get("role") == "user"), default=None)
        if last_user_idx is not None:
            text = str(hist[last_user_idx].get("content") or "")
            imgs_b64 = [base64.b64encode(b).decode("ascii") for b in images]
            if protocol == PROTOCOL_ANTHROPIC:
                blocks: list[dict] = [
                    {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b}}
                    for b in imgs_b64
                ]
                blocks.append({"type": "text", "text": text})
                hist[last_user_idx]["content"] = blocks
            else:
                parts: list[dict] = [{"type": "text", "text": text}]
                parts += [
                    {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b}"}}
                    for b in imgs_b64
                ]
                hist[last_user_idx]["content"] = parts
    if protocol == PROTOCOL_ANTHROPIC:
        url = f"{base}/messages"
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        payload = {
            "model": model,
            "max_tokens": max_tokens,
            "system": system_prompt,
            "messages": hist,
        }
    elif protocol == PROTOCOL_OPENAI_CHAT:
        url = f"{base}/chat/completions"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": model,
            "messages": [{"role": "system", "content": system_prompt}, *hist],
            "max_tokens": max_tokens,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
    else:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="unknown_protocol", error_message=f"unsupported protocol: {protocol}",
        )

    try:
        response = httpx.post(url, headers=headers, json=payload, timeout=timeout)
        if (
            json_mode
            and protocol == PROTOCOL_OPENAI_CHAT
            and response.status_code == 400
            and "response_format" in (response.text or "")
            and payload.get("response_format") is not None
        ):
            payload.pop("response_format", None)
            response = httpx.post(url, headers=headers, json=payload, timeout=timeout)
    except httpx.ConnectError as exc:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="unreachable", error_message=_excerpt(redact(str(exc), api_key)),
        )
    except httpx.TimeoutException:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="timeout", error_message=f"no response within {timeout:.0f}s",
        )
    except httpx.HTTPError as exc:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="http_error", error_message=_excerpt(redact(str(exc), api_key)),
        )

    body = response.text or ""
    status = response.status_code
    if status == 200:
        return ProviderTestResult(
            ok=True, protocol=protocol, base_url=base_url, model=model,
            http_status=status, reply_preview=_excerpt(redact(_extract_reply(protocol, body), api_key), 100000),
        )
    code, message = _map_error(status, body)
    return ProviderTestResult(
        ok=False, protocol=protocol, base_url=base_url, model=model,
        http_status=status, error_code=code,
        error_message=_excerpt(redact(message, api_key), 2000),
    )


def _excerpt(text: str, limit: int = 300) -> str:
    return text[:limit].replace("\n", " ").strip()


def test_connection(
    provider_id: str,
    protocol: str,
    api_key: str,
    base_url: str,
    model: str,
    timeout: float = 20.0,
) -> ProviderTestResult:
    base = (base_url or "").rstrip("/")
    if protocol == PROTOCOL_ANTHROPIC:
        url = f"{base}/messages"
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        payload = {
            "model": model,
            "max_tokens": 16,
            "messages": [{"role": "user", "content": PING_PROMPT}],
        }
    elif protocol == PROTOCOL_OPENAI_CHAT:
        url = f"{base}/chat/completions"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": PING_PROMPT}],
            "max_tokens": 16,
        }
    else:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="unknown_protocol",
            error_message=f"unsupported protocol: {protocol}",
        )

    started = time.monotonic()
    try:
        response = httpx.post(url, headers=headers, json=payload, timeout=timeout)
    except httpx.ConnectError as exc:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="unreachable",
            error_message=_excerpt(redact(str(exc), api_key)),
        )
    except httpx.TimeoutException:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="timeout",
            error_message=f"no response within {timeout:.0f}s",
        )
    except httpx.HTTPError as exc:
        return ProviderTestResult(
            ok=False, protocol=protocol, base_url=base_url, model=model,
            error_code="http_error",
            error_message=_excerpt(redact(str(exc), api_key)),
        )

    latency_ms = int((time.monotonic() - started) * 1000)
    body = response.text or ""
    status = response.status_code

    if status == 200:
        reply = _extract_reply(protocol, body)
        return ProviderTestResult(
            ok=True, protocol=protocol, base_url=base_url, model=model,
            http_status=status, latency_ms=latency_ms,
            reply_preview=_excerpt(redact(reply, api_key), 120),
        )

    code, message = _map_error(status, body)
    return ProviderTestResult(
        ok=False, protocol=protocol, base_url=base_url, model=model,
        http_status=status, latency_ms=latency_ms,
        error_code=code,
        error_message=_excerpt(redact(message, api_key)),
    )


def _extract_reply(protocol: str, body: str) -> str:
    import json
    try:
        data = json.loads(body)
    except json.JSONDecodeError:
        return body
    if protocol == PROTOCOL_ANTHROPIC:
        blocks = data.get("content") or []
        for block in blocks:
            if block.get("type") == "text":
                return str(block.get("text") or "")
        return body
    choices = data.get("choices") or []
    if choices:
        content = (choices[0].get("message") or {}).get("content")
        if isinstance(content, list):
            parts: list[str] = []
            for block in content:
                if isinstance(block, dict):
                    txt = block.get("text")
                    if txt is None:
                        txt = block.get("content")
                    if txt:
                        parts.append(str(txt))
                elif isinstance(block, str):
                    parts.append(block)
            return "".join(parts)
        return str(content or "")
    return body


def _map_error(status: int, body: str) -> tuple[str, str]:
    detail = body.strip() or "(no body)"
    if status in (401, 403):
        hint = {
            401: "the key was rejected. Check that the key matches this endpoint - e.g. Z.ai "
                 "Coding Plan keys are separate from Standard API keys and are not valid for "
                 "general API use.",
            403: "access denied for this key or model. Check plan entitlements and regional access.",
        }[status]
        return f"http_{status}", f"{detail} - {hint}"
    if status == 404:
        return "http_404", f"{detail} - endpoint not found; check the base URL (wrong path or wrong protocol)."
    if status == 429:
        return "http_429", f"{detail} - rate limited or quota exhausted."
    if status == 400:
        return "http_400", f"{detail} - request rejected; check the model id exists for this endpoint."
    return f"http_{status}", detail
