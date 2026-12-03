"""Static changed-function metrics (Lizard); context only, never skill evidence."""

import io
from contextlib import redirect_stderr

import lizard

from .repository import AnalysisError

LIZARD_POLICY = "lizard-changed-functions-v1"
FUNCTION_FIELDS = (
    "nloc",
    "cyclomatic_complexity",
    "token_count",
    "parameter_count",
    "length",
)


def _comment_lines(tokens, reader):
    """Discard comments while keeping LF positions, ignoring suppression directives."""
    for token in tokens:
        if reader.get_comment_from_token(token) is None:
            yield token
        else:
            for _ in range(token.count("\n")):
                yield "\n"


def _functions(path: str, text: str) -> list[dict]:
    analyzer = lizard.FileAnalyzer(
        [
            lizard.preprocessing,
            _comment_lines,
            lizard.line_counter,
            lizard.token_counter,
            lizard.condition_counter,
        ]
    )
    diagnostics = io.StringIO()
    try:
        with redirect_stderr(diagnostics):
            result = analyzer.analyze_source_code(path, text)
    except (ValueError, IndexError, RecursionError) as exc:
        raise AnalysisError(
            "lizard_failed", "Lizard could not analyze the complete file", 502
        ) from exc
    if diagnostics.getvalue():
        raise AnalysisError(
            "lizard_failed", "Lizard did not complete file analysis", 502
        )
    return [
        {
            "name": item.name,
            "signature": item.long_name,
            "start_line": item.start_line,
            "end_line": item.end_line,
            **{field: getattr(item, field) for field in FUNCTION_FIELDS},
        }
        for item in result.function_list
    ]


def _intersections(function: dict, ranges: list[list[int]]) -> list[list[int]]:
    return [
        [max(start, function["start_line"]), min(end, function["end_line"])]
        for start, end in ranges
        if start <= function["end_line"] and end >= function["start_line"]
    ]


def lizard_change(
    path: str, before: dict | None, after: dict | None, changed_lines: dict
) -> dict:
    """Retain changed functions and baseline counterparts; pair conservatively."""
    supported = lizard.get_reader_for(path) is not None
    parsed, sides = {}, {}
    affected = set()
    for side, source in (("before", before), ("after", after)):
        functions = _functions(path, source["text"]) if source and supported else []
        for function in functions:
            function["changed_lines"] = _intersections(function, changed_lines[side])
            if function["changed_lines"]:
                affected.add(function["name"])
        parsed[side] = functions
        sides[side] = {
            "snapshot": source["snapshot"] if source else None,
            "blob": source["blob"] if source else None,
            "status": "file_absent"
            if not source
            else "not_applicable"
            if not supported
            else "ok"
            if functions
            else "no_functions_detected",
        }
    comparisons = []
    for name in sorted(affected):
        left = [item for item in parsed["before"] if item["name"] == name]
        right = [item for item in parsed["after"] if item["name"] == name]
        paired = len(left) == len(right) == 1
        comparisons.append(
            {
                "name": name,
                "status": "paired_by_unique_name"
                if paired
                else "ambiguous"
                if max(len(left), len(right)) > 1
                else "unmatched_after"
                if right
                else "unmatched_before",
                "delta": {
                    field: right[0][field] - left[0][field] for field in FUNCTION_FIELDS
                }
                if paired
                else None,
            }
        )
    for side, result in sides.items():
        result["functions"] = [
            item for item in parsed[side] if item["name"] in affected
        ]
    return {
        "path": path,
        "role": "context_only",
        "status": "not_applicable"
        if not supported
        else "ok"
        if affected
        else "no_changed_functions_detected",
        "before": sides["before"],
        "after": sides["after"],
        "comparisons": comparisons,
    }
