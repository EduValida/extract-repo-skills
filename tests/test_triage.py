import json
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock

from test_contracts import CATALOG_PATH
from test_git_evidence import GitRepositoryFixture

from extract_repo_skills.artifacts import CollectionLimits, canonical, collect_bundle
from extract_repo_skills.contracts import ValidationError, validate_report
from extract_repo_skills.git_evidence import verify_git_evidence
from extract_repo_skills.repository import AnalysisError, Pygit2Reader
from extract_repo_skills.repository_analysis import (
    RepositoryAnalysisRequest,
    ServiceSettings,
    analyze_repository,
    prepare_repository_analysis,
    resolve_skill_catalog,
)
from extract_repo_skills.triage import (
    TRIAGE_PROMPT_VERSION,
    build_triage_index,
    filter_bundle_for_assessment,
    parse_triage_selection,
)


class TriageFlowTests(GitRepositoryFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.email = self.report["contributor_email"]
        self.settings = ServiceSettings(
            local_repositories={"fixture": str(self.repo)},
            catalog_path=str(CATALOG_PATH),
        )
        self.reader = Pygit2Reader(self.repo)
        self.addCleanup(self.reader.close)

    def _add_noise_commits(self, count: int = 3, lines: int = 80) -> list[str]:
        (self.repo / "docs").mkdir(exist_ok=True)
        shas = []
        for idx in range(count):
            content = "".join(f"notes line {i} in doc {idx}\n" for i in range(lines))
            self.write(f"docs/notes_{idx}.md", content)
            self.git("add", ".")
            self.git("commit", "-q", "-m", f"Add large notes {idx}")
            shas.append(self.git("rev-parse", "HEAD"))
        return shas

    def test_triage_index_is_compact_and_preserves_commit_metadata(self):
        self.write("pyproject.toml", "[project]\nname = 'fixture'\n")
        self.write("app.py", "def compute(x):\n    return x + 1\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Add app and manifest\n\nDetailed body")
        head = self.git("rev-parse", "HEAD")

        bundle = collect_bundle(
            self.reader,
            "local:fixture",
            [self.email],
            "HEAD",
            50,
            CollectionLimits(),
            enforce_input_limit=False,
        )
        index = build_triage_index(bundle)
        self.assertLess(len(canonical(index)), len(canonical(bundle)))
        self.assertIn("pyproject.toml", index["manifests"])
        head_entry = next(item for item in index["commits"] if item["commit"] == head)
        self.assertEqual(head_entry["message"], "Add app and manifest")
        app_file = next(item for item in head_entry["files"] if item["path"] == "app.py")
        self.assertEqual(app_file["added_lines"], 2)
        self.assertEqual(app_file["removed_lines"], 0)
        self.assertIn("compute", app_file["functions"])

    def test_parse_triage_selection_deduplicates_ignores_unknown_and_rejects_malformed(self):
        bundle = collect_bundle(
            self.reader,
            "local:fixture",
            [self.email],
            "HEAD",
            50,
            CollectionLimits(),
            enforce_input_limit=False,
        )
        selected, manifests, ignored = parse_triage_selection(
            {
                "selected": [
                    {"commit": self.commit, "path": "style.css"},
                    {"commit": self.commit, "path": "style.css"},
                    {"commit": "0" * 40, "path": "nonexistent.py"},
                ],
                "manifests": ["missing.toml"],
            },
            bundle,
        )
        self.assertEqual(selected, [(self.commit, "style.css")])
        self.assertEqual(manifests, [])
        self.assertEqual(ignored, 2)

        for bad in ([], {}, {"selected": "not-a-list"}, {"selected": [{"commit": 123, "path": "a"}]}):
            with self.subTest(bad=bad), self.assertRaises(ValidationError):
                parse_triage_selection(bad, bundle)

    def test_two_stage_triage_runs_when_bundle_exceeds_input_limit_and_validates_evidence(self):
        self._add_noise_commits(count=4, lines=80)
        full_bundle = collect_bundle(
            self.reader,
            "local:fixture",
            [self.email],
            "HEAD",
            50,
            CollectionLimits(),
            enforce_input_limit=False,
        )
        catalog, allowed_ids, tree = resolve_skill_catalog("css", self.settings)
        full_request = prepare_repository_analysis(
            full_bundle,
            catalog,
            1_000_000,
            skill="css",
            allowed_skill_ids=allowed_ids,
            tree=tree,
        )["request"]
        focused = filter_bundle_for_assessment(
            full_bundle, [(self.commit, "style.css")], []
        )
        focused_request = prepare_repository_analysis(
            focused,
            catalog,
            1_000_000,
            skill="css",
            allowed_skill_ids=allowed_ids,
            tree=tree,
        )["request"]
        # Escolhe um limite entre o pacote focado e o pacote completo para forçar a triagem.
        tight_limit = len(canonical(focused_request)) + 2_000
        self.assertLess(tight_limit, len(canonical(full_request)))

        calls = []

        def fake_provider(prepared, model, *, max_output_tokens=8_000):
            calls.append(prepared)
            if prepared.get("stage") == "triage":
                return (
                    {
                        "selected": [
                            {"commit": self.commit, "path": "style.css"},
                            {"commit": "f" * 40, "path": "hallucinated.css"},
                        ],
                        "manifests": [],
                    },
                    {"provider": "fake", "stage": "triage"},
                )
            return (
                {"assessments": self.report["assessments"]},
                {"provider": "fake", "stage": "assessment"},
            )

        tight_settings = replace(
            self.settings, limits=CollectionLimits(max_input_chars=tight_limit)
        )
        result = analyze_repository(
            RepositoryAnalysisRequest("local:fixture", [self.email], "css"),
            tight_settings,
            Path(self.temp.name),
            provider=fake_provider,
        )

        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["prompt_version"], TRIAGE_PROMPT_VERSION)
        self.assertEqual(result["status"], "completed")
        self.assertTrue(result["run"]["triage"]["used"])
        self.assertEqual(
            result["run"]["triage"]["selected_files"],
            [{"commit": self.commit, "path": "style.css"}],
        )
        self.assertEqual(result["run"]["triage"]["ignored_invalid"], 1)
        self.assertEqual(result["run"]["triage"]["dropped_by_budget"], 0)
        validate_report(result["report"], self.catalog)
        self.assertEqual(verify_git_evidence(result["report"], self.catalog, self.repo), 1)

        # Stage 2 deve conter apenas o arquivo selecionado pela triagem.
        stage2_payload = json.loads(calls[1]["request"]["messages"][1]["content"])
        diff_commits = stage2_payload["bundle"]["artifacts"]["git-diff.json"]["commits"]
        self.assertEqual(
            [(c["commit"], [f["path"] for f in c["files"]]) for c in diff_commits],
            [(self.commit, ["style.css"])],
        )

    def test_two_stage_triage_empty_selection_skips_stage2(self):
        self._add_noise_commits(count=4, lines=80)
        provider = Mock(
            return_value=({"selected": [], "manifests": []}, {"provider": "fake"})
        )
        tight_settings = replace(
            self.settings, limits=CollectionLimits(max_input_chars=15_000)
        )
        result = analyze_repository(
            RepositoryAnalysisRequest("local:fixture", [self.email], "css"),
            tight_settings,
            Path(self.temp.name),
            provider=provider,
        )
        self.assertEqual(provider.call_count, 1)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["report"]["assessments"], [])
        self.assertTrue(result["run"]["triage"]["used"])
        self.assertEqual(result["run"]["triage"]["selected_files"], [])
        validate_report(result["report"], self.catalog)

    def test_two_stage_triage_dry_run_previews_triage_request(self):
        self._add_noise_commits(count=4, lines=80)
        provider = Mock()
        tight_settings = replace(
            self.settings, limits=CollectionLimits(max_input_chars=15_000)
        )
        result = analyze_repository(
            RepositoryAnalysisRequest("local:fixture", [self.email], "css", dry_run=True),
            tight_settings,
            Path(self.temp.name),
            provider=provider,
        )
        provider.assert_not_called()
        self.assertEqual(result["status"], "preview")
        self.assertEqual(result["prepared"]["stage"], "triage")
        self.assertEqual(result["prepared"]["prompt_version"], TRIAGE_PROMPT_VERSION)

    def test_two_stage_triage_drops_low_priority_items_to_fit_budget(self):
        noise_shas = self._add_noise_commits(count=4, lines=80)
        full_bundle = collect_bundle(
            self.reader,
            "local:fixture",
            [self.email],
            "HEAD",
            50,
            CollectionLimits(),
            enforce_input_limit=False,
        )
        catalog, allowed_ids, tree = resolve_skill_catalog("css", self.settings)
        focused_one = filter_bundle_for_assessment(
            full_bundle, [(self.commit, "style.css")], []
        )
        one_size = len(
            canonical(
                prepare_repository_analysis(
                    focused_one,
                    catalog,
                    1_000_000,
                    skill="css",
                    allowed_skill_ids=allowed_ids,
                    tree=tree,
                )["request"]
            )
        )
        # Orçamento suficiente para style.css, mas insuficiente para style.css + 4 docs grandes.
        tight_limit = one_size + 1_500

        def fake_provider(prepared, model, *, max_output_tokens=8_000):
            if prepared.get("stage") == "triage":
                return (
                    {
                        "selected": [
                            {"commit": self.commit, "path": "style.css"},
                            *[
                                {"commit": sha, "path": f"docs/notes_{idx}.md"}
                                for idx, sha in enumerate(noise_shas)
                            ],
                        ],
                        "manifests": [],
                    },
                    {"provider": "fake"},
                )
            return (
                {"assessments": self.report["assessments"]},
                {"provider": "fake"},
            )

        tight_settings = replace(
            self.settings, limits=CollectionLimits(max_input_chars=tight_limit)
        )
        result = analyze_repository(
            RepositoryAnalysisRequest("local:fixture", [self.email], "css"),
            tight_settings,
            Path(self.temp.name),
            provider=fake_provider,
        )
        self.assertEqual(result["status"], "completed")
        self.assertGreater(result["run"]["triage"]["dropped_by_budget"], 0)
        self.assertEqual(
            result["run"]["triage"]["selected_files"][0],
            {"commit": self.commit, "path": "style.css"},
        )

    def test_invalid_triage_output_returns_502_assessment_rejected(self):
        self._add_noise_commits(count=4, lines=80)
        provider = Mock(return_value=({"unexpected": True}, {"provider": "fake"}))
        tight_settings = replace(
            self.settings, limits=CollectionLimits(max_input_chars=15_000)
        )
        with self.assertRaises(AnalysisError) as caught:
            analyze_repository(
                RepositoryAnalysisRequest("local:fixture", [self.email], "css"),
                tight_settings,
                Path(self.temp.name),
                provider=provider,
            )
        self.assertEqual(caught.exception.status, 502)
        self.assertEqual(caught.exception.code, "assessment_rejected")

    def test_oversized_file_context_is_omitted_explicitly_without_aborting_commit(self):
        # Simula um commit que altera um lockfile gigante junto com CSS real.
        self.write("uv.lock", "".join(f"pkg-{i} = '1.0.{i}'\n" for i in range(400)))
        self.write("extra.css", "@media (min-width: 768px) { .card { display: grid; } }\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Update lockfile and responsive card")
        head = self.git("rev-parse", "HEAD")

        bundle = collect_bundle(
            self.reader,
            "local:fixture",
            [self.email],
            "HEAD",
            50,
            CollectionLimits(max_context_chars=500),
            enforce_input_limit=False,
        )
        entries = bundle["artifacts"]["contribution-context.json"]["entries"]
        lock_entry = next(
            e for e in entries if e["commit"] == head and e["path"] == "uv.lock"
        )
        css_entry = next(
            e for e in entries if e["commit"] == head and e["path"] == "extra.css"
        )
        self.assertEqual(lock_entry["snippets"], [])
        self.assertEqual(lock_entry["omitted_reason"], "context_limit")
        self.assertTrue(css_entry["snippets"])
        self.assertNotIn("omitted_reason", css_entry)


if __name__ == "__main__":
    unittest.main()
