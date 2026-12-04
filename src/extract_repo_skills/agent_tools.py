"""Read-only lazy Git tools and deterministic citation verification for agentic analysis."""

import re
from pathlib import PurePosixPath

import pygit2

from .contracts import ValidationError, catalog_identity, validate_report
from .repository import AnalysisError, CollectionLimits, GitRepositoryReader
from .static_metrics import lizard_change

MAX_DIFF_CHARS = 16_000
MAX_CONTEXT_LINES_PER_CALL = 150
MAX_COMMIT_PAGE_SIZE = 50
MAX_FILES_PAGE_SIZE = 100
MAX_TREE_PATHS_LIMIT = 100
MAX_TOOL_OUTPUT_CHARS = 24_000

_HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def _regular(entry) -> bool:
    return entry.mode in (0o100644, 0o100755)


def _text(data: bytes) -> str | None:
    if b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _ranges(lines: list[int]) -> list[list[int]]:
    result = []
    for number in sorted(set(lines)):
        if result and number == result[-1][1] + 1:
            result[-1][1] = number
        else:
            result.append([number, number])
    return result


def _validate_relative_path(path: object) -> str:
    if not isinstance(path, str) or not path or "\x00" in path:
        raise ValidationError("Path must be a nonempty repository-relative string")
    posix = PurePosixPath(path)
    if posix.is_absolute() or ".." in posix.parts or posix.as_posix() != path or path == ".":
        raise ValidationError("Path must be normalized and relative to repository root")
    return path


def _split_lf_lines(text: str) -> list[str]:
    lines = text.split("\n")
    return [line + "\n" for line in lines[:-1]] + ([lines[-1]] if lines[-1] else [])


def _parse_unified_diff_fallback(patch_text: str) -> dict[str, list[list[int]]]:
    """Pure-Python unified diff line parser fallback when libgit2 rejects a patch header."""
    before: list[int] = []
    after: list[int] = []
    old_line = 0
    new_line = 0
    in_hunk = False
    for raw in patch_text.splitlines():
        match = _HUNK_RE.match(raw)
        if match:
            old_line = int(match.group(1))
            new_line = int(match.group(3))
            in_hunk = True
            continue
        if not in_hunk:
            continue
        if raw.startswith("diff --git "):
            in_hunk = False
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            after.append(new_line)
            new_line += 1
        elif raw.startswith("-") and not raw.startswith("---"):
            before.append(old_line)
            old_line += 1
        elif raw.startswith(" "):
            old_line += 1
            new_line += 1
        elif raw.startswith("\\"):
            # "\ No newline at end of file" does not advance line numbers.
            continue
    return {"before": _ranges(before), "after": _ranges(after)}


def _parse_changed_lines(patch_text: str) -> dict[str, list[list[int]]]:
    if not patch_text.strip():
        return {"before": [], "after": []}
    try:
        diff = pygit2.Diff.parse_diff(patch_text)
        before: list[int] = []
        after: list[int] = []
        for patch in diff:
            for hunk in patch.hunks:
                for line in hunk.lines:
                    if line.origin == "+":
                        after.append(line.new_lineno)
                    elif line.origin == "-":
                        before.append(line.old_lineno)
        return {"before": _ranges(before), "after": _ranges(after)}
    except pygit2.GitError:
        return _parse_unified_diff_fallback(patch_text)


