"""Application service for repository/user assessments, independent of HTTP."""

import os
import re
from dataclasses import dataclass, field
from pathlib import Path

from .agent import (
    AGENT_PROMPT_VERSION,
    DEFAULT_AGENT_MAX_TURNS,
    prepare_agent_session,
    run_agent_analysis,
)
from .agent_tools import AgentGitToolbox, _parse_changed_lines
from .contracts import (
    ValidationError,
    digest,
    read_json,
    validate_catalog,
    validate_report,
)
from .repository import AnalysisError, CollectionLimits, open_repository

DEFAULT_CATALOG = Path(__file__).parent / "data" / "roadmap-starter.json"


@dataclass(frozen=True)
class RepositoryAnalysisRequest:
    repository: str
    emails: list[str]
    skill: str
    ref: str = "HEAD"
    max_commits: int = 50
    dry_run: bool = False
    max_turns: int | None = None

    def __post_init__(self):
        if (
            not isinstance(self.repository, str)
            or not 1 <= len(self.repository) <= 2048
        ):
            raise AnalysisError(
                "invalid_request", "Repository must be a nonempty source identifier"
            )
        if (
            not isinstance(self.emails, list)
            or not 1 <= len(self.emails) <= 20
            or any(
                not isinstance(email, str)
                or not re.fullmatch(r"[^\s@]{1,200}@[^\s@]{1,200}", email)
                for email in self.emails
            )
            or len(set(self.emails)) != len(self.emails)
        ):
            raise AnalysisError(
                "invalid_request", "Supply 1–20 unique exact author emails"
            )
        if (
            not isinstance(self.skill, str)
            or not 1 <= len(self.skill) <= 100
            or not re.fullmatch(
                r"[a-z0-9]+(?:[._-][a-z0-9]+)*", self.skill.strip().lower()
            )
        ):
            raise AnalysisError(
                "invalid_request",
                "Skill must be a nonempty identifier (e.g. 'python', 'css')",
            )
        if (
            not isinstance(self.ref, str)
            or not 1 <= len(self.ref) <= 256
            or self.ref.startswith("-")
            or any(ord(char) < 32 for char in self.ref)
        ):
            raise AnalysisError("invalid_request", "Invalid Git reference")
        if type(self.max_commits) is not int or not 1 <= self.max_commits <= 100:
            raise AnalysisError(
                "invalid_request", "max_commits must be between 1 and 100"
            )
        if type(self.dry_run) is not bool:
            raise AnalysisError("invalid_request", "dry_run must be boolean")
        if self.max_turns is not None and (
            type(self.max_turns) is not int or not 1 <= self.max_turns <= 32
        ):
            raise AnalysisError(
                "invalid_request", "max_turns must be an integer between 1 and 32"
            )

    @classmethod
    def from_dict(cls, value: dict):
        allowed_keys = {
            "repository",
            "user",
            "skill",
            "ref",
            "max_commits",
            "dry_run",
            "max_turns",
        }
        if (
            not isinstance(value, dict)
            or set(value) - allowed_keys
            or not {"repository", "user", "skill"} <= set(value)
            or not isinstance(value["user"], dict)
            or set(value["user"]) != {"emails"}
        ):
            raise AnalysisError(
                "invalid_request",
                "Expected repository, user.emails, skill and optional analysis controls",
            )
        return cls(
            value["repository"],
            value["user"]["emails"],
            value["skill"],
            value.get("ref", "HEAD"),
            value.get("max_commits", 50),
            value.get("dry_run", False),
            value.get("max_turns"),
        )


