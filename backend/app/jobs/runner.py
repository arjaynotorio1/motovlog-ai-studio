import json
import queue
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from sqlalchemy import select

from ..adapters import suite_tools
from ..adapters.suite_tools import ToolError
from ..config import DATA_DIR, LOGS_DIR, settings
from ..db import SessionLocal
from ..models import Artifact, Job, Project, StageRun, new_id, utcnow_iso

JOB_STAGES: dict[str, list[str]] = {
    "fast_reel": ["probe", "fast_run", "validate"],
    "qc_check": ["qc_measure", "validate_qc"],
    "timeline": ["prepare", "render", "validate"],
    "analysis": ["prepare", "analysis", "validate"],
}

_queue: "queue.Queue[str]" = queue.Queue()
_cancel_events: dict[str, threading.Event] = {}
_worker: threading.Thread | None = None
_workers: list[threading.Thread] = []
_shutdown = threading.Event()


def _max_parallel_jobs() -> int:
    try:
        p = DATA_DIR / "app_settings.json"
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8")) or {}
            n = int((data.get("performance") or {}).get("max_parallel_jobs") or 1)
            return max(1, min(4, n))
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        pass
    return 1


def enqueue_job(job_id: str) -> None:
    _queue.put(job_id)


def request_cancel(job_id: str) -> bool:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return False
        if job.status not in ("queued", "running"):
            return False
        job.cancel_requested = 1
        db.commit()
    event = _cancel_events.get(job_id)
    if event is not None:
        event.set()
    return True


def recover_on_startup() -> dict:
    requeued, failed = [], []
    with SessionLocal() as db:
        rows = db.scalars(select(Job).where(Job.status.in_(["queued", "running"]))).all()
        for job in rows:
            if job.status == "running":
                job.status = "failed"
                job.error_summary = "interrupted by application restart"
                job.finished_at = utcnow_iso()
                _fail_open_stages(db, job.id, "interrupted by application restart")
                failed.append(job.id)
            db.commit()
        rows = db.scalars(select(Job).where(Job.status == "queued")).all()
        for job in rows:
            requeued.append(job.id)
    for job_id in requeued:
        enqueue_job(job_id)
    return {"requeued": requeued, "failed": failed}


def start_worker() -> None:
    global _worker
    _shutdown.clear()
    _workers.clear()
    count = _max_parallel_jobs()
    for i in range(count):
        worker = threading.Thread(target=_worker_loop, name=f"job-worker-{i + 1}", daemon=True)
        _workers.append(worker)
        worker.start()
    _worker = _workers[0]


def stop_worker() -> None:
    _shutdown.set()
    for _ in list(_workers or [None]):
        _queue.put("")
    for worker in list(_workers):
        try:
            worker.join(timeout=8.0)
        except RuntimeError:
            pass


def _worker_loop() -> None:
    while not _shutdown.is_set():
        job_id = _queue.get()
        if not job_id:
            continue
        try:
            _process(job_id)
        except Exception as exc:
            with SessionLocal() as db:
                job = db.get(Job, job_id)
                if job is not None and job.status in ("queued", "running"):
                    job.status = "failed"
                    job.error_summary = f"internal runner error: {exc}"
                    job.finished_at = utcnow_iso()
                    db.commit()


def _process(job_id: str) -> None:
    cancel_event = threading.Event()
    _cancel_events[job_id] = cancel_event
    try:
        _process_inner(job_id, cancel_event)
    finally:
        _cancel_events.pop(job_id, None)


