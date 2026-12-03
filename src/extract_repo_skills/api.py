"""FastAPI facade: static Git evidence collection in short-lived worker processes."""

import asyncio
import json
import os
import signal
import sys
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .contracts import read_json
from .repository import AnalysisError
from .repository_analysis import RepositoryAnalysisRequest, ServiceSettings

_PRIORITY_SKILLS = (
    "python",
    "rust",
    "css",
    "javascript",
    "typescript",
    "react",
    "flutter",
    "aspnet-core",
    "go",
    "docker",
    "sql",
    "nodejs",
    "java",
    "cpp",
    "git",
    "linux",
)


def _list_available_skills(settings: ServiceSettings) -> list[dict]:
    """Return available catalog/roadmap skills without leaking filesystem paths."""
    skills: list[dict] = []
    seen: set[str] = set()
    index_path = Path("catalogs/graphs/index.json")
    if index_path.exists():
        try:
            data = read_json(index_path)
            catalogs = data.get("catalogs", [])
            by_slug = {
                c["slug"]: c
                for c in catalogs
                if isinstance(c, dict) and isinstance(c.get("slug"), str)
            }
            for slug in _PRIORITY_SKILLS:
                item = by_slug.get(slug)
                if item and slug not in seen:
                    seen.add(slug)
                    skills.append(
                        {
                            "slug": slug,
                            "title": item.get("title", slug),
                            "total_topics": item.get("total_topics", 0),
                            "total_subtopics": item.get("total_subtopics", 0),
                            "featured": True,
                        }
                    )
            for item in sorted(catalogs, key=lambda x: str(x.get("title", "")).lower()):
                slug = item.get("slug")
                if isinstance(slug, str) and slug not in seen:
                    seen.add(slug)
                    skills.append(
                        {
                            "slug": slug,
                            "title": item.get("title", slug),
                            "total_topics": item.get("total_topics", 0),
                            "total_subtopics": item.get("total_subtopics", 0),
                            "featured": False,
                        }
                    )
        except Exception:
            pass

    if not skills:
        try:
            base = read_json(settings.catalog_path)
            for item in base.get("skills", []):
                prefix = str(item.get("id", "")).split(".", 1)[0]
                if prefix and prefix not in seen:
                    seen.add(prefix)
                    skills.append(
                        {
                            "slug": prefix,
                            "title": prefix.upper() if len(prefix) <= 3 else prefix.capitalize(),
                            "total_topics": 1,
                            "total_subtopics": 0,
                            "featured": True,
                        }
                    )
        except Exception:
            pass
    return skills


