import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from ..config import settings

CREATE_NEW_PROCESS_GROUP = 0x00000200


class ToolError(RuntimeError):
    pass


@dataclass
class ToolResult:
    script: str
    args: list
    returncode: int
    duration_s: float
    output: str = ""
    cancelled: bool = False
    timed_out: bool = False

    @property
    def ok(self) -> bool:
        return self.returncode == 0 and not self.timed_out and not self.cancelled


def _kill_tree(pid: int) -> None:
    try:
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(pid)],
            capture_output=True,
            check=False,
        )
    except OSError:
        pass


def run_tool(
    script: Path,
    args: list,
    cwd: Path,
    timeout: float,
    on_line: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
    poll_interval: float = 0.5,
) -> ToolResult:
    if not script.is_file():
        raise ToolError(f"suite tool not found: {script}")
    started = time.monotonic()
    proc = subprocess.Popen(
        [settings.suite_python, str(script), *[str(a) for a in args]],
        cwd=str(cwd),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=CREATE_NEW_PROCESS_GROUP,
    )
    collected: list[str] = []
    lock = threading.Lock()

    def reader() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.rstrip("\r\n")
            with lock:
                collected.append(line)
            if on_line is not None:
                try:
                    on_line(line)
                except Exception:
                    pass

    thread = threading.Thread(target=reader, daemon=True)
    thread.start()

    cancelled = False
    timed_out = False
    try:
        while True:
            code = proc.poll()
            if code is not None:
                break
            if cancel_event is not None and cancel_event.is_set():
                cancelled = True
                _kill_tree(proc.pid)
                proc.wait(timeout=30)
                break
            if time.monotonic() - started > timeout:
                timed_out = True
                _kill_tree(proc.pid)
                proc.wait(timeout=30)
                break
            time.sleep(poll_interval)
    finally:
        if proc.poll() is None:
            _kill_tree(proc.pid)
            try:
                proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                proc.kill()
        thread.join(timeout=10)

    with lock:
        output = "\n".join(collected)
    return ToolResult(
        script=script.name,
        args=[str(a) for a in args],
        returncode=proc.returncode if proc.returncode is not None else -1,
        duration_s=round(time.monotonic() - started, 3),
        output=output,
        cancelled=cancelled,
        timed_out=timed_out,
    )


def _tool(name: str) -> Path:
    return settings.tools_dir / name


def project_init(root: Path, name: str, platform: str, duration_s: float) -> ToolResult:
    return run_tool(
        _tool("project_init.py"),
        [str(root), "--name", name, "--platform", platform, "--duration", duration_s],
        cwd=settings.projects_root,
        timeout=settings.timeout_short,
    )


def project_state(project_root: Path, subcommand: str, extra: list | None = None) -> ToolResult:
    return run_tool(
        _tool("project_state.py"),
        [subcommand, "--project", str(project_root), *(extra or [])],
        cwd=project_root,
        timeout=settings.timeout_short,
    )


def probe_media(project_root: Path, on_line: Callable[[str], None] | None = None) -> ToolResult:
    return run_tool(
        _tool("probe_media.py"),
        ["--project", str(project_root)],
        cwd=project_root,
        timeout=settings.timeout_probe,
        on_line=on_line,
    )


def run_fast(
    project_root: Path,
    on_line: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
    duration_s: float = 45.0,
    pace: str = "medium",
    music_mode: str = "none",
    music_path: str | None = None,
    preset: str | None = None,
    platform: str = "instagram_reels",
) -> ToolResult:
    args = [
        "--project", str(project_root),
        "--duration", duration_s,
        "--pace", pace,
        "--reframe", "fit",
        "--platform", platform,
    ]
    if music_mode in {"licensed", "commercial"} and music_path:
        args += ["-m", str(music_path)]
        if music_mode == "licensed":
            args.append("--licensed")
        else:
            args.append("--commercial")
    if preset:
        args += ["--preset", preset]
    return run_tool(
        _tool("run_fast.py"),
        args,
        cwd=project_root,
        timeout=settings.timeout_run,
        on_line=on_line,
        cancel_event=cancel_event,
    )


def validate_artifacts(project_root: Path, files: list[Path]) -> ToolResult:
    return run_tool(
        _tool("validate_artifact.py"),
        [str(f) for f in files],
        cwd=project_root,
        timeout=settings.timeout_short,
    )


def qc_measure(
    project_root: Path,
    input_path: str | Path,
    on_line: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> ToolResult:
    return run_tool(
        _tool("qc_measure.py"),
        ["--project", str(project_root), "--input", str(input_path)],
        cwd=project_root,
        timeout=settings.timeout_probe,
        on_line=on_line,
        cancel_event=cancel_event,
    )


def require_ok(result: ToolResult, what: str) -> None:
    if result.cancelled:
        raise ToolError(f"{what}: cancelled")
    if result.timed_out:
        raise ToolError(f"{what}: timed out after {result.duration_s:.0f}s")
    if not result.ok:
        tail = "\n".join(result.output.strip().splitlines()[-15:])
        raise ToolError(f"{what}: exited {result.returncode}\n{tail}")