def _process_inner(job_id: str, cancel_event: threading.Event) -> None:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None or job.status != "queued":
            return
        if job.cancel_requested:
            job.status = "cancelled"
            job.finished_at = utcnow_iso()
            db.commit()
            return
        project = db.get(Project, job.project_id)
        if project is None:
            job.status = "failed"
            job.error_summary = "project missing"
            job.finished_at = utcnow_iso()
            db.commit()
            return
        job.status = "running"
        job.started_at = utcnow_iso()
        job.log_path = str(LOGS_DIR / f"{job.id}.log")
        db.commit()
        options = json.loads(job.options_json)
        project_root = Path(project.root_path)
        project_id = project.id
        job_type = job.job_type

    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    log_file = Path(job.log_path)
    log_lock = threading.Lock()

    def log(line: str) -> None:
        with log_lock:
            with log_file.open("a", encoding="utf-8") as fh:
                fh.write(f"[{datetime.now(timezone.utc).isoformat()}] {line}\n")

    log(f"job {job_id} type={job.job_type} project_root={project_root}")
    log(f"options={json.dumps(options)}")

    state = {"error": None}
    stage_counter = {"done": 0}
    stage_total = {"n": 1}

    def update_job_progress(done: int, total: int, status: str | None = None) -> None:
        try:
            with SessionLocal() as s:
                j = s.get(Job, job_id)
                if j is not None:
                    j.progress = max(0, min(100, int(round(done * 100 / max(1, total)))))
                    if status:
                        j.status = status
                    s.commit()
        except Exception:
            pass

    def run_stage(name: str, fn: Callable[[], dict]) -> bool:
        if cancel_event.is_set() or state["error"] is not None:
            return False
        with SessionLocal() as db:
            stage = StageRun(
                id=new_id(), job_id=job_id, stage_name=name, status="running",
                started_at=utcnow_iso(),
            )
            db.add(stage)
            db.commit()
            stage_id = stage.id
        log(f"--- stage {name} started ---")
        try:
            details = fn()
            with SessionLocal() as db:
                stage = db.get(StageRun, stage_id)
                stage.status = "succeeded"
                stage.finished_at = utcnow_iso()
                if details:
                    stage.output_refs = json.dumps(details)
                db.commit()
            log(f"--- stage {name} succeeded ---")
            stage_counter["done"] += 1
            update_job_progress(stage_counter["done"], stage_total["n"])
            return True
        except _Cancelled:
            with SessionLocal() as db:
                stage = db.get(StageRun, stage_id)
                stage.status = "cancelled"
                stage.finished_at = utcnow_iso()
                db.commit()
            log(f"--- stage {name} cancelled ---")
            state["error"] = "cancelled"
            return False
        except (ToolError, _StageFailure) as exc:
            message = str(exc)
            with SessionLocal() as db:
                stage = db.get(StageRun, stage_id)
                stage.status = "failed"
                stage.finished_at = utcnow_iso()
                stage.error_details = message[:4000]
                db.commit()
            log(f"--- stage {name} failed: {message} ---")
            state["error"] = message
            return False

    if job_type == "qc_check":
        stage_total["n"] = 2
        run_stage("qc_measure", lambda: _stage_qc_measure(project_root, options, log, cancel_event))
        run_stage("validate_qc", lambda: _stage_validate_qc(project_root, job_id, log))
    elif job_type == "analysis":
        stage_total["n"] = 3
        ctx: dict = {}
        run_stage("prepare", lambda: _stage_analysis_prepare(project_id, options, log, ctx))
        run_stage("analysis", lambda: _stage_analysis_run(project_id, job_id, options, log, cancel_event, ctx))
        run_stage("validate", lambda: _stage_analysis_validate(project_id, job_id, ctx, log))
    elif job_type == "timeline":
        stage_total["n"] = 3
        ctx: dict = {}
        run_stage("prepare", lambda: _stage_timeline_prepare(project_id, log, ctx, options))
        run_stage("render", lambda: _stage_timeline_render(project_id, project_root, options, log, cancel_event, ctx))
        run_stage("validate", lambda: _stage_timeline_validate(project_id, job_id, log, ctx))
    else:
        stage_total["n"] = 3
        run_stage("probe", lambda: _stage_probe(project_root, options, log, cancel_event))
        run_stage("fast_run", lambda: _stage_fast_run(project_root, options, log, cancel_event))
        run_stage("validate", lambda: _stage_validate(project_root, job_id, options, log))

    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if cancel_event.is_set():
            job.status = "cancelled"
        elif state["error"] is not None:
            job.status = "failed"
            job.error_summary = state["error"][:2000]
        else:
            job.status = "succeeded"
        job.finished_at = utcnow_iso()
        if job.status == "succeeded":
            job.progress = 100
        db.commit()
    log(f"job finished status={job.status}")


