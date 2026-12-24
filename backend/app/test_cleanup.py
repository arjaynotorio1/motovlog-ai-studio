"""Safe cleanup for disposable pytest session folders.

Only directories directly under a `test-run` root whose names match the
8-hex session format created by backend/tests/conftest.py are eligible.
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

SESSION_RE = re.compile(r"^[0-9a-f]{8}$")


def _dir_size(path: Path) -> tuple[int, int]:
    files = 0
    size = 0
    for p in path.rglob("*"):
        if p.is_file():
            try:
                files += 1
                size += p.stat().st_size
            except OSError:
                pass
    return files, size


def list_disposable_test_dirs(test_run_root: str | Path) -> list[dict]:
    root = Path(test_run_root).expanduser().resolve()
    if root.name.lower() != "test-run" or not root.is_dir():
        raise ValueError("cleanup root must be an existing folder named 'test-run'")
    out = []
    for child in sorted(root.iterdir(), key=lambda p: p.name):
        if child.is_symlink() or not child.is_dir() or not SESSION_RE.fullmatch(child.name):
            continue
        try:
            resolved = child.resolve()
            resolved.relative_to(root)
        except (OSError, ValueError):
            continue
        files, size = _dir_size(child)
        out.append({"name": child.name, "path": str(resolved), "files": files, "size_bytes": size, "mtime": child.stat().st_mtime})
    return out


def cleanup_test_run(test_run_root: str | Path, *, delete: bool = False, keep_latest: int = 0) -> dict:
    entries = list_disposable_test_dirs(test_run_root)
    keep_latest = max(0, int(keep_latest or 0))
    entries_sorted = sorted(entries, key=lambda e: (e["mtime"], e["name"]))
    keep = {e["name"] for e in entries_sorted[-keep_latest:]} if keep_latest else set()
    candidates = [e for e in entries_sorted if e["name"] not in keep]
    deleted = []
    if delete:
        root = Path(test_run_root).expanduser().resolve()
        for e in candidates:
            target = Path(e["path"])
            try:
                target.resolve().relative_to(root)
                if target.parent != root or target.is_symlink() or not SESSION_RE.fullmatch(target.name):
                    continue
                shutil.rmtree(target)
                deleted.append(e["name"])
            except (OSError, ValueError):
                pass
    return {
        "root": str(Path(test_run_root).expanduser().resolve()),
        "sessions_found": len(entries),
        "total_files": sum(e["files"] for e in entries),
        "total_size_bytes": sum(e["size_bytes"] for e in entries),
        "kept_latest": sorted(keep),
        "candidates": len(candidates),
        "deleted": deleted,
        "delete_requested": bool(delete),
        "entries": entries,
    }


def write_manifest(report: dict, path: str | Path) -> Path:
    p = Path(path).expanduser()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return p