class UserSelection(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    emails: list[str] = Field(min_length=1, max_length=20)


class AnalysisRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    repository: str = Field(min_length=1, max_length=2048)
    user: UserSelection
    skill: str = Field(min_length=1, max_length=100)
    ref: str = Field(default="HEAD", min_length=1, max_length=256)
    max_commits: int = Field(default=50, ge=1, le=100)
    dry_run: bool = False
    mode: Literal["artifacts", "agent"] | None = None
    max_turns: int | None = Field(default=None, ge=1, le=32)

    @model_validator(mode="after")
    def check_git_request(self):
        RepositoryAnalysisRequest.from_dict(self.model_dump())
        return self


class AnalysisResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["preview", "completed", "no_eligible_contributions"]
    bundle: dict | None = None
    prepared: dict | None = None
    report: dict | None = None
    run: dict | None = None


async def run_worker(request: dict, settings: ServiceSettings) -> dict:
    with TemporaryDirectory(prefix="extract-repo-skills-analysis-") as directory:
        try:
            process = await asyncio.create_subprocess_exec(
                sys.executable,
                "-m",
                "extract_repo_skills.worker",
                directory,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                start_new_session=os.name == "posix",
            )
        except OSError as exc:
            raise AnalysisError(
                "worker_unavailable", "Cannot start the analysis process", 503
            ) from exc
        encoded = json.dumps({"request": request, "settings": asdict(settings)}).encode(
            "utf-8"
        )
        if len(encoded) > 65_536:
            process.kill()
            await process.wait()
            raise AnalysisError(
                "configuration_limit",
                "Worker request exceeds the configuration limit",
                413,
            )
        try:
            stdout, _ = await asyncio.wait_for(
                process.communicate(encoded), settings.timeout_seconds
            )
        except (TimeoutError, asyncio.CancelledError) as exc:
            # Stop the worker and its Git/SSH descendants before removing the workspace.
            if process.returncode is None:
                try:
                    if os.name == "posix":
                        os.killpg(process.pid, signal.SIGKILL)
                    else:
                        process.kill()
                except ProcessLookupError:
                    pass
            await process.wait()
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise AnalysisError(
                "analysis_timeout", "Analysis exceeded the total time limit", 504
            ) from exc
        if process.returncode or len(stdout) > 2_000_000:
            raise AnalysisError(
                "worker_failed", "Analysis process did not return a bounded result", 500
            )
        try:
            reply = json.loads(stdout)
        except (ValueError, UnicodeDecodeError) as exc:
            raise AnalysisError(
                "worker_failed", "Analysis process returned invalid output", 500
            ) from exc
        if "error" in reply:
            error = reply["error"]
            raise AnalysisError(error["code"], error["message"], error["status"])
        return reply["result"]


def create_app(
    settings: ServiceSettings | None = None,
    *,
    runner=None,
    web_dist_dir: Path | None = None,
) -> FastAPI:
    settings = settings or ServiceSettings.from_env()
    runner = runner or run_worker
    app = FastAPI(
        title="Repository contribution skill analysis",
        version="0.1.0",
        description="Five static Git artifacts with evidence-linked catalog assessments.",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:4173",
            "http://127.0.0.1:4173",
        ],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type"],
    )
    capacity = asyncio.Semaphore(settings.max_concurrency)

    @app.exception_handler(AnalysisError)
    async def analysis_error(_request, exc):
        return JSONResponse(
            status_code=exc.status,
            content={"error": {"code": exc.code, "message": str(exc)}},
        )

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_request, exc):
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "invalid_request",
                    "message": "Invalid analysis request",
                    "details": [
                        {"location": list(item["loc"]), "message": item["msg"]}
                        for item in exc.errors()
                    ],
                }
            },
        )

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.get("/metadata")
    async def metadata():
        return {
            "local_repositories": [
                {"id": f"local:{alias}", "name": alias}
                for alias in sorted(settings.local_repositories)
            ],
            "allowed_remote_hosts": list(settings.allowed_remote_hosts),
            "skills": _list_available_skills(settings),
            "defaults": {
                "mode": settings.analysis_mode,
                "max_commits": 50,
                "max_turns": settings.agent_max_turns,
                "model": settings.model,
                "timeout_seconds": settings.timeout_seconds,
                "max_concurrency": settings.max_concurrency,
            },
        }

    @app.post(
        "/analyses",
        response_model=AnalysisResponse,
        response_model_exclude_none=True,
        responses={
            403: {"description": "Remote host is not enabled"},
            404: {"description": "Local repository is not registered"},
            413: {"description": "Collection or model input limit exceeded"},
            429: {"description": "Analysis concurrency limit reached"},
            502: {"description": "Git retrieval or assessment failed"},
            504: {"description": "Git or total analysis timeout"},
        },
    )
    async def analyze(request: AnalysisRequest):
        if capacity.locked():
            raise AnalysisError(
                "busy", "Analysis concurrency limit reached; try again later", 429
            )
        async with capacity:
            return await runner(request.model_dump(), settings)

    dist_dir = web_dist_dir if web_dist_dir is not None else Path("web/dist")
    index_file = dist_dir / "index.html"
    if index_file.is_file():
        assets_dir = dist_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="web-assets")

        @app.get("/", include_in_schema=False)
        async def web_index():
            return FileResponse(index_file)

    return app


app = create_app()