TOOL_SCHEMAS: list[dict] = [
    {
        "type": "function",
        "function": {
            "name": "list_commits",
            "description": (
                "List the contributor's eligible commits (paginated, ordered newest first). "
                "Use offset/limit to browse older commits."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "offset": {"type": "integer", "minimum": 0, "default": 0},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_commit_files",
            "description": (
                "List file paths modified in a specific eligible commit, with optional "
                "path_prefix filter and pagination. Works on large commits without failing."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "commit": {"type": "string", "description": "Full 40-char commit SHA."},
                    "path_prefix": {
                        "type": "string",
                        "default": "",
                        "description": "Optional directory/path prefix filter (e.g. 'src/' or 'lib/').",
                    },
                    "offset": {"type": "integer", "minimum": 0, "default": 0},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 40},
                },
                "required": ["commit"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_file_diff",
            "description": (
                "Get the unified diff and exact attributable changed_lines ranges ('before' and 'after') "
                "for a single file in an eligible commit. ONLY lines inside changed_lines may be cited."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "commit": {"type": "string", "description": "Full 40-char commit SHA."},
                    "path": {"type": "string", "description": "Repository-relative file path."},
                },
                "required": ["commit", "path"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_file_context",
            "description": (
                "Read a bounded line slice (context_only) of a committed file before or after a commit, "
                "with 1-based line numbers and optional Lizard changed-function summary. "
                "Unchanged lines are context only and CANNOT be cited as evidence."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "commit": {"type": "string", "description": "Full 40-char commit SHA."},
                    "path": {"type": "string", "description": "Repository-relative file path."},
                    "side": {"type": "string", "enum": ["before", "after"], "default": "after"},
                    "start_line": {"type": "integer", "minimum": 1, "default": 1},
                    "end_line": {"type": "integer", "minimum": 1, "default": 120},
                },
                "required": ["commit", "path"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_repo_files",
            "description": (
                "List repository file paths at the resolved snapshot under an optional prefix "
                "(context_only, to understand project layout)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "prefix": {"type": "string", "default": ""},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 60},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_repo_file",
            "description": (
                "Read a bounded slice of a file at the resolved snapshot (e.g. manifests like "
                "Cargo.toml, pyproject.toml, pubspec.yaml) for context_only. "
                "Snapshot files are NOT attributable contributor evidence."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Repository-relative file path."},
                    "start_line": {"type": "integer", "minimum": 1, "default": 1},
                    "end_line": {"type": "integer", "minimum": 1, "default": 120},
                },
                "required": ["path"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "submit_assessments",
            "description": (
                "Submit the final assessments array for deterministic Git verification. "
                "If any skill_id or citation line range is invalid, the tool returns the exact "
                "error and valid changed_lines ranges so you can correct and resubmit."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "assessments": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "decision": {
                                    "type": "string",
                                    "enum": [
                                        "supported",
                                        "insufficient_evidence",
                                        "catalog_gap",
                                    ],
                                },
                                "skill_id": {
                                    "type": ["string", "null"],
                                    "description": "Existing catalog skill ID, or null when decision is catalog_gap.",
                                },
                                "rationale": {"type": "string"},
                                "evidence": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "commit": {"type": "string"},
                                            "path": {"type": "string"},
                                            "side": {"type": "string", "enum": ["before", "after"]},
                                            "start_line": {"type": "integer", "minimum": 1},
                                            "end_line": {"type": "integer", "minimum": 1},
                                        },
                                        "required": [
                                            "commit",
                                            "path",
                                            "side",
                                            "start_line",
                                            "end_line",
                                        ],
                                        "additionalProperties": False,
                                    },
                                },
                            },
                            "required": ["decision", "skill_id", "rationale", "evidence"],
                            "additionalProperties": False,
                        },
                    }
                },
                "required": ["assessments"],
                "additionalProperties": False,
            },
        },
    },
]