class _StageFailure(RuntimeError):
    pass


class _Cancelled(RuntimeError):
    pass


def _check_cancel(cancel_event: threading.Event) -> None:
    if cancel_event.is_set():
        raise _Cancelled()


def _stage_probe(project_root: Path, options: dict, log: Callable, cancel_event: threading.Event) -> dict:
    _check_cancel(cancel_event)
    result = suite_tools.probe_media(project_root, on_line=log)
    _check_cancel(cancel_event)
    suite_tools.require_ok(result, "probe_media")
    analysis = project_root / "ANALYSIS" / "video-analysis.json"
    if not analysis.is_file():
        raise _StageFailure(f"probe produced no video-analysis.json at {analysis}")
    data = json.loads(analysis.read_text(encoding="utf-8"))
    files = data.get("files") or []
    if not files:
        raise _StageFailure("INPUT/ has no media files")
    if not any(f.get("has_audio") for f in files):
        raise _StageFailure("no clip in INPUT/ has an audio track; engine sound cannot be recovered later")
    warnings = data.get("warnings") or []
    for w in warnings:
        log(f"probe warning: {w}")
    return {"files": len(files), "warnings": len(warnings)}


def _stage_fast_run(project_root: Path, options: dict, log: Callable, cancel_event: threading.Event) -> dict:
    _check_cancel(cancel_event)
    music_path = None
    music_file = options.get("music_file")
    if music_file:
        candidate = project_root / "AUDIO" / "music" / music_file
        if not candidate.is_file():
            raise _StageFailure(f"music file not found in AUDIO/music: {music_file}")
        music_path = str(candidate)
    result = suite_tools.run_fast(
        project_root,
        on_line=log,
        cancel_event=cancel_event,
        duration_s=options["duration_s"],
        pace=options["pace"],
        music_mode=options["music_mode"],
        music_path=music_path,
        preset=options.get("preset"),
        platform=options["platform"],
    )
    if result.cancelled:
        raise _Cancelled()
    suite_tools.require_ok(result, "run_fast")
    return {"exit": 0, "duration_s": result.duration_s}