@dataclass(frozen=True)
class ServiceSettings:
    local_repositories: dict[str, str] = field(default_factory=dict)
    allowed_remote_hosts: tuple[str, ...] = ()
    catalog_path: str = str(DEFAULT_CATALOG)
    model: str = "deepseek-flash"
    max_output_tokens: int = 8_000
    timeout_seconds: int = 120
    max_concurrency: int = 2
    agent_max_turns: int = DEFAULT_AGENT_MAX_TURNS
    limits: CollectionLimits = field(default_factory=CollectionLimits)

    def __post_init__(self):
        if not isinstance(self.local_repositories, dict) or any(
            not isinstance(key, str)
            or not re.fullmatch(r"[A-Za-z0-9_.-]+", key)
            or not isinstance(path, str)
            or not Path(path).is_absolute()
            for key, path in self.local_repositories.items()
        ):
            raise ValueError(
                "Local repositories must map names to absolute server paths"
            )
        for value in (
            self.timeout_seconds,
            self.max_concurrency,
            self.max_output_tokens,
            self.agent_max_turns,
            *vars(self.limits).values(),
        ):
            if type(value) is not int or value < 1:
                raise ValueError("Service limits must be positive integers")

    @classmethod
    def from_env(cls):
        from dotenv import load_dotenv

        from .contracts import parse_json

        load_dotenv(dotenv_path=Path.cwd() / ".env", override=False)

        return cls(
            local_repositories=parse_json(
                os.getenv("EXTRACT_LOCAL_REPOSITORIES", "{}")
            ),
            allowed_remote_hosts=tuple(
                host.strip().lower()
                for host in os.getenv("EXTRACT_REMOTE_HOSTS", "").split(",")
                if host.strip()
            ),
            catalog_path=os.getenv("EXTRACT_CATALOG", str(DEFAULT_CATALOG)),
            model=os.getenv("DEEPSEEK_MODEL", "deepseek-flash"),
            max_output_tokens=int(os.getenv("EXTRACT_MAX_OUTPUT_TOKENS", "8000")),
            timeout_seconds=int(os.getenv("EXTRACT_TIMEOUT_SECONDS", "120")),
            max_concurrency=int(os.getenv("EXTRACT_MAX_CONCURRENCY", "2")),
            agent_max_turns=int(
                os.getenv("EXTRACT_AGENT_MAX_TURNS", str(DEFAULT_AGENT_MAX_TURNS))
            ),
        )


def resolve_skill_catalog(
    skill: str, settings: ServiceSettings
) -> tuple[dict, list[str], dict | None]:
    slug = skill.strip().lower()

    # 1. Se a skill estiver presente no catálogo configurado
    base_catalog = validate_catalog(read_json(settings.catalog_path))
    matched_ids = [
        s["id"]
        for s in base_catalog["skills"]
        if s["id"].startswith(f"{slug}.")
        or s["id"] == slug
        or slug in [a.lower() for a in s.get("aliases", [])]
    ]
    if matched_ids:
        # Se também houver um grafo compilado da skill, carrega a árvore
        graphs_dir = Path("catalogs/graphs")
        graph_file = graphs_dir / f"{slug}.json"
        tree = None
        if graph_file.exists():
            data = read_json(graph_file)
            raw_tree = data.get("tree", {})
            tree = {
                "title": raw_tree.get("title", slug),
                "topics": [
                    {
                        "name": t["name"],
                        "subtopics": [s["name"] for s in t.get("subtopics", [])],
                    }
                    for t in raw_tree.get("topics", [])
                ],
            }
        return base_catalog, matched_ids, tree

    # 2. Se a skill existir apenas como grafo compilado em catalogs/graphs/
    graphs_dir = Path("catalogs/graphs")
    graph_file = graphs_dir / f"{slug}.json"
    if graph_file.exists():
        data = read_json(graph_file)
        tree = data.get("tree", {})
        skills_list = []
        for topic in tree.get("topics", []):
            for sub in topic.get("subtopics", []):
                clean_name = re.sub(r"[^a-z0-9]+", "-", sub["name"].lower()).strip("-")
                sub_id = f"{slug}.{clean_name}" if clean_name else f"{slug}.topic"
                desc = (sub.get("description") or f"{sub['name']} in {slug}").split(
                    ". "
                )[0]
                if not desc.endswith("."):
                    desc += "."
                skills_list.append(
                    {
                        "id": sub_id,
                        "name": sub["name"],
                        "description": desc[:160],
                        "aliases": [sub["name"]],
                        "evidence_criteria": [
                            f"Demonstrates usage or implementation of {sub['name']}."
                        ],
                        "sources": [
                            {
                                "source": "roadmap.sh",
                                "topic_id": sub["id"],
                                "url": f"https://roadmap.sh/{slug}",
                                "revision": "latest",
                            }
                        ],
                    }
                )
        seen = set()
        unique_skills = []
        for s in skills_list:
            if s["id"] not in seen:
                seen.add(s["id"])
                unique_skills.append(s)

        catalog = {
            "schema_version": 1,
            "id": f"roadmap-{slug}",
            "version": "1.0.0",
            "skills": unique_skills,
        }
        validate_catalog(catalog)
        compact_tree = {
            "title": tree.get("title", slug),
            "topics": [
                {
                    "name": t["name"],
                    "subtopics": [s["name"] for s in t.get("subtopics", [])],
                }
                for t in tree.get("topics", [])
            ],
        }
        return catalog, [s["id"] for s in unique_skills], compact_tree

    raise AnalysisError(
        "unknown_skill",
        f"Skill '{skill}' not found in reference catalogs",
        400,
    )


