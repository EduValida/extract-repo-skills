import asyncio
import json
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock, patch

import httpx
from fastapi.testclient import TestClient
from git_fixture import GitRepositoryFixture
from test_contracts import CATALOG_PATH

from extract_repo_skills.api import create_app, run_worker
from extract_repo_skills.repository import AnalysisError, CollectionLimits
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
            {"provider": "test", "requested_model": model, "usage": None},
        )

    return fake_chat


class ApiTests(GitRepositoryFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.settings = ServiceSettings(
            local_repositories={"fixture": str(self.repo)},
            catalog_path=str(CATALOG_PATH),
        )
        self.body = {
            "repository": "local:fixture",
            "user": {"emails": [self.report["contributor_email"]]},
            "skill": "css",
        }

    def client(self, agent_chat=None, settings=None):
        async def runner(request, configured):
            return analyze_repository(
                RepositoryAnalysisRequest.from_dict(request),
                configured,
                Path(self.temp.name),
                agent_chat=agent_chat,
            )

        return TestClient(create_app(settings or self.settings, runner=runner))

    def test_real_worker_preview_and_health_without_credentials_or_llm(self):
        with TestClient(create_app(self.settings)) as client:
            health = client.get("/health")
            self.assertEqual(health.json(), {"status": "ok"})
            response = client.post("/analyses", json={**self.body, "dry_run": True})
            self.assertEqual(response.status_code, 200, response.text)
            payload = response.json()
            self.assertEqual(payload["status"], "preview")
            self.assertEqual(payload["prepared"]["mode"], "agent")
            self.assertTrue(payload["prepared"]["tools"])
            self.assertNotIn("bundle", payload)
            self.assertNotIn("report", payload)
            schema = client.get("/openapi.json").json()
            self.assertIn("/analyses", schema["paths"])
            self.assertIn("AnalysisRequest", schema["components"]["schemas"])

    def test_http_assessment_with_fake_llm_validates_and_returns_v2(self):
        chat_fn = Mock(side_effect=_submit_chat(self.report["assessments"]))
        with self.client(chat_fn) as client:
            response = client.post("/analyses", json=self.body)
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["report"]["schema_version"], 2)
        self.assertEqual(result["report"]["assessments"], self.report["assessments"])
        self.assertTrue(result["run"]["human_review_required"])
        self.assertTrue(result["run"]["git_evidence_verified"])
        self.assertTrue(result["run"]["agent"]["used"])
        chat_fn.assert_called_once()

    def test_invalid_assessment_returns_no_report_or_source_text(self):
        chat_fn = Mock(side_effect=AnalysisError("private", "PRIVATE SOURCE TEXT"))
        with self.client(chat_fn) as client:
            response = client.post("/analyses", json=self.body)
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["error"]["code"], "assessment_rejected")
        self.assertNotIn("PRIVATE", response.text)
        self.assertNotIn("report", response.json())

    def test_no_eligible_contribution_is_explicit_and_does_not_call_llm(self):
        chat_fn = Mock()
        with self.client(chat_fn) as client:
            response = client.post(
                "/analyses",
                json={**self.body, "user": {"emails": ["absent@example.invalid"]}},
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "no_eligible_contributions")
        self.assertEqual(response.json()["report"]["assessments"], [])
        chat_fn.assert_not_called()

    def test_unknown_repository_disallowed_host_invalid_ref_and_history_limit(self):
        with self.client() as client:
            for body, status, code in (
                (
                    {**self.body, "repository": "local:missing"},
                    404,
                    "unknown_repository",
                ),
                (
                    {**self.body, "repository": "https://git.example.org/repo.git"},
                    403,
                    "remote_host_not_allowed",
                ),
                ({**self.body, "repository": "/etc"}, 422, "invalid_source"),
                ({**self.body, "ref": "missing"}, 422, "invalid_ref"),
            ):
                with self.subTest(body=body):
                    response = client.post("/analyses", json=body)
                    self.assertEqual(response.status_code, status, response.text)
                    self.assertEqual(response.json()["error"]["code"], code)
        with self.client(
            settings=replace(self.settings, limits=CollectionLimits(max_history=1))
        ) as client:
            response = client.post("/analyses", json={**self.body, "dry_run": True})
        self.assertEqual(response.status_code, 413)
        self.assertNotIn("report", response.json())

    def test_request_rejects_coercion_unknown_fields_and_invalid_identities(self):
        with self.client() as client:
            for body in (
                {},
                {k: v for k, v in self.body.items() if k != "skill"},
                {**self.body, "skill": ""},
                {**self.body, "skill": "invalid skill with spaces"},
                {**self.body, "max_commits": "5"},
                {**self.body, "max_commits": True},
                {**self.body, "dry_run": "yes"},
                {**self.body, "extra": "field"},
                {**self.body, "mode": "artifacts"},
                {**self.body, "user": {"emails": ["Display Name"]}},
                {**self.body, "user": {"emails": ["a@b", "a@b"]}},
                {**self.body, "user": {"emails": [], "login": "user"}},
                {**self.body, "ref": "-argument"},
            ):
                with self.subTest(body=body):
                    response = client.post("/analyses", json=body)
                    self.assertEqual(response.status_code, 422, response.text)
                    self.assertEqual(
                        response.json()["error"]["code"], "invalid_request"
                    )

    def test_unknown_skill_returns_400(self):
        with self.client() as client:
            response = client.post(
                "/analyses", json={**self.body, "skill": "nonexistent-skill"}
            )
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.json()["error"]["code"], "unknown_skill")

    def test_concurrency_limit_rejects_extra_analysis_but_health_stays_available(self):
        async def scenario():
            started, release = asyncio.Event(), asyncio.Event()

            async def runner(_request, _settings):
                started.set()
                await release.wait()
                return {"status": "preview", "prepared": {}}

            app = create_app(replace(self.settings, max_concurrency=1), runner=runner)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            ) as client:
                first = asyncio.create_task(client.post("/analyses", json=self.body))
                await started.wait()
                second = await client.post("/analyses", json=self.body)
                self.assertEqual(second.status_code, 429)
                self.assertEqual((await client.get("/health")).status_code, 200)
                release.set()
                self.assertEqual((await first).status_code, 200)

        asyncio.run(scenario())

    def test_worker_timeout_kills_process_and_cleans_workspace(self):
        async def scenario():
            create_process = asyncio.create_subprocess_exec
            processes, workspaces = [], []

            async def slow_process(*args, **kwargs):
                workspaces.append(Path(args[-1]))
                process = await create_process(
                    sys.executable, "-c", "import time; time.sleep(30)", **kwargs
                )
                processes.append(process)
                return process

            with (
                patch(
                    "extract_repo_skills.api.asyncio.create_subprocess_exec",
                    side_effect=slow_process,
                ),
                self.assertRaises(AnalysisError) as caught,
            ):
                await run_worker(self.body, replace(self.settings, timeout_seconds=1))
            self.assertEqual(caught.exception.code, "analysis_timeout")
            self.assertEqual(caught.exception.status, 504)
            self.assertIsNotNone(processes[0].returncode)
            self.assertFalse(workspaces[0].exists())

        asyncio.run(scenario())

    def test_environment_configuration_does_not_need_forge_settings(self):
        with patch.dict(
            "os.environ",
            {
                "EXTRACT_LOCAL_REPOSITORIES": json.dumps({"fixture": str(self.repo)}),
                "EXTRACT_REMOTE_HOSTS": "git.example.org, gitlab.example.org",
            },
        ):
            settings = ServiceSettings.from_env()
        self.assertEqual(settings.local_repositories, {"fixture": str(self.repo)})
        self.assertEqual(
            settings.allowed_remote_hosts, ("git.example.org", "gitlab.example.org")
        )

    def test_metadata_lists_safe_aliases_and_skills_without_filesystem_paths(self):
        with self.client() as client:
            response = client.get("/metadata")
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertEqual(
            payload["local_repositories"], [{"id": "local:fixture", "name": "fixture"}]
        )
        self.assertNotIn(str(self.repo), response.text)
        self.assertGreater(len(payload["skills"]), 0)
        self.assertIn("defaults", payload)
        self.assertNotIn("mode", payload["defaults"])

    def test_serves_built_web_index_and_assets_when_present(self):
        dist = Path(self.temp.name) / "web-dist"
        (dist / "assets").mkdir(parents=True)
        (dist / "index.html").write_text("<!doctype html><html><body>demo</body></html>")
        (dist / "assets" / "app.js").write_text("console.log('ok');")

        with TestClient(create_app(self.settings, web_dist_dir=dist)) as client:
            root = client.get("/")
            self.assertEqual(root.status_code, 200)
            self.assertIn("demo", root.text)
            asset = client.get("/assets/app.js")
            self.assertEqual(asset.status_code, 200)
            self.assertIn("console.log", asset.text)
            self.assertEqual(client.get("/health").json(), {"status": "ok"})
