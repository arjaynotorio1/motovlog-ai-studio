from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import settings
from .db import Base, engine
from .jobs import runner
from .jobs import scheduler
from .security import validate_local_request
from .api import routes_artifacts, routes_chat, routes_edit_plan, routes_health, routes_jobs, routes_media, routes_media_ext, routes_media_library, routes_projects, routes_publish, routes_settings, routes_system


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(engine)
    recovery = runner.recover_on_startup()
    publish_recovery = scheduler.recover_on_startup()
    runner.start_worker()
    scheduler.start_scheduler()
    app.state.recovery = {**recovery, "publish": publish_recovery}
    yield
    runner.stop_worker()
    scheduler.stop_scheduler()


app = FastAPI(title="Motovlog AI Studio", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def local_request_guard(request: Request, call_next):
    if request.url.path.startswith("/api/"):
        rejection = validate_local_request(request.method, request.headers, settings.cors_origins)
        if rejection is not None:
            status, code, message = rejection
            return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response


@app.exception_handler(HTTPException)
async def http_exception(request: Request, exc: HTTPException):
    detail = exc.detail
    if isinstance(detail, dict):
        body = {"error": detail}
    else:
        body = {"error": {"code": f"http_{exc.status_code}", "message": str(detail)}}
    return JSONResponse(status_code=exc.status_code, content=body, headers=getattr(exc, "headers", None))


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"error": {"code": "internal", "message": f"{type(exc).__name__}: {exc}"}},
    )


app.include_router(routes_health.router)
app.include_router(routes_projects.router)
app.include_router(routes_media.router)
app.include_router(routes_media_ext.router)
app.include_router(routes_media_library.router)
app.include_router(routes_edit_plan.router)
app.include_router(routes_jobs.router)
app.include_router(routes_artifacts.router)
app.include_router(routes_settings.router)
app.include_router(routes_system.router)
app.include_router(routes_chat.router)
app.include_router(routes_publish.router)

_dist_dir = settings.base_dir.parent / "frontend" / "dist"
if _dist_dir.is_dir():
    from fastapi.responses import FileResponse
    from fastapi.staticfiles import StaticFiles

    app.mount("/assets", StaticFiles(directory=_dist_dir / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        candidate = (_dist_dir / full_path).resolve()
        if (
            full_path
            and str(candidate).startswith(str(_dist_dir.resolve()))
            and candidate.is_file()
        ):
            return FileResponse(candidate)
        return FileResponse(_dist_dir / "index.html")