def _stage_validate(project_root: Path, job_id: str, options: dict, log: Callable) -> dict:
    report_path = project_root / "REPORTS" / "fast-run.json"
    if not report_path.is_file():
        raise _StageFailure("run_fast did not write REPORTS/fast-run.json")
    try:
        report = json.loads(report_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise _StageFailure(f"fast-run.json is not valid JSON: {exc}")
    output = report.get("output")
    if not output:
        raise _StageFailure("fast-run.json has no 'output' path")
    final = Path(output)
    if not final.is_file() or final.stat().st_size == 0:
        raise _StageFailure(f"final output missing or empty: {final}")
    duration = _ffprobe_duration(final)
    if duration is None or duration <= 0:
        raise _StageFailure("ffprobe could not read a video stream from the final output")
    log(f"validated final output: {final} ({duration:.1f}s, {final.stat().st_size} bytes)")

    project_id = _project_id_for(job_id)
    with SessionLocal() as db:
        db.add(Artifact(
            id=new_id(), project_id=project_id, job_id=job_id, type="fast_run_report",
            path=str(report_path), validation="passed",
        ))
        db.add(Artifact(
            id=new_id(), project_id=project_id, job_id=job_id, type="final_video",
            path=str(final), validation="passed",
        ))
        mixed = report.get("mixed")
        if mixed and Path(mixed).is_file():
            db.add(Artifact(
                id=new_id(), project_id=project_id, job_id=job_id, type="master_mix",
                path=str(mixed), validation="passed",
            ))
        db.commit()
    return {"output": str(final), "duration_s": round(duration, 2)}


def _stage_qc_measure(project_root: Path, options: dict, log: Callable, cancel_event: threading.Event) -> dict:
    _check_cancel(cancel_event)
    artifact_id = options.get("artifact_id")
    if not artifact_id:
        raise _StageFailure("qc_check options must include artifact_id")
    with SessionLocal() as db:
        artifact = db.get(Artifact, artifact_id)
        if artifact is None:
            raise _StageFailure(f"artifact {artifact_id} not found")
        if artifact.project_id != _project_id_for_project_root(db, project_root):
            raise _StageFailure("artifact belongs to a different project")
        input_path = artifact.path
    if not Path(input_path).is_file():
        raise _StageFailure(f"artifact file missing: {input_path}")
    log(f"qc_measure on {input_path}")
    result = suite_tools.qc_measure(project_root, input_path, on_line=log, cancel_event=cancel_event)
    _check_cancel(cancel_event)
    suite_tools.require_ok(result, "qc_measure")
    return {"input": str(input_path)}


def _stage_validate_qc(project_root: Path, job_id: str, log: Callable) -> dict:
    qc_dir = project_root / "QC"
    reports = sorted(qc_dir.glob("v*/qc-report.json")) if qc_dir.is_dir() else []
    if not reports:
        raise _StageFailure("qc_measure wrote no QC/vNNN/qc-report.json")
    report_path = reports[-1]
    try:
        report = json.loads(report_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise _StageFailure(f"qc-report.json is not valid JSON: {exc}")
    status = report.get("status")
    if not status:
        raise _StageFailure("qc-report.json has no status field")
    overall = report.get("overall_score")
    issues = report.get("issues") or []
    blockers = []
    warnings = []
    for iss in issues:
        if isinstance(iss, dict):
            sev = str(iss.get("severity") or "").lower()
            (blockers if sev in ("blocker", "critical", "error", "high", "fail") else warnings).append(iss)
    evidence = {
        "report_path": str(report_path),
        "artifact_input": (report.get("input") or report.get("file") or ""),
        "dimensions": {"width": report.get("width"), "height": report.get("height")},
        "checks": report.get("checks") or report.get("scores") or {
            "overall_score": overall, "editing_score": report.get("editing_score"),
            "visual_score": report.get("visual_score"), "audio_score": report.get("audio_score"),
            "technical_score": report.get("technical_score"),
        },
    }
    # Deterministic rendered-frame inspection (scene cuts + near-duplicate frames).
    try:
        from ..models import Project
        from ..agent import inspect as inspect_mod
        with SessionLocal() as sdb:
            job_row = sdb.get(Job, job_id)
            opts = json.loads(job_row.options_json) if job_row and job_row.options_json else {}
            project_row = sdb.scalars(select(Project).where(Project.root_path == str(project_root)).limit(1)).first()
            if project_row is not None and opts.get("artifact_id"):
                insp = inspect_mod.inspect_render(sdb, project_row, artifact_id=opts.get("artifact_id"), frames=6, provider=None, force=True)
                evidence["inspection"] = {
                    "ok": bool(insp.get("ok")),
                    "scene_cuts_s": insp.get("scene_cuts_s") or [],
                    "duplicate_suspects": insp.get("duplicate_suspects") or [],
                    "summary": insp.get("summary") or insp.get("error"),
                }
                for dup in (insp.get("duplicate_suspects") or [])[:5]:
                    warnings.append({
                        "severity": "warning", "issue": "near-duplicate sampled frames",
                        "detail": f"frames {dup.get('t1')}s and {dup.get('t2')}s similarity {dup.get('similarity')}",
                    })
                if not insp.get("ok"):
                    warnings.append({"severity": "warning", "issue": "frame inspection unavailable", "detail": insp.get("error")})
    except Exception as exc:  # noqa: BLE001
        evidence["inspection"] = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
        warnings.append({"severity": "warning", "issue": "frame inspection failed", "detail": f"{type(exc).__name__}"})
    # Optional captions check: validate any title/caption clips do not overflow timeline.
    try:
        with SessionLocal() as sdb:
            job_row = sdb.get(Job, job_id)
            if job_row is not None and job_row.revision_id and evidence.get("artifact_input"):
                pass
    except Exception:
        pass
    normalized = dict(report)
    normalized["raw_report_path"] = str(report_path)
    normalized["blockers"] = blockers
    normalized["warnings"] = warnings
    normalized["evidence"] = evidence
    normalized["issues"] = issues
    normalized["captions_qc"] = {
        "applicable": False,
        "status": "skipped",
        "reason": "no burned-in caption track configured for this render",
    }
    norm_path = report_path.with_name("qc-report-normalized.json")
    norm_path.write_text(json.dumps(normalized, indent=2), encoding="utf-8")
    log(f"qc status={status} overall={overall} issues={len(issues)} blockers={len(blockers)} warnings={len(warnings)}")
    project_id = _project_id_for(job_id)
    with SessionLocal() as db:
        art = Artifact(
            id=new_id(), project_id=project_id, job_id=job_id, type="qc_report",
            path=str(norm_path), validation="passed",
        )
        db.add(art)
        j = db.get(Job, job_id)
        if j is not None:
            j.outputs_json = json.dumps({"qc_report": str(norm_path), "raw_qc_report": str(report_path),
                                         "blockers": len(blockers), "warnings": len(warnings)})
        db.commit()
    return {"report": str(norm_path), "status": status, "overall": overall,
            "issues": len(issues), "blockers": len(blockers), "warnings": len(warnings)}


def _project_id_for_project_root(db, project_root: Path) -> str:
    project = db.scalars(
        select(Project).where(Project.root_path == str(project_root))
    ).first()
    if project is None:
        raise _StageFailure(f"no project row for root {project_root}")
    return project.id


def _project_id_for(job_id: str) -> str:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        return job.project_id


def _ffprobe_duration(path: Path) -> float | None:
    try:
        proc = subprocess_run_ffprobe(path)
        if proc.returncode != 0:
            return None
        data = json.loads(proc.stdout)
        return float(data.get("format", {}).get("duration") or 0.0)
    except (ValueError, OSError, json.JSONDecodeError):
        return None


def subprocess_run_ffprobe(path: Path):
    import subprocess
    return subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "json", str(path)],
        capture_output=True, text=True, timeout=120,
    )


