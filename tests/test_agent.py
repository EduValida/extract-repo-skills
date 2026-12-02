import json
import unittest
from pathlib import Path
from unittest.mock import Mock

from fastapi.testclient import TestClient
from test_contracts import CATALOG_PATH
from test_git_evidence import GitRepositoryFixture

from extract_repo_skills.agent import AGENT_PROMPT_VERSION
from extract_repo_skills.agent_tools import AgentGitToolbox, _parse_unified_diff_fallback
from extract_repo_skills.api import create_app
from extract_repo_skills.artifacts import CollectionLimits
from extract_repo_skills.contracts import validate_report
from extract_repo_skills.git_evidence import verify_git_evidence
from extract_repo_skills.repository import AnalysisError, Pygit2Reader
from extract_repo_skills.repository_analysis import (
    RepositoryAnalysisRequest,
    ServiceSettings,
    analyze_repository,
)


def _tool_call(call_id: str, name: str, arguments: dict) -> dict:
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)},
    }


class AgenticToolsTests(GitRepositoryFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.email = self.report["contributor_email"]
        self.settings = ServiceSettings(
            local_repositories={"fixture": str(self.repo)},
            catalog_path=str(CATALOG_PATH),
        )
        self.reader = Pygit2Reader(self.repo)
        self.addCleanup(self.reader.close)

    def test_lazy_git_helpers_and_large_commit_pagination(self):
        # Commit com 60 arquivos (acima do max_changed_files=50 da coleta eager).
        (self.repo / "many").mkdir()
        for idx in range(60):
            self.write(f"many/file_{idx:02d}.css", f".c{idx} {{ color: red; }}\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Add sixty stylesheets")
        big_commit = self.git("rev-parse", "HEAD")

        # Outro autor não deve aparecer na seleção do usuário.
        self.git("config", "user.email", "other@example.invalid")
        self.write("other.py", "print('hello')\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Other author commit")

        toolbox = AgentGitToolbox(
            self.reader,
            "local:fixture",
            [self.email],
            "HEAD",
            50,
            CollectionLimits(max_changed_files=10),
            self.catalog,
        )
        commits_page = toolbox.list_commits(offset=0, limit=10)
        shas = [c["commit"] for c in commits_page["commits"]]
        self.assertIn(big_commit, shas)
        self.assertIn(self.commit, shas)

        files_page1 = toolbox.list_commit_files(big_commit, path_prefix="many/", offset=0, limit=25)
        self.assertEqual(files_page1["total_matching_files"], 60)
        self.assertEqual(len(files_page1["files"]), 25)
        self.assertTrue(files_page1["has_more"])

        diff_res, ok = toolbox.execute("get_file_diff", {"commit": big_commit, "path": "many/file_00.css"})
        self.assertTrue(ok)
        self.assertEqual(diff_res["changed_lines"], {"before": [], "after": [[1, 1]]})

        ctx_res, ok = toolbox.execute(
            "get_file_context",
            {"commit": big_commit, "path": "many/file_00.css", "side": "after", "start_line": 1, "end_line": 10},
        )
        self.assertTrue(ok)
        self.assertEqual(ctx_res["role"], "context_only")
        self.assertIn("1: .c0", ctx_res["content"])

        tree_res, ok = toolbox.execute("list_repo_files", {"prefix": "many", "limit": 5})
        self.assertTrue(ok)
        self.assertEqual(len(tree_res["files"]), 5)
        self.assertTrue(tree_res["truncated"])

        snap_res, ok = toolbox.execute("read_repo_file", {"path": "other.py", "start_line": 1, "end_line": 5})
        self.assertTrue(ok)
        self.assertEqual(snap_res["role"], "context_only")
        self.assertIn("print('hello')", snap_res["content"])

        # Segurança: rejeita path traversal e commit fora da seleção.
        err, ok = toolbox.execute("read_repo_file", {"path": "../etc/passwd"})
        self.assertFalse(ok)
        self.assertIn("error", err)
        err, ok = toolbox.execute("get_file_diff", {"commit": "f" * 40, "path": "style.css"})
        self.assertFalse(ok)

    def test_unified_diff_fallback_parser_tracks_added_and_removed_lines(self):
        patch = (
            "diff --git a/a.py b/a.py\n"
            "--- a/a.py\n"
            "+++ b/a.py\n"
            "@@ -2,4 +2,5 @@ def f():\n"
            " keep\n"
            "-old1\n"
            "-old2\n"
            "+new1\n"
            "+new2\n"
            "+new3\n"
            " tail\n"
        )
        self.assertEqual(
            _parse_unified_diff_fallback(patch),
            {"before": [[3, 4]], "after": [[3, 5]]},
        )

    def test_agent_loop_explores_self_corrects_citation_and_passes_git_verification(self):
        turn = {"count": 0}

        def fake_chat(messages, tools, model, *, max_output_tokens=8_000, tool_choice="auto"):
            turn["count"] += 1
            if turn["count"] == 1:
                return (
                    {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": [
                            _tool_call("c1", "list_commit_files", {"commit": self.commit}),
                            _tool_call("c2", "get_file_diff", {"commit": self.commit, "path": "style.css"}),
                        ],
                    },
                    {"provider": "fake", "requested_model": model, "usage": {"prompt_tokens": 200, "completion_tokens": 50, "total_tokens": 250}},
                )
            if turn["count"] == 2:
                # Submete propositalmente uma linha inalterada (linha 2) para testar a autocorreção.
                bad = [
                    {
                        **self.report["assessments"][0],
                        "evidence": [
                            {
                                "commit": self.commit,
                                "path": "style.css",
                                "side": "after",
                                "start_line": 2,
                                "end_line": 2,
                            }
                        ],
                    }
                ]
                return (
                    {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": [_tool_call("c3", "submit_assessments", {"assessments": bad})],
                    },
                    {"provider": "fake", "requested_model": model, "usage": {"prompt_tokens": 300, "completion_tokens": 60, "total_tokens": 360}},
                )
            # Verifica que o hint com valid_changed_lines foi entregue ao modelo na rodada anterior.
            last_tool_msg = json.loads(messages[-1]["content"])
            self.assertFalse(last_tool_msg["accepted"])
            self.assertIn("valid_changed_lines", last_tool_msg["hint"])
            self.assertEqual(len(last_tool_msg["errors"]), 1)
            return (
                {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        _tool_call(
                            "c4",
                            "submit_assessments",
                            {"assessments": self.report["assessments"]},
                        )
                    ],
                },
                {"provider": "fake", "requested_model": model, "usage": {"prompt_tokens": 350, "completion_tokens": 70, "total_tokens": 420}},
            )

        result = analyze_repository(
            RepositoryAnalysisRequest("local:fixture", [self.email], "css", mode="agent", max_turns=5),
            self.settings,
            Path(self.temp.name),
            agent_chat=fake_chat,
        )
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["report"]["schema_version"], 2)
        self.assertEqual(result["report"]["assessments"], self.report["assessments"])
        self.assertEqual(result["run"]["prompt_version"], AGENT_PROMPT_VERSION)
        self.assertTrue(result["run"]["git_evidence_verified"])
        self.assertEqual(result["run"]["usage"]["total_tokens"], 1030)
        self.assertEqual(result["run"]["agent"]["turns"], 3)
        self.assertEqual(result["run"]["agent"]["validation_retries"], 1)
        self.assertEqual(result["run"]["agent"]["verified_citations"], 1)
        validate_report(result["report"], self.catalog)
        self.assertEqual(verify_git_evidence(result["report"], self.catalog, self.repo), 1)

    def test_agent_rejects_invented_skill_and_fails_502_when_turns_exhausted(self):
        def always_invented(messages, tools, model, *, max_output_tokens=8_000, tool_choice="auto"):
            bad = [
                {
                    "decision": "supported",
                    "skill_id": "css.invented-skill",
                    "rationale": "Invented",
                    "evidence": self.report["assessments"][0]["evidence"],
                }
            ]
            return (
                {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [_tool_call("c1", "submit_assessments", {"assessments": bad})],
                },
                {"provider": "fake", "requested_model": model, "usage": None},
            )

        with self.assertRaises(AnalysisError) as caught:
            analyze_repository(
                RepositoryAnalysisRequest("local:fixture", [self.email], "css", mode="agent", max_turns=2),
                self.settings,
                Path(self.temp.name),
                agent_chat=always_invented,
            )
        self.assertEqual(caught.exception.status, 502)
        self.assertEqual(caught.exception.code, "assessment_rejected")

    def test_submit_assessments_reports_all_citation_errors_in_one_pass(self):
        toolbox = AgentGitToolbox(
            self.reader,
            "local:fixture",
            [self.email],
            "HEAD",
            50,
            CollectionLimits(),
            self.catalog,
        )
        bad_two = [
            {
                **self.report["assessments"][0],
                "evidence": [
                    {
                        "commit": self.commit,
                        "path": "style.css",
                        "side": "after",
                        "start_line": 1,
                        "end_line": 1,
                    },
                    {
                        "commit": self.commit,
                        "path": "style.css",
                        "side": "after",
                        "start_line": 2,
                        "end_line": 2,
                    },
                ],
            }
        ]
        res, ok = toolbox.execute("submit_assessments", {"assessments": bad_two})
        self.assertFalse(ok)
        self.assertEqual(len(res["errors"]), 2)
        self.assertIn("valid_changed_lines", res["errors"][0]["hint"])
        self.assertIn("valid_changed_lines", res["errors"][1]["hint"])

    def test_agent_dry_run_and_no_eligible_commits_skip_llm(self):
        chat_fn = Mock()
        preview = analyze_repository(
            RepositoryAnalysisRequest("local:fixture", [self.email], "css", mode="agent", dry_run=True),
            self.settings,
            Path(self.temp.name),
            agent_chat=chat_fn,
        )
        self.assertEqual(preview["status"], "preview")
        self.assertEqual(preview["prepared"]["mode"], "agent")
        self.assertTrue(preview["prepared"]["tools"])
        chat_fn.assert_not_called()

        empty = analyze_repository(
            RepositoryAnalysisRequest("local:fixture", ["absent@example.invalid"], "css", mode="agent"),
            self.settings,
            Path(self.temp.name),
            agent_chat=chat_fn,
        )
        self.assertEqual(empty["status"], "no_eligible_contributions")
        self.assertEqual(empty["report"]["assessments"], [])
        validate_report(empty["report"], self.catalog)
        chat_fn.assert_not_called()

    def test_api_accepts_agent_mode_and_validates_bounds(self):
        async def runner(request, configured):
            return analyze_repository(
                RepositoryAnalysisRequest.from_dict(request),
                configured,
                Path(self.temp.name),
            )

        with TestClient(create_app(self.settings, runner=runner)) as client:
            ok_resp = client.post(
                "/analyses",
                json={
                    "repository": "local:fixture",
                    "user": {"emails": [self.email]},
                    "skill": "css",
                    "mode": "agent",
                    "max_turns": 6,
                    "dry_run": True,
                },
            )
            self.assertEqual(ok_resp.status_code, 200, ok_resp.text)
            self.assertEqual(ok_resp.json()["prepared"]["mode"], "agent")

            for bad_extra in ({"mode": "unknown"}, {"max_turns": 0}, {"max_turns": 99}):
                resp = client.post(
                    "/analyses",
                    json={
                        "repository": "local:fixture",
                        "user": {"emails": [self.email]},
                        "skill": "css",
                        **bad_extra,
                    },
                )
                self.assertEqual(resp.status_code, 422, resp.text)


if __name__ == "__main__":
    unittest.main()
