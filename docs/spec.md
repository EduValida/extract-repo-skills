# Technical Specification: Repository Contribution Skill Analysis

## Objective & Scope Boundary

Prepare and validate verifiable Git contribution evidence mapped against an
explicit, versioned reference skill catalog (initially sourced from
`roadmap.sh`). Repository tech stack, manifests, file extensions, or unchanged
context lines never establish a skill on their own: every assessment must cite
actual `changed_lines` from an eligible commit authored by the selected
contributor.

Project scope note (see `AGENTS.md`):
- The intended core deliverable of this module is local static/semantic
  preparation, bounded Git evidence collection, catalog scoping, and
  deterministic citation verification.
- Provider inference (`deepseek_provider.py`), two-stage triage (`triage.py`),
  bounded agentic tool-calling (`agent.py` / `agent_tools.py`), the single-commit
  CLI, and the demo web UI (`web/`) are implemented in this repository for
  end-to-end validation and demonstration; final inference ownership belongs to
  the separate consumer project once split.
- Course syllabi and proficiency levels are out of scope. Absence of supported
  assessments never establishes that a contributor lacks a skill.

## Reference Catalog & Skill Resolution

Skills are resolved from explicit, immutable reference artifacts — extractors
never invent skill IDs:

1. **Base reviewed catalog** (`EXTRACT_CATALOG`, default bundled
   `src/extract_repo_skills/data/roadmap-starter.json`, verified equal to
   `catalogs/roadmap-starter.json`): each entry has stable `id`, `name`,
   `description`, `aliases`, `evidence_criteria`, and immutable `sources`.
2. **Compiled roadmap graphs** (`catalogs/graphs/<slug>.json` + `index.json`,
   95 roadmaps from `roadmap.sh`) and **lean roadmaps** (`catalogs/roadmaps/`,
   documented in `docs/roadmap-schema.md`).

`resolve_skill_catalog(skill, settings)` matches `skill` first against the base
catalog (prefix `<slug>.`, exact ID, or alias) and attaches the matching graph
tree if present; otherwise it synthesizes a validated skill catalog from
`catalogs/graphs/<slug>.json`. Unknown skills fail with `400 unknown_skill`.

## HTTP API Contracts (`src/extract_repo_skills/api.py`)

FastAPI runs each analysis in a short-lived worker subprocess (`worker.py`) with
per-process concurrency control (`EXTRACT_MAX_CONCURRENCY`, default `2`), total
deadline (`EXTRACT_TIMEOUT_SECONDS`, default `120`), and clean process-group
termination on timeout/cancellation. CORS is enabled for local Vite origins.

### Endpoints

- `GET /health` — liveness check (`{"status": "ok"}`); never touches remotes or LLMs.
- `GET /metadata` — safe discovery metadata for clients/UI: registered
  `local:<alias>` names (never exposing server filesystem paths),
  `allowed_remote_hosts`, available `skills` from `catalogs/graphs/index.json`
  (or base catalog fallback), and service `defaults`.
- `GET /` and `/assets/*` — when `web/dist/index.html` is present, FastAPI
  serves the compiled React demo directly on port `8000` (same origin as the API).
- `POST /analyses` — executes analysis in `artifacts` or `agent` mode.

### `POST /analyses` Request

Strict Pydantic schema (`extra="forbid", strict=True`):

```json
{
  "repository": "local:my-repo",
  "user": { "emails": ["dev@example.org"] },
  "skill": "python",
  "ref": "HEAD",
  "max_commits": 50,
  "dry_run": false,
  "mode": "agent",
  "max_turns": 16
}
```

| Field | Type | Constraints / Default |
| --- | --- | --- |
| `repository` | `string` | Required (`1–2048` chars). `local:NAME` (registered alias) or public `https://` / configured `ssh://` Git URL whose host is in `EXTRACT_REMOTE_HOSTS`. Arbitrary local paths, embedded credentials, and nondefault protocols are rejected. |
| `user.emails` | `string[]` | Required (`1–20` unique exact author emails). Matched strictly against recorded Git commit authors; names, committers, forge logins, and `.mailmap` are not implicitly applied. |
| `skill` | `string` | Required (`1–100` chars, `[a-z0-9]+(?:[._-][a-z0-9]+)*`). |
| `ref` | `string` | Optional, default `"HEAD"` (`1–256` chars, cannot start with `-`). Resolved to an immutable SHA before collection. |
| `max_commits` | `integer` | Optional, default `50`, range `1–100`. |
| `dry_run` | `boolean` | Optional, default `false`. Prepares session/bundle without LLM credentials or calls. |
| `mode` | `"artifacts" \| "agent" \| null` | Optional. Defaults to `EXTRACT_ANALYSIS_MODE` (`"artifacts"`). |
| `max_turns` | `integer \| null` | Optional, range `1–32`. Defaults to `EXTRACT_AGENT_MAX_TURNS` (`16`). Used in `agent` mode. |