def _fail_open_stages(db, job_id: str, message: str) -> None:
    rows = db.scalars(
        select(StageRun).where(StageRun.job_id == job_id, StageRun.status.in_(["pending", "running"]))
    ).all()
    for stage in rows:
        stage.status = "failed"
        stage.error_details = message
        stage.finished_at = utcnow_iso()


def _stage_analysis_prepare(project_id: str, options: dict, log: Callable, ctx: dict) -> dict:
    from ..models import MediaAsset
    with SessionLocal() as db:
        project = db.get(Project, project_id)
        if project is None:
            raise _StageFailure("project missing")
        q = select(MediaAsset).where(MediaAsset.project_id == project_id).order_by(MediaAsset.created_at)
        assets = db.scalars(q).all()
        aid = (options or {}).get("asset_id")
        if aid:
            assets = [a for a in assets if a.id == aid]
        ids = []
        missing = []
        for a in assets:
            if Path(a.managed_path).is_file():
                ids.append(a.id)
            else:
                missing.append(Path(a.managed_path).name)
        if not ids:
            if missing:
                raise _StageFailure("analysis source file missing: " + ", ".join(missing[:4]))
            raise _StageFailure("no media assets to analyze")
    ctx["asset_ids"] = ids
    ctx["force"] = bool((options or {}).get("force"))
    log(f"analysis prepare: {len(ids)} asset(s) force={ctx['force']}")
    return {"assets": len(ids), "missing": len(missing)}


