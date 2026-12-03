import sys
import unittest
from unittest.mock import Mock, patch

from extract_repo_skills.repository import AnalysisError
from extract_repo_skills.static_metrics import _functions, lizard_change


class StaticMetricsTests(unittest.TestCase):
    def test_lizard_pairs_affected_function_and_keeps_unmodified_baseline_side(self):
        before = "def f(x):\n    return x\n\ndef untouched():\n    return 0\n"
        after = "def f(x):\n    if x:\n        return 1\n    return x\n\ndef untouched():\n    return 0\n"
        metrics = lizard_change(
            "a.py",
            {"snapshot": "a" * 40, "blob": "b" * 40, "text": before},
            {"snapshot": "c" * 40, "blob": "d" * 40, "text": after},
            {"before": [], "after": [[2, 3]]},
        )
        self.assertEqual(metrics["status"], "ok")
        self.assertEqual(
            [item["name"] for item in metrics["before"]["functions"]], ["f"]
        )
        self.assertEqual(
            [item["name"] for item in metrics["after"]["functions"]], ["f"]
        )
        self.assertEqual(metrics["before"]["functions"][0]["changed_lines"], [])
        self.assertEqual(metrics["after"]["functions"][0]["changed_lines"], [[2, 3]])
        self.assertEqual(metrics["comparisons"][0]["delta"]["cyclomatic_complexity"], 1)
        self.assertEqual(metrics["comparisons"][0]["status"], "paired_by_unique_name")

    def test_lizard_added_deleted_unsupported_and_no_function_results_are_distinct(
        self,
    ):
        source = {
            "snapshot": "a" * 40,
            "blob": "b" * 40,
            "text": "def f(x):\n    return x\n",
        }
        added = lizard_change("a.py", None, source, {"before": [], "after": [[1, 2]]})
        self.assertEqual(added["before"]["status"], "file_absent")
        self.assertEqual(added["comparisons"][0]["status"], "unmatched_after")
        self.assertIsNone(added["comparisons"][0]["delta"])
        removed = lizard_change("a.py", source, None, {"before": [[1, 2]], "after": []})
        self.assertEqual(removed["after"]["status"], "file_absent")
        self.assertEqual(removed["comparisons"][0]["status"], "unmatched_before")
        unsupported = lizard_change(
            "a.md", None, source, {"before": [], "after": [[1, 2]]}
        )
        self.assertEqual(unsupported["status"], "not_applicable")
        self.assertEqual(unsupported["after"]["status"], "not_applicable")
        global_only = lizard_change(
            "a.py",
            None,
            {**source, "text": "x = 1\n"},
            {"before": [], "after": [[1, 1]]},
        )
        self.assertEqual(global_only["status"], "no_changed_functions_detected")
        self.assertEqual(global_only["after"]["status"], "no_functions_detected")

    def test_lizard_ambiguous_names_never_produce_a_delta(self):
        source = {
            "snapshot": "a" * 40,
            "blob": "b" * 40,
            "text": "def f():\n    return 1\n\ndef f():\n    return 2\n",
        }
        metrics = lizard_change(
            "a.py", source, source, {"before": [[1, 2]], "after": [[1, 2]]}
        )
        self.assertEqual(metrics["comparisons"][0]["status"], "ambiguous")
        self.assertIsNone(metrics["comparisons"][0]["delta"])

    def test_lizard_source_directives_do_not_suppress_functions_or_metrics(self):
        text = "# GENERATED CODE\ndef f(x):\n    #lizard forgive\n    if x:\n        return 1\n    return 0\n"
        functions = _functions("a.py", text)
        self.assertEqual(len(functions), 1)
        self.assertEqual(functions[0]["start_line"], 2)
        self.assertEqual(functions[0]["end_line"], 6)
        self.assertEqual(functions[0]["cyclomatic_complexity"], 2)

    def test_lizard_partial_analysis_diagnostics_reject_the_result(self):
        def partial(*_args):
            print("PRIVATE SOURCE", file=sys.stderr)
            return Mock(function_list=[])

        with patch(
            "extract_repo_skills.static_metrics.lizard.FileAnalyzer"
        ) as analyzer:
            analyzer.return_value.analyze_source_code.side_effect = partial
            with self.assertRaises(AnalysisError) as caught:
                _functions("a.py", "def f(): pass\n")
        self.assertEqual(caught.exception.status, 502)
        self.assertNotIn("PRIVATE", str(caught.exception))