class AgentGitToolbox:
    """Lazy, read-only Git inspection tools scoped to one contributor and resolved ref."""

    def __init__(
        self,
        reader: GitRepositoryReader,
        repository: str,
        emails: list[str],
        ref: str,
        max_commits: int,
        limits: CollectionLimits,
        catalog: dict,
        *,
        allowed_skill_ids: list[str] | None = None,
    ):
        self.reader = reader
        self.repository = repository
        self.emails = sorted(emails)
        self.ref = ref
        self.max_commits = max_commits
        self.limits = limits
        self.catalog = catalog
        self.allowed_skill_ids = (
            set(allowed_skill_ids)
            if allowed_skill_ids is not None
            else {item["id"] for item in catalog["skills"]}
        )

        self.resolved_sha = reader.resolve(ref)
        reachable, matching = reader.author_history(
            self.resolved_sha, self.emails, max_scan=limits.max_history
        )
        considered = matching[:max_commits]
        self.selected_commits: list[dict] = []
        self.excluded_commits: list[dict] = []
        for item in considered:
            reason = None
            if len(item["parents"]) > 1:
                reason = "merge_requires_review"
            elif re.search(
                r"^\s*co-authored-by\s*:", item["message"], re.IGNORECASE | re.MULTILINE
            ):
                reason = "coauthor_requires_review"
            if reason:
                self.excluded_commits.append({"commit": item["commit"], "reason": reason})
            else:
                self.selected_commits.append(item)

        self._selected_by_sha: dict[str, dict] = {
            item["commit"]: item for item in self.selected_commits
        }
        self._paths_cache: dict[str, list[str]] = {}
        self._diff_cache: dict[tuple[str, str], dict] = {}
        self.accepted_report: dict | None = None
        self.accepted_output: dict | None = None
        self.verified_citations: int = 0
        self.validation_retries: int = 0

        self.selection = {
            "max_commits": max_commits,
            "order": "author_timestamp_desc_then_sha_asc",
            "reachable_commits": reachable,
            "matching_commits": len(matching),
            "considered_commits": len(considered),
            "omitted_by_commit_limit": max(0, len(matching) - max_commits),
            "selected": [
                {"commit": item["commit"], "author_email": item["author"]["email"]}
                for item in self.selected_commits
            ],
            "excluded": self.excluded_commits,
            "coverage_complete": len(matching) <= max_commits and not self.excluded_commits,
        }
        self.report_context = {
            "schema_version": 2,
            "catalog": catalog_identity(catalog),
            "repository": repository,
            "user": {
                "emails": self.emails,
                "attribution": "exact_recorded_author_email",
            },
            "reference": {"requested": ref, "resolved": self.resolved_sha},
            "selection": self.selection,
        }

    def _require_selected_commit(self, commit: object) -> dict:
        if not isinstance(commit, str) or commit not in self._selected_by_sha:
            raise ValidationError(
                f"Commit '{commit}' is not in the contributor's eligible selection"
            )
        return self._selected_by_sha[commit]

    def _commit_paths(self, commit: str) -> list[str]:
        if commit not in self._paths_cache:
            meta = self._require_selected_commit(commit)
            self._paths_cache[commit] = self.reader.changed_paths(commit, meta["parents"])
        return self._paths_cache[commit]

    def _read_text_blob(self, commit_sha: str, path: str) -> tuple[str | None, str | None]:
        entry = self.reader.tree_entry(commit_sha, path)
        if entry is None:
            return None, None
        if not _regular(entry):
            raise ValidationError(f"Path '{path}' is a symlink or submodule, not a regular file")
        data = self.reader.blob(entry, self.limits.max_blob_bytes)
        text = _text(data)
        if text is None:
            raise ValidationError(f"Path '{path}' contains binary or non-UTF-8 content")
        return text, entry.oid

    def _load_file_diff(self, commit: str, path: str) -> dict:
        key = (commit, path)
        if key in self._diff_cache:
            return self._diff_cache[key]
        meta = self._require_selected_commit(commit)
        clean_path = _validate_relative_path(path)
        paths = self._commit_paths(commit)
        if clean_path not in paths:
            raise ValidationError(f"Path '{clean_path}' was not modified in commit {commit}")
        parents = meta["parents"]
        if parents:
            self._read_text_blob(parents[0], clean_path)
        self._read_text_blob(commit, clean_path)

        patch_text = self.reader.diff_file(
            commit, parents, clean_path, self.limits.context_lines
        )
        changed_lines = _parse_changed_lines(patch_text)
        if not any(changed_lines.values()):
            raise ValidationError(
                f"Path '{clean_path}' in commit {commit} has no citable text line changes"
            )
        record = {
            "commit": commit,
            "path": clean_path,
            "changed_lines": changed_lines,
            "patch": patch_text,
        }
        self._diff_cache[key] = record
        return record

    # --- Tool implementations ---

    def list_commits(self, offset: int = 0, limit: int = 20) -> dict:
        if type(offset) is not int or offset < 0:
            raise ValidationError("offset must be a non-negative integer")
        if type(limit) is not int or not 1 <= limit <= MAX_COMMIT_PAGE_SIZE:
            raise ValidationError(f"limit must be an integer between 1 and {MAX_COMMIT_PAGE_SIZE}")
        page = self.selected_commits[offset : offset + limit]
        items = []
        for meta in page:
            first_line = meta["message"].splitlines()[0].strip() if meta["message"] else ""
            items.append(
                {
                    "commit": meta["commit"],
                    "timestamp": meta["author"]["timestamp"],
                    "message": first_line[:200],
                }
            )
        return {
            "total_eligible_commits": len(self.selected_commits),
            "offset": offset,
            "limit": limit,
            "has_more": offset + limit < len(self.selected_commits),
            "commits": items,
        }

    def list_commit_files(
        self, commit: str, path_prefix: str = "", offset: int = 0, limit: int = 40
    ) -> dict:
        self._require_selected_commit(commit)
        if not isinstance(path_prefix, str):
            raise ValidationError("path_prefix must be a string")
        if type(offset) is not int or offset < 0:
            raise ValidationError("offset must be a non-negative integer")
        if type(limit) is not int or not 1 <= limit <= MAX_FILES_PAGE_SIZE:
            raise ValidationError(f"limit must be an integer between 1 and {MAX_FILES_PAGE_SIZE}")
        paths = self._commit_paths(commit)
        if path_prefix:
            paths = [p for p in paths if p.startswith(path_prefix)]
        page = paths[offset : offset + limit]
        return {
            "commit": commit,
            "path_prefix": path_prefix,
            "total_matching_files": len(paths),
            "offset": offset,
            "limit": limit,
            "has_more": offset + limit < len(paths),
            "files": page,
        }

    def get_file_diff(self, commit: str, path: str) -> dict:
        record = self._load_file_diff(commit, path)
        patch = record["patch"]
        truncated = len(patch) > MAX_DIFF_CHARS
        if truncated:
            patch = patch[:MAX_DIFF_CHARS] + "\n... [diff truncated; use get_file_context for specific line slices]"
        return {
            "commit": record["commit"],
            "path": record["path"],
            "changed_lines": record["changed_lines"],
            "patch_truncated": truncated,
            "patch": patch,
        }

    def get_file_context(
        self,
        commit: str,
        path: str,
        side: str = "after",
        start_line: int = 1,
        end_line: int = 120,
    ) -> dict:
        meta = self._require_selected_commit(commit)
        clean_path = _validate_relative_path(path)
        if side not in ("before", "after"):
            raise ValidationError("side must be 'before' or 'after'")
        if type(start_line) is not int or type(end_line) is not int or start_line < 1 or end_line < start_line:
            raise ValidationError("start_line and end_line must be positive integers with start_line <= end_line")
        if end_line - start_line + 1 > MAX_CONTEXT_LINES_PER_CALL:
            end_line = start_line + MAX_CONTEXT_LINES_PER_CALL - 1

        target_sha = meta["parents"][0] if side == "before" and meta["parents"] else (commit if side == "after" else None)
        if target_sha is None:
            return {
                "commit": commit,
                "path": clean_path,
                "side": side,
                "role": "context_only",
                "exists": False,
                "lines": [],
            }
        text, blob_oid = self._read_text_blob(target_sha, clean_path)
        if text is None:
            return {
                "commit": commit,
                "path": clean_path,
                "side": side,
                "role": "context_only",
                "exists": False,
                "lines": [],
            }
        all_lines = _split_lf_lines(text)
        total_lines = len(all_lines)
        clamped_end = min(end_line, total_lines)
        numbered = [
            f"{idx}: {all_lines[idx - 1].rstrip(chr(10))}"
            for idx in range(start_line, clamped_end + 1)
            if 1 <= idx <= total_lines
        ]
        result = {
            "commit": commit,
            "path": clean_path,
            "side": side,
            "snapshot": target_sha,
            "blob": blob_oid,
            "role": "context_only",
            "exists": True,
            "total_lines": total_lines,
            "start_line": start_line,
            "end_line": clamped_end,
            "content": "\n".join(numbered),
        }
        # Se o arquivo foi alterado neste commit, anexa resumo Lizard (contexto apenas).
        if clean_path in self._commit_paths(commit):
            try:
                diff_rec = self._load_file_diff(commit, clean_path)
                before_src = None
                if meta["parents"]:
                    b_text, b_oid = self._read_text_blob(meta["parents"][0], clean_path)
                    if b_text is not None:
                        before_src = {"text": b_text, "blob": b_oid, "snapshot": meta["parents"][0]}
                a_text, a_oid = self._read_text_blob(commit, clean_path)
                after_src = (
                    {"text": a_text, "blob": a_oid, "snapshot": commit}
                    if a_text is not None
                    else None
                )
                lizard_res = lizard_change(clean_path, before_src, after_src, diff_rec["changed_lines"])
                result["changed_functions"] = [
                    {"name": c["name"], "status": c["status"]}
                    for c in lizard_res.get("comparisons", [])
                ]
            except (ValidationError, AnalysisError):
                pass
        return result

    def list_repo_files(self, prefix: str = "", limit: int = 60) -> dict:
        if not isinstance(prefix, str):
            raise ValidationError("prefix must be a string")
        if type(limit) is not int or not 1 <= limit <= MAX_TREE_PATHS_LIMIT:
            raise ValidationError(f"limit must be an integer between 1 and {MAX_TREE_PATHS_LIMIT}")
        paths, truncated = self.reader.list_tree_paths(
            self.resolved_sha, prefix=prefix, limit=limit
        )
        return {
            "snapshot": self.resolved_sha,
            "role": "context_only",
            "prefix": prefix,
            "truncated": truncated,
            "files": paths,
        }

    def read_repo_file(self, path: str, start_line: int = 1, end_line: int = 120) -> dict:
        clean_path = _validate_relative_path(path)
        if type(start_line) is not int or type(end_line) is not int or start_line < 1 or end_line < start_line:
            raise ValidationError("start_line and end_line must be positive integers with start_line <= end_line")
        if end_line - start_line + 1 > MAX_CONTEXT_LINES_PER_CALL:
            end_line = start_line + MAX_CONTEXT_LINES_PER_CALL - 1
        text, blob_oid = self._read_text_blob(self.resolved_sha, clean_path)
        if text is None:
            return {
                "snapshot": self.resolved_sha,
                "path": clean_path,
                "role": "context_only",
                "exists": False,
                "content": "",
            }
        all_lines = _split_lf_lines(text)
        total_lines = len(all_lines)
        clamped_end = min(end_line, total_lines)
        numbered = [
            f"{idx}: {all_lines[idx - 1].rstrip(chr(10))}"
            for idx in range(start_line, clamped_end + 1)
            if 1 <= idx <= total_lines
        ]
        return {
            "snapshot": self.resolved_sha,
            "path": clean_path,
            "blob": blob_oid,
            "role": "context_only",
            "exists": True,
            "total_lines": total_lines,
            "start_line": start_line,
            "end_line": clamped_end,
            "content": "\n".join(numbered),
        }

    def submit_assessments(self, assessments: object) -> dict:
        if not isinstance(assessments, list):
            self.validation_retries += 1
            return {"accepted": False, "error": "assessments must be a JSON array"}

        # Verifica todos os skill_ids inválidos de uma vez.
        skill_errors = []
        for idx, item in enumerate(assessments):
            if not isinstance(item, dict):
                self.validation_retries += 1
                return {"accepted": False, "error": f"assessments[{idx}] must be an object"}
            skill_id = item.get("skill_id")
            if skill_id is not None and skill_id not in self.allowed_skill_ids:
                skill_errors.append(
                    f"assessments[{idx}].skill_id '{skill_id}' is not in the target catalog"
                )
        if skill_errors:
            self.validation_retries += 1
            return {
                "accepted": False,
                "error": f"{len(skill_errors)} invalid skill_id(s); fix all and resubmit",
                "errors": skill_errors,
            }

        report = {**self.report_context, "assessments": assessments}
        try:
            validate_report(report, self.catalog)
        except ValidationError as exc:
            self.validation_retries += 1
            return {"accepted": False, "error": str(exc)}

        checked = 0
        citation_errors = []
        for idx, assessment in enumerate(report["assessments"]):
            for ev_idx, evidence in enumerate(assessment["evidence"]):
                commit = evidence["commit"]
                path = evidence["path"]
                side = evidence["side"]
                start_line = evidence["start_line"]
                end_line = evidence["end_line"]
                try:
                    diff_rec = self._load_file_diff(commit, path)
                except (ValidationError, AnalysisError) as exc:
                    citation_errors.append(
                        {
                            "location": f"assessments[{idx}].evidence[{ev_idx}]",
                            "error": str(exc),
                        }
                    )
                    continue
                ranges = diff_rec["changed_lines"].get(side, [])
                if not any(s <= start_line <= end_line <= e for s, e in ranges):
                    citation_errors.append(
                        {
                            "location": f"assessments[{idx}].evidence[{ev_idx}]",
                            "error": (
                                f"lines {start_line}-{end_line} on side '{side}' of '{path}' "
                                f"in {commit[:10]} are not within changed lines"
                            ),
                            "hint": {
                                "commit": commit,
                                "path": path,
                                "side": side,
                                "valid_changed_lines": diff_rec["changed_lines"],
                            },
                        }
                    )
                    continue
                checked += 1

        if citation_errors:
            self.validation_retries += 1
            response: dict = {
                "accepted": False,
                "error": (
                    f"{len(citation_errors)} citation(s) failed Git line verification; "
                    "fix all listed items using valid_changed_lines and resubmit"
                ),
                "errors": citation_errors,
            }
            first_hint = next((e["hint"] for e in citation_errors if "hint" in e), None)
            if first_hint is not None:
                response["hint"] = first_hint
            return response

        self.accepted_report = report
        self.accepted_output = {"assessments": assessments}
        self.verified_citations = checked
        return {
            "accepted": True,
            "assessments_count": len(assessments),
            "verified_citations": checked,
        }

    def execute(self, name: str, arguments: dict) -> tuple[dict, bool]:
        """Dispatch a tool call safely; returns (result_payload, ok)."""
        if not isinstance(arguments, dict):
            return {"error": "Tool arguments must be a JSON object"}, False
        handlers = {
            "list_commits": self.list_commits,
            "list_commit_files": self.list_commit_files,
            "get_file_diff": self.get_file_diff,
            "get_file_context": self.get_file_context,
            "list_repo_files": self.list_repo_files,
            "read_repo_file": self.read_repo_file,
            "submit_assessments": self.submit_assessments,
        }
        handler = handlers.get(name)
        if handler is None:
            return {"error": f"Unknown tool '{name}'"}, False
        try:
            result = handler(**arguments)
            ok = result.get("accepted", True) if name == "submit_assessments" else True
            return result, ok
        except TypeError as exc:
            return {"error": f"Invalid arguments for '{name}': {exc}"}, False
        except (ValidationError, AnalysisError) as exc:
            return {"error": str(exc)}, False