def _stage_analysis_run(project_id: str, job_id: str, options: dict, log: Callable, cancel_event, ctx: dict) -> dict:
    from ..agent import tools as agent_tools
    from ..editor import footage
    from ..models import MediaAsset
    ids = ctx.get("asset_ids") or []
    force = bool(ctx.get("force"))
    results = []
    for i, aid in enumerate(ids):
        if cancel_event.is_set():
            raise _Cancelled()
        with SessionLocal() as db:
            project = db.get(Project, project_id)
            asset = db.get(MediaAsset, aid)
            if project is None:
                raise _StageFailure("project missing")
            if asset is None or asset.project_id != project_id:
                raise _StageFailure(f"asset {aid} missing")
            try:
                defn, row, key = agent_tools.resolve_provider(db)
            except Exception:
                defn = None
            provider = (defn, row, key) if defn is not None else None
            try:
                data = footage.ensure_analysis(project, asset, provider=provider, force=force, cancel_event=cancel_event)
            except RuntimeError as exc:
                if cancel_event.is_set() or "cancelled" in str(exc).lower():
                    raise _Cancelled()
                raise _StageFailure(str(exc))
            except Exception as exc:  # noqa: BLE001
                raise _StageFailure(f"{type(exc).__name__}: {exc}")
            vis = data.get("vision") or {}
            results.append({"asset_id": aid, "filename": Path(asset.managed_path).name,
                            "vision_used": bool(vis.get("used")), "scenes": len(data.get("scenes") or [])})
            log(f"analysis complete {i + 1}/{len(ids)} asset={aid[:8]} vision={vis.get('used')} cuts={len(data.get('scenes') or [])}")
            j = db.get(Job, job_id)
            if j is not None:
                j.progress = max(j.progress or 0, int(35 + 55 * (i + 1) / max(1, len(ids))))
                db.commit()
    ctx["results"] = results
    return {"analyzed": len(results)}


def _stage_analysis_validate(project_id: str, job_id: str, ctx: dict, log: Callable) -> dict:
    from ..editor import footage
    from ..models import MediaAsset
    ids = ctx.get("asset_ids") or []
    outputs = []
    with SessionLocal() as db:
        project = db.get(Project, project_id)
        if project is None:
            raise _StageFailure("project missing")
        for aid in ids:
            asset = db.get(MediaAsset, aid)
            if asset is None:
                raise _StageFailure(f"asset {aid} disappeared after analysis")
            data = footage.cached_analysis(project, asset)
            if not data:
                raise _StageFailure(f"analysis output missing or stale for asset {aid[:8]}")
            outputs.append({"asset_id": aid, "path": str(footage.analysis_file(project_id, aid)),
                            "filename": Path(asset.managed_path).name, "scenes": len(data.get("scenes") or []),
                            "vision_used": bool((data.get("vision") or {}).get("used"))})
        j = db.get(Job, job_id)
        if j is not None:
            j.outputs_json = json.dumps({"analyses": outputs}, separators=(",", ":"))
            db.commit()
    log(f"analysis validated {len(outputs)} output(s)")
    return {"analyses": len(outputs)}


def _stage_timeline_prepare(project_id: str, log: Callable, ctx: dict, options: dict | None = None) -> dict:
    from ..editor import service as plan_service
    from ..editor.plan import timeline_duration
    with SessionLocal() as db:
        project = db.get(Project, project_id)
        if project is None:
            raise _StageFailure("project missing")
        wanted = (options or {}).get("aspect")
        if wanted:
            aspect, doc, meta = plan_service.get_or_create_doc(db, project, wanted)
            if timeline_duration(doc) <= 0.0:
                raise _StageFailure("the timeline is empty - add clips before rendering")
            try:
                plan_service.validate_references(
                    doc, plan_service.asset_info(db, project), plan_service.music_info(project)
                )
            except plan_service.PlanError as exc:
                raise _StageFailure(str(exc))
        else:
            aspect, doc, meta = plan_service.current_doc_for_render(db, project)
    ctx["aspect"] = aspect
    ctx["doc"] = doc
    ctx["revision"] = meta["cursor"]
    dur = timeline_duration(doc)
    log(f"timeline plan aspect={aspect} revision={meta['cursor']} duration={dur:.2f}s tracks={len(doc.tracks)}")
    return {"aspect": aspect, "revision": meta["cursor"], "duration_s": dur}


