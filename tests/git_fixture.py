import os
import subprocess
import tempfile
from pathlib import Path

from test_contracts import CATALOG_PATH, make_report

from extract_repo_skills.contracts import read_json
from extract_repo_skills.repository import Pygit2Reader
from extract_repo_skills.repository_analysis import verify_repository_evidence


def verify_repo_report(report: dict, catalog: dict, repo: str | Path) -> int:
    reader = Pygit2Reader(Path(repo))
    try:
        return verify_repository_evidence(report, catalog, reader)
    finally:
        reader.close()


class GitRepositoryFixture:
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name) / "repo"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test Contributor")
        self.git("config", "user.email", "contributor@example.invalid")
        self.write("style.css", ".card {\n  display: block;\n  color: red;\n}\n")
        self.write("README.md", "Unchanged documentation\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Baseline")
        self.root_commit = self.git("rev-parse", "HEAD")
        self.write(
            "style.css",
            ".card {\n  display: block;\n  color: blue;\n}\n@media (max-width: 40rem) {\n  .card { width: 100%; }\n}\n",
        )
        self.git("add", ".")
        self.git("commit", "-q", "-m", "Adapt card layout")
        self.commit = self.git("rev-parse", "HEAD")
        self.catalog = read_json(CATALOG_PATH)
        self.report = make_report(self.catalog, self.commit)
        self.evidence = self.report["assessments"][0]["evidence"][0]

    def git(self, *args):
        return subprocess.check_output(
            [
                "git",
                "-C",
                str(self.repo),
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "commit.gpgsign=false",
                *args,
            ],
            text=True,
            stderr=subprocess.PIPE,
            env={
                **os.environ,
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_CONFIG_GLOBAL": os.devnull,
            },
        ).strip()

    def write(self, path, content):
        (self.repo / path).write_text(content, encoding="utf-8")