def verify_repository_evidence(
    report: dict, catalog: dict, reader, limits: CollectionLimits | None = None
) -> int:
    active_limits = limits or CollectionLimits()
    validate_report(report, catalog)
    selection = report["selection"]["selected"]
    recorded = {item["commit"]: item["author_email"] for item in selection}
    # Verify selection and attribution even for an empty assessments array.
    reachable_count, matching = reader.author_history(
        report["reference"]["resolved"],
        report["user"]["emails"],
        max_scan=active_limits.max_history,
    )
    matching_by_sha = {item["commit"]: item for item in matching}
    scope = report["selection"]
    expected = {item["commit"] for item in matching[: scope["max_commits"]]}
    declared = set(recorded) | {item["commit"] for item in scope["excluded"]}
    if (
        scope["reachable_commits"] != reachable_count
        or scope["matching_commits"] != len(matching)
        or expected != declared
    ):
        raise ValidationError(
            "Reported selection or coverage does not match the Git history"
        )
    cache = {}
    for commit, email in recorded.items():
        if commit not in matching_by_sha:
            raise ValidationError("Selected commit is outside the resolved reference")
        metadata = matching_by_sha[commit]
        if (
            metadata["author"]["email"] != email
            or email not in report["user"]["emails"]
        ):
            raise ValidationError(
                "Selected commit author does not match the requested identities"
            )
        if len(metadata["parents"]) > 1 or re.search(
            r"^\s*co-authored-by\s*:", metadata["message"], re.IGNORECASE | re.MULTILINE
        ):
            raise ValidationError("Selected commit attribution requires review")
        cache[commit] = metadata
    patches: dict[tuple[str, str], dict] = {}
    checked = 0
    for assessment in report["assessments"]:
        for evidence in assessment["evidence"]:
            commit, path, side = evidence["commit"], evidence["path"], evidence["side"]
            if commit not in recorded:
                raise ValidationError("Citation is outside the analyzed selection")
            key = (commit, path)
            if key not in patches:
                patch_text = reader.diff_file(
                    commit, cache[commit]["parents"], path, active_limits.context_lines
                )
                patches[key] = _parse_changed_lines(patch_text)
            ranges = patches[key].get(side, [])
            if not any(
                start <= evidence["start_line"] <= evidence["end_line"] <= end
                for start, end in ranges
            ):
                raise ValidationError(
                    "Citation must contain only selected changed lines"
                )
            checked += 1
    return checked


def analyze_repository(
    request: RepositoryAnalysisRequest,
    settings: ServiceSettings,
    workspace: Path,
    *,
    agent_chat=None,
) -> dict:
    catalog, allowed_skill_ids, tree = resolve_skill_catalog(request.skill, settings)
    with open_repository(
        request.repository,
        settings.local_repositories,
        settings.allowed_remote_hosts,
        workspace,
    ) as reader:
        toolbox = AgentGitToolbox(
            reader,
            request.repository,
            request.emails,
            request.ref,
            request.max_commits,
            settings.limits,
            catalog,
            allowed_skill_ids=allowed_skill_ids,
        )
        effective_max_turns = (
            request.max_turns
            if request.max_turns is not None
            else settings.agent_max_turns
        )
        if request.dry_run:
            session = prepare_agent_session(
                toolbox,
                skill=request.skill,
                tree=tree,
                max_turns=effective_max_turns,
            )
            return {"status": "preview", "prepared": session}
        if not toolbox.selected_commits:
            report = {**toolbox.report_context, "assessments": []}
            validate_report(report, catalog)
            return {
                "status": "no_eligible_contributions",
                "report": report,
                "run": {
                    "provider": None,
                    "reason": "No eligible commits in the requested scope",
                    "human_review_required": True,
                    "git_evidence_verified": True,
                    "report_sha256": digest(report),
                    "prompt_version": AGENT_PROMPT_VERSION,
                    "agent": {"used": True, "turns": 0, "tool_calls_count": 0},
                },
            }
        report, run = run_agent_analysis(
            toolbox,
            skill=request.skill,
            tree=tree,
            model=settings.model,
            max_output_tokens=settings.max_output_tokens,
            max_turns=effective_max_turns,
            chat_fn=agent_chat,
        )
        return {
            "status": "completed",
            "report": report,
            "run": run,
        }