### `POST /analyses` Response & Error Codes

- `status: "preview"` (`dry_run: true`): returns `prepared` (and `bundle` in
  `artifacts` mode), with no `report` or LLM call.
- `status: "no_eligible_contributions"`: returns empty `report.assessments` and
  explicit `run.reason`, without calling an LLM.
- `status: "completed"`: returns validated version-2 `report` and `run` metadata
  (model/usage, digests, `git_evidence_verified: true`, `human_review_required: true`,
  plus `run.triage` or `run.agent` when applicable).

Structured errors use `{ "error": { "code": "...", "message": "..." } }`:
- `400 unknown_skill` — target skill not found in catalogs/graphs.
- `403 remote_host_not_allowed` — remote host not in `EXTRACT_REMOTE_HOSTS`.
- `404 unknown_repository` — unregistered `local:` alias.
- `413` — collection, worker IPC, or input budget limit exceeded.
- `422 invalid_request` / `invalid_source` / `invalid_ref` — validation failure.
- `429 busy` — concurrency semaphore saturated.
- `502` — Git retrieval failure or rejected/unverified provider assessment.
- `503` — missing `cloc` executable (in `artifacts` mode) or worker spawn failure.
- `504` — Git command (30s) or total analysis timeout exceeded.

## Git Access & Attribution Rules (`repository.py`)

- Git objects are read through `GitRepositoryReader` (`Pygit2Reader` using
  `pygit2`/libgit2, SHA-1 repos). Diffs use C Git with explicit
  Myers / no-renames / no-textconv policy; line ranges are parsed via `pygit2`
  (with a pure-Python unified diff fallback in `agent_tools.py` if libgit2
  rejects a patch header).
- Remotes are fetched into a temporary bare repository without tags, checkout,
  recursive submodules, LFS downloads, or code execution. Shallow repos are rejected.
- Eligible commits are ordered by descending author timestamp and ascending SHA.
  Merge commits, `Co-authored-by:` commits, empty commits, and unsupported
  changes (binary/non-UTF-8, symlinks, submodules, mode-only) are excluded with
  explicit reasons and still occupy a slot in `max_commits`.

## Execution Modes

### 1. Static Artifacts + Two-Stage Triage (`mode: "artifacts"`)

1. **Five static artifacts (`artifacts.py`, policy `static-artifacts-v2`)**:
   - `git-log.json`: selected commit SHAs, parents, recorded author metadata, messages.
   - `git-diff.json`: per-commit/per-file unified diffs and inclusive `changed_lines` (`before`/`after`).
   - `languages.json`: Pygments byte breakdown + `cloc` code/comment/blank line counts (separate snapshot and touched-files summaries).
   - `project-context.json`: snapshot tree entries + committed manifests and build/test/CI files.
   - `contribution-context.json`: before/after context snippets (individual snippets exceeding `max_context_chars` are explicitly omitted with `omitted_reason: "context_limit"` instead of aborting the commit) + Lizard `function_metrics`.
   - Separate version-1 `manifest` with scope, exclusions, coverage, tool versions, limits, and canonical SHA-256 hashes.
2. **Direct vs. Two-Stage Triage (`triage.py`, `repository-triage-v1`)**:
   - If `prepare_repository_analysis()` (`repository-artifacts-v2`) fits within
     `max_input_chars`, sends the full prepared bundle.
   - If it exceeds `max_input_chars`, builds a deterministic compact index
     (`build_triage_index`: commits, first message line, paths, `+/-` counts,
     changed function names, languages, manifests), asks the model to select up
     to 15 `(commit, path)` pairs and 5 manifests (Stage 1), fits a focused
     bundle within budget (Stage 2), and validates all citations against Git.
   - If Stage 1 returns an empty selection, completes immediately with `assessments: []`.

### 2. Bounded Agentic Mode (`mode: "agent"`, `agent.py` + `agent_tools.py`)

Designed for monorepos and large commits where eager five-artifact collection
exceeds history/file/size limits (prompt `repository-agent-v1`):

- **Lazy Git reader (`AgentGitToolbox`)**: scans up to `max(max_history, 100_000)`
  reachable commits filtering by author email directly inside `pygit2`
  (`author_history`), without materializing the five-artifact bundle upfront.