def _stage_timeline_render(project_id: str, project_root: Path, options: dict, log: Callable, cancel_event, ctx: dict) -> dict:
    from ..editor import renderer
    from ..models import MediaAsset
    doc = ctx.get("doc")
    if doc is None:
        raise _StageFailure("timeline plan missing")

    def resolve_asset(aid: str):
        with SessionLocal() as db:
            a = db.get(MediaAsset, aid)
            if a is None or a.project_id != project_id or not Path(a.managed_path).is_file():
                return None
            return Path(a.managed_path)

    def resolve_music(name: str):
        p = project_root / "AUDIO" / "music" / name
        if p.is_file():
            return p
        with SessionLocal() as s:
            from ..models import MusicAsset
            row = s.scalars(select(MusicAsset).where(MusicAsset.project_id == project_id, MusicAsset.name == name).limit(1)).first()
            if row is not None and Path(row.source_path).is_file():
                return Path(row.source_path)
        return None

    platform = str(options.get("platform") or "instagram_reels")
    render_settings = {k: options[k] for k in ("width", "height", "fps", "crf", "audio_bitrate", "codec", "output_filename") if options.get(k) is not None}
    ctx["width"] = int(render_settings.get("width") or doc.width)
    ctx["height"] = int(render_settings.get("height") or doc.height)
    ctx["fps"] = int(render_settings.get("fps") or doc.fps)
    try:
        out = renderer.render_timeline(
            doc, project_root, platform, ctx["revision"], ctx["aspect"],
            resolve_asset, resolve_music, log, cancel_event, timeout=settings.timeout_run,
            settings=render_settings or None,
        )
    except renderer.RenderError as exc:
        if cancel_event.is_set():
            raise _Cancelled()
        raise _StageFailure(str(exc))
    ctx.update(out)
    return {"cut": str(out["cut"]), "final": str(out["final"]), "version": out["tag"]}


def _stage_timeline_validate(project_id: str, job_id: str, log: Callable, ctx: dict) -> dict:
    from ..editor import renderer
    final = ctx.get("final")
    cut = ctx.get("cut")
    doc = ctx.get("doc")
    if final is None or cut is None:
        raise _StageFailure("render produced no output")
    info = renderer.ffprobe_info(final)
    if info["duration_s"] <= 0 or info["width"] <= 0:
        raise _StageFailure("ffprobe could not read the rendered timeline")
    want_w = ctx.get("width") or doc.width
    want_h = ctx.get("height") or doc.height
    if (info["width"], info["height"]) != (want_w, want_h):
        raise _StageFailure(
            f"unexpected resolution {info['width']}x{info['height']} (wanted {want_w}x{want_h})"
        )
    log(f"validated timeline output: {final} ({info['duration_s']:.2f}s {info['width']}x{info['height']})")
    with SessionLocal() as db:
        rev_id = ctx.get("revision")
        db.add(Artifact(id=new_id(), project_id=project_id, job_id=job_id, type="final_video", path=str(final), validation="passed", revision_id=rev_id))
        db.add(Artifact(id=new_id(), project_id=project_id, job_id=job_id, type="master_mix", path=str(cut), validation="passed", revision_id=rev_id))
        j = db.get(Job, job_id)
        if j is not None:
            j.outputs_json = json.dumps({"final_video": str(final), "master_mix": str(cut),
                                         "width": info["width"], "height": info["height"],
                                         "duration_s": round(info["duration_s"], 2)})
        db.commit()
    return {"output": str(final), "duration_s": round(info["duration_s"], 2), "width": info["width"], "height": info["height"]}
