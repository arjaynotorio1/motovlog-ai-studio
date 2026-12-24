"""Local-origin request protection and filesystem boundary helpers.

The app binds to loopback, but loopback alone does not stop a malicious web
page in the user's browser from issuing cross-origin requests to localhost.
This module validates Host/Origin/Fetch-Metadata headers on /api requests and
provides normalized containment helpers used by filesystem operations.
"""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlsplit


def _allowed_hostnames() -> set[str]:
    allowed = {"127.0.0.1", "localhost", "::1"}
    if os.getenv("STUDIO_ALLOW_TEST_HOST", "") == "1":
        allowed.add("testserver")
    return allowed


def parse_host_header(host_header: str | None) -> tuple[str, int | None] | None:
    raw = (host_header or "").strip()
    if not raw:
        return None
    if raw.startswith("["):
        end = raw.find("]")
        if end < 0:
            return None
        hostname = raw[1:end].lower()
        rest = raw[end + 1:]
        if rest.startswith(":"):
            if not rest[1:].isdigit():
                return None
            port = int(rest[1:])
        elif rest:
            return None
        else:
            port = None
    else:
        if raw.count(":") > 1:
            return None
        if ":" in raw:
            hostname, port_s = raw.rsplit(":", 1)
            if not port_s.isdigit():
                return None
            port = int(port_s)
        else:
            hostname, port = raw, None
        hostname = hostname.lower()
    if port is not None and not (1 <= port <= 65535):
        return None
    if not hostname:
        return None
    return hostname, port


def host_allowed(host_header: str | None) -> bool:
    parsed = parse_host_header(host_header)
    return bool(parsed and parsed[0] in _allowed_hostnames())


def origin_allowed(origin: str | None, host_header: str | None, extra_origins: list[str] | tuple[str, ...] = ()) -> bool:
    if not origin:
        return True
    o = origin.strip()
    if not o or o.lower() == "null":
        return False
    try:
        parsed = urlsplit(o)
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        return False
    origin_norm = f"{parsed.scheme}://{parsed.netloc.lower()}"
    # Same-origin requests against a valid local Host header.
    host_parsed = parse_host_header(host_header)
    if host_parsed and host_parsed[0] in _allowed_hostnames() and host_parsed[1] is not None:
        host_netloc = f"{host_parsed[0]}:{host_parsed[1]}" if ":" not in host_parsed[0] else f"[{host_parsed[0]}]:{host_parsed[1]}"
        if origin_norm == f"{parsed.scheme}://{host_netloc}".lower():
            return True
    # Explicitly configured local dev origins (Vite etc).
    for allowed in extra_origins or ():
        if origin_norm == str(allowed).strip().rstrip("/").lower():
            return True
    return False


def _origin_from_referer(referer: str | None) -> str | None:
    if not referer:
        return None
    try:
        p = urlsplit(referer)
        if p.scheme in ("http", "https") and p.netloc:
            return f"{p.scheme}://{p.netloc}"
    except ValueError:
        pass
    return None


def validate_local_request(
    method: str,
    headers: dict | object,
    extra_origins: list[str] | tuple[str, ...] = (),
) -> tuple[int, str, str] | None:
    """Returns (status, code, message) when a request must be rejected."""
    def get(name: str) -> str | None:
        try:
            return headers.get(name)  # type: ignore[union-attr]
        except AttributeError:
            return None

    host = get("host")
    if not host_allowed(host):
        return 400, "bad_host", "Host header must target the local application (localhost or 127.0.0.1)"
    origin = get("origin")
    if origin is not None and not origin_allowed(origin, host, extra_origins):
        return 403, "bad_origin", "cross-origin browser requests to the local API are not allowed"
    sfs = (get("sec-fetch-site") or "").strip().lower()
    if sfs == "cross-site":
        return 403, "cross_site_blocked", "cross-site browser requests to the local API are not allowed"
    if (method or "GET").upper() in ("POST", "PUT", "PATCH", "DELETE"):
        if not origin:
            ref_origin = _origin_from_referer(get("referer"))
            if ref_origin and not origin_allowed(ref_origin, host, extra_origins):
                return 403, "bad_referer", "cross-origin browser requests to the local API are not allowed"
    return None


def safe_resolve(path: str | os.PathLike) -> Path:
    return Path(path).expanduser().resolve()


def is_within(path: str | os.PathLike, root: str | os.PathLike) -> bool:
    """Resolved containment with case-normalization on Windows (follows links/junctions)."""
    try:
        child = str(Path(path).expanduser().resolve())
        parent = str(Path(root).expanduser().resolve())
        if os.name == "nt":
            child, parent = os.path.normcase(child), os.path.normcase(parent)
        return os.path.commonpath([child, parent]) == parent
    except (OSError, ValueError):
        return False
