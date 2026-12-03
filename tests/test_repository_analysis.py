import copy
import json
import subprocess
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock, patch

from git_fixture import GitRepositoryFixture, verify_repo_report
from test_contracts import CATALOG_PATH

from extract_repo_skills.agent_tools import AgentGitToolbox
from extract_repo_skills.contracts import ValidationError, validate_report
from extract_repo_skills.repository import (
    AnalysisError,
    CollectionLimits,
    Pygit2Reader,
    open_repository,
    validate_remote,
)
from extract_repo_skills.repository_analysis import (
    RepositoryAnalysisRequest,
    ServiceSettings,
    analyze_repository,
)


def _submit_chat(assessments):
    def fake_chat(messages, tools, model, *, max_output_tokens=8_000, tool_choice="auto"):
        return (
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "call-1",
                        "type": "function",
                        "function": {
                            "name": "submit_assessments",
                            "arguments": json.dumps({"assessments": assessments}),
                        },
                    }
                ],
            },
            {"provider": "fake", "requested_model": model, "usage": None},
        )

    return fake_chat


class RepositoryAnalysisTests(GitRepositoryFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.email = self.report["contributor_email"]
        self.settings = ServiceSettings(
            local_repositories={"fixture": str(self.repo)},
            catalog_path=str(CATALOG_PATH),
        )
        self.reader = Pygit2Reader(self.repo)
        self.addCleanup(self.reader.close)

    def toolbox(self, **options):
        return AgentGitToolbox(
            options.pop("reader", self.reader),
            options.pop("repository", "local:fixture"),
            options.pop("emails", [self.email]),
            options.pop("ref", "HEAD"),
            options.pop("max_commits", 50),
            options.pop("limits", CollectionLimits()),
            self.catalog,
        )

    def analyze(self, agent_chat=None, **options):
        return analyze_repository(
            RepositoryAnalysisRequest(
                "local:fixture",
                options.pop("emails", [self.email]),
                options.pop("skill", "css"),
                **options,
            ),
            self.settings,
            Path(self.temp.name),
            agent_chat=agent_chat,
        )

    def test_preview_is_reproducible_and_never_includes_worktree_content(self):
        self.write("README.md", "PRIVATE UNCOMMITTED DATA\n")
        self.write("untracked.py", "PRIVATE UNTRACKED DATA\n")
        first = self.analyze(dry_run=True)
        second = self.analyze(dry_run=True)
        self.assertEqual(first, second)
        self.assertEqual(first["status"], "preview")
        self.assertEqual(first["prepared"]["mode"], "agent")
        self.assertNotIn("PRIVATE", json.dumps(first))

    def test_diff_citations_handle_root_edit_and_deletion(self):
        tb = self.toolbox()
        root_diff = tb.get_file_diff(self.root_commit, "style.css")
        self.assertEqual(root_diff["changed_lines"], {"before": [], "after": [[1, 4]]})
        edit_diff = tb.get_file_diff(self.commit, "style.css")
        self.assertEqual(
            edit_diff["changed_lines"], {"before": [[3, 3]], "after": [[3, 6]]}
        )
        self.git("rm", "-q", "style.css")
        self.git("commit", "-q", "-m", "Remove stylesheet")
        deleted = self.git("rev-parse", "HEAD")
        tb2 = self.toolbox()
        del_diff = tb2.get_file_diff(deleted, "style.css")
        self.assertEqual(del_diff["changed_lines"], {"before": [[1, 7]], "after": []})

    def test_multi_email_attribution_excludes_other_authors_and_other_branches(self):
        self.git("config", "user.email", "work@example.invalid")
        self.write("work.css", "body { display: flex; }\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Work identity")
        work = self.git("rev-parse", "HEAD")
        self.git("config", "user.email", "someone@example.invalid")
        self.write("other.css", "body { display: grid; }\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Another author")
        other = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "-c", "feature")
        self.git("config", "user.email", self.email)
        self.write("branch.css", "body { color: pink; }\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Unmerged work")
        feature = self.git("rev-parse", "HEAD")

        tb = self.toolbox(emails=[self.email, "work@example.invalid"], ref="main")
        selected = tb.selection["selected"]
        self.assertIn(work, [item["commit"] for item in selected])
        self.assertNotIn(other, [item["commit"] for item in selected])
        self.assertNotIn(feature, [item["commit"] for item in selected])
        assessments = [
            {
                "decision": "catalog_gap",
                "skill_id": None,
                "rationale": "Contribution outside this reference subset",
                "evidence": [
                    {
                        "commit": work,
                        "path": "work.css",
                        "side": "after",
                        "start_line": 1,
                        "end_line": 1,
                    }
                ],
            }
        ]
        res = tb.submit_assessments(assessments)
        self.assertTrue(res["accepted"])
        self.assertEqual(verify_repo_report(tb.accepted_report, self.catalog, self.repo), 1)

    def test_commit_limit_is_explicit_and_uses_author_date_then_sha(self):
        tb = self.toolbox(max_commits=1)
        selection = tb.selection
        _, matching = self.reader.author_history(self.commit, [self.email])
        expected = matching[0]["commit"]
        self.assertEqual(selection["selected"][0]["commit"], expected)
        self.assertEqual(selection["omitted_by_commit_limit"], 1)
        self.assertFalse(selection["coverage_complete"])

    def test_coauthors_and_merges_have_explicit_exclusions(self):
        self.write("coauthor.css", "body { color: red; }\n")
        self.git("add", ".")
        self.git(
            "commit",
            "-q",
            "-m",
            "Shared\n\nCo-authored-by: Other <other@example.invalid>",
        )
        coauthor = self.git("rev-parse", "HEAD")
        merge = self.git(
            "commit-tree",
            "HEAD^{tree}",
            "-p",
            coauthor,
            "-p",
            self.root_commit,
            "-m",
            "Merge",
        )
        self.git("update-ref", "HEAD", merge)
        selection = self.toolbox().selection
        reasons = {item["commit"]: item["reason"] for item in selection["excluded"]}
        self.assertEqual(
            reasons,
            {
                coauthor: "coauthor_requires_review",
                merge: "merge_requires_review",
            },
        )
        self.assertFalse(selection["coverage_complete"])

    def test_docs_only_in_python_project_cannot_cite_unchanged_python(self):
        self.write("main.py", "print('application')\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Application")
        self.git("config", "user.email", "docs@example.invalid")
        self.write("README.md", "Clarified documentation\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Docs")
        tb = self.toolbox(emails=["docs@example.invalid"])
        res = tb.submit_assessments(
            [
                {
                    "decision": "catalog_gap",
                    "skill_id": None,
                    "rationale": "Not attributable",
                    "evidence": [
                        {
                            "commit": self.git("rev-parse", "HEAD"),
                            "path": "main.py",
                            "side": "after",
                            "start_line": 1,
                            "end_line": 1,
                        }
                    ],
                }
            ]
        )
        self.assertFalse(res["accepted"])

    def test_submission_rejects_invented_skills_context_and_out_of_scope_commits(self):
        tb = self.toolbox()
        for skill_id, commit, path, line in (
            ("invented.skill", self.commit, "style.css", 5),
            ("css.media-queries", self.commit, "style.css", 2),
            ("css.media-queries", self.commit, "README.md", 1),
            ("css.media-queries", "f" * 40, "style.css", 5),
        ):
            bad = copy.deepcopy(self.report["assessments"])
            bad[0]["skill_id"] = skill_id
            bad[0]["evidence"][0].update(
                commit=commit, path=path, start_line=line, end_line=line
            )
            with self.subTest(skill=skill_id, commit=commit, line=line):
                res = tb.submit_assessments(bad)
                self.assertFalse(res["accepted"])

    def test_valid_assessment_records_v2_and_no_eligible_contribution_skips_llm(self):
        chat_fn = Mock(side_effect=_submit_chat(self.report["assessments"]))
        result = self.analyze(chat_fn)
        self.assertEqual(result["status"], "completed")
        validate_report(result["report"], self.catalog)
        self.assertEqual(result["report"]["schema_version"], 2)
        self.assertTrue(result["run"]["git_evidence_verified"])
        chat_fn.reset_mock()
        empty = self.analyze(chat_fn, emails=["absent@example.invalid"])
        self.assertEqual(empty["status"], "no_eligible_contributions")
        self.assertEqual(empty["report"]["assessments"], [])
        chat_fn.assert_not_called()
        validate_report(empty["report"], self.catalog)

    def test_forged_coverage_is_rejected_even_without_citations(self):
        result = self.analyze(_submit_chat([]))
        report = result["report"]
        report["selection"].update(
            reachable_commits=1, matching_commits=1, considered_commits=1
        )
        report["selection"]["selected"] = report["selection"]["selected"][:1]
        validate_report(report, self.catalog)
        with self.assertRaisesRegex(ValidationError, "coverage"):
            verify_repo_report(report, self.catalog, self.repo)

    def test_literal_unicode_paths_and_missing_final_newline_keep_citations(self):
        path = "styles à\t.css"
        self.write(path, "body { display: grid; }")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Literal path")
        commit = self.git("rev-parse", "HEAD")
        tb = self.toolbox()
        diff_res = tb.get_file_diff(commit, path)
        self.assertEqual(diff_res["path"], path)
        self.assertEqual(diff_res["changed_lines"]["after"], [[1, 1]])
        ctx_res = tb.get_file_context(commit, path, "after", 1, 5)
        self.assertIn("body { display: grid; }", ctx_res["content"])

    def test_history_limit_fails_before_provider_call(self):
        chat_fn = Mock()
        with self.assertRaises(AnalysisError) as caught:
            analyze_repository(
                RepositoryAnalysisRequest("local:fixture", [self.email], "css"),
                replace(self.settings, limits=CollectionLimits(max_history=1)),
                Path(self.temp.name),
                agent_chat=chat_fn,
            )
        self.assertEqual(caught.exception.status, 413)
        chat_fn.assert_not_called()

    def test_shallow_history_and_invalid_ref_are_rejected(self):
        shallow = Path(self.temp.name) / "shallow"
        self.git("clone", "-q", "--depth=1", self.repo.as_uri(), str(shallow))
        with self.assertRaisesRegex(AnalysisError, "complete history"):
            Pygit2Reader(shallow)
        with self.assertRaisesRegex(AnalysisError, "resolve"):
            self.toolbox(ref="missing")

    def test_generic_remote_fetch_uses_git_transport_and_works_with_bare_objects(self):
        # Simulate only the network transport using real local Git objects. No
        # forge API or host-specific contribution endpoint participates.
        from extract_repo_skills.repository import git_command

        def transport(root, *args):
            if args[0] == "fetch":
                command = [
                    "git",
                    "-C",
                    str(root),
                    "fetch",
                    "-q",
                    "--no-tags",
                    str(self.repo),
                    "HEAD",
                    "+refs/heads/*:refs/heads/*",
                ]
                subprocess.run(command, check=True, capture_output=True)
                return b""
            return git_command(root, *args)

        with (
            patch("extract_repo_skills.repository.git_command", side_effect=transport),
            open_repository(
                "https://git.example.org/team/project.git",
                {},
                ("git.example.org",),
                Path(self.temp.name),
            ) as reader,
        ):
            remote_tb = self.toolbox(
                reader=reader,
                repository="https://git.example.org/team/project.git",
            )
            remote_diff = remote_tb.get_file_diff(self.commit, "style.css")
        self.assertEqual(
            remote_diff["changed_lines"],
            self.toolbox().get_file_diff(self.commit, "style.css")["changed_lines"],
        )
        self.assertFalse(
            (Path(self.temp.name) / "repository.git" / "style.css").exists()
        )

    def test_remote_policy_and_request_contract_reject_ambiguous_inputs(self):
        for url in (
            "file:///etc",
            "https://git.example.org/x?token=secret",
            "ssh://-command@git.example.org/x",
            "https://user:secret@git.example.org/x",
            "ext::arbitrary",
            "/tmp/repo",
        ):
            with self.subTest(url=url), self.assertRaises(AnalysisError):
                validate_remote(url, ("git.example.org",))
        self.assertEqual(
            validate_remote(
                "ssh://git@git.example.org/team/project.git", ("git.example.org",)
            ),
            "ssh://git@git.example.org/team/project.git",
        )
        with self.assertRaises(AnalysisError) as caught:
            validate_remote("https://other.example.org/repo.git", ("git.example.org",))
        self.assertEqual(caught.exception.status, 403)
        for emails in ([self.email, self.email], ["Display Name"], []):
            with self.assertRaises(AnalysisError):
                RepositoryAnalysisRequest("local:fixture", emails, "css")