- **6 bounded read-only Git tools**:
  - `list_commits(offset, limit)` — paginated eligible commits (max 50/page).
  - `list_commit_files(commit, path_prefix, offset, limit)` — paginated paths
    for a commit without failing on >50 changed files (max 100/page).
  - `get_file_diff(commit, path)` — unified diff + exact attributable
    `changed_lines` (`MAX_DIFF_CHARS = 16_000`).
  - `get_file_context(commit, path, side, start_line, end_line)` — bounded
    `context_only` slice (`MAX_CONTEXT_LINES_PER_CALL = 150`) + Lizard summary.
  - `list_repo_files(prefix, limit)` — snapshot tree paths (`context_only`, max 100).
  - `read_repo_file(path, start_line, end_line)` — snapshot file slice (`context_only`).
- **Deterministic verification & self-correction (`submit_assessments`)**:
  - Validates schema, catalog membership, commit selection, and every cited
    `(commit, path, side, start_line, end_line)` against actual `changed_lines`.
  - On rejection, returns grouped errors plus exact `valid_changed_lines` hints
    so the agent can fix off-by-one or context-line citations in the next turn.
- **Turn & output budgets**:
  - Default `max_turns = 16` (`1–32`), `max_tool_calls_per_turn = 8`,
    `MAX_TOOL_OUTPUT_CHARS = 24_000`.
  - At `max_turns - 1` (when `max_turns >= 3`) and `max_turns`, injects a
    submission reminder to reserve a turn for correction if needed.
  - Records concise audit telemetry in `run.agent` (`used`, `turns`, `max_turns`,
    `tool_calls_count`, `validation_retries`, `verified_citations`, `tool_calls`).

## Assessment & Verification Contract

Each assessment in `report.assessments` records:
- `decision`: `"supported"`, `"insufficient_evidence"`, or `"catalog_gap"`.
- `skill_id`: existing catalog ID (or `null` exclusively for `"catalog_gap"`).
- `rationale`: explanation tied to the contribution and criteria.
- `evidence`: nonempty list of `{commit, path, side, start_line, end_line}` where
  every cited line range falls strictly inside `changed_lines` of a selected commit.

Deterministic local verification guarantees catalog membership and Git citation
provenance; it does **not** certify semantic correctness, so
`human_review_required: true` is always emitted.

## Defaults & Runtime Configuration

| Setting | Dataclass / Env Default | Notes |
| --- | --- | --- |
| `max_history` | `10_000` (eager) / `100_000` (agent) | Reachable commits scanned |
| `max_tree_files` | `5_000` | Snapshot tree limit (`artifacts` mode) |
| `max_changed_files` | `50` | Per-commit limit (`artifacts` mode; paginated in `agent` mode) |
| `max_blob_bytes` / `max_snapshot_bytes` | `1_000_000` / `20_000_000` | Blob and snapshot byte caps |
| `EXTRACT_MAX_INPUT_CHARS` | `100_000` (`60_000` in dataclass) | Complete model input budget |
| `EXTRACT_MAX_CONTEXT_CHARS` | `25_000` (`8_000` in dataclass) | Per-file/side snippet cap |
| `EXTRACT_ANALYSIS_MODE` | `artifacts` | `"artifacts"` or `"agent"` |
| `EXTRACT_AGENT_MAX_TURNS` | `16` | Default agent turn cap (`1–32`) |
| `DEEPSEEK_MODEL` / `EXTRACT_MAX_OUTPUT_TOKENS` | `deepseek-flash` / `8000` | Provider adapter defaults |
| `EXTRACT_TIMEOUT_SECONDS` / `EXTRACT_MAX_CONCURRENCY` | `120` / `2` | Worker deadline and concurrency |
| `EXTRACT_CLOC_EXECUTABLE` | `cloc` | Required only in `artifacts` mode |

## Demo Web UI & Container Packaging

- `web/` contains a minimalist dark-mode React + Vite demo UI targeting the
  agentic workflow (`mode: "agent"` by default), showing KPIs, filterable
  assessments/citations, turn-by-turn agent tool-call traces, scope metadata,
  raw JSON export, and clearly badged static benchmark presets.
- `Dockerfile` (multi-stage: `node:22-alpine` → `python:3.14-slim` with `git`,
  `cloc`, `uv`, non-root `appuser`) and `docker-compose.yml` package FastAPI and
  `web/dist` into a single container listening on port `8000`.

## Legacy CLI

The single-contribution CLI (`analyze`, `analyze-commit`, `catalog`,
`validate-report`) and version-1 report compatibility remain supported as debug
and offline verification tools.

## Next Milestones

1. Separate provider inference and final report production into the external
   consumer project, making versioned local preparation/export the primary contract.
2. Implement Phase 2 graph-based candidate retrieval and a package-level evidence
   registry (`docs/architecture-plan.md`).
3. Make the `git_command()` fetch timeout configurable for large HTTPS remotes
   (see `docs/experiments/README.md`, `exp-18`).
4. Expand human-reviewed evaluation fixtures (CSS/docs-only negative controls,
   tests, dependency updates, generated code) and evolve to async job execution
   when workload requires it.
