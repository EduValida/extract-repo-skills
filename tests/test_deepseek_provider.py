import importlib.util
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from extract_repo_skills.contracts import ValidationError
from extract_repo_skills.deepseek_provider import BASE_URL, chat_with_tools


@unittest.skipUnless(
    importlib.util.find_spec("openai"),
    "Install the optional llm extra to test the SDK adapter",
)
class DeepSeekProviderTests(unittest.TestCase):
    def setUp(self):
        from openai import OpenAI

        self.real_client_class = OpenAI
        self.messages = [
            {"role": "system", "content": "Inspect diffs using tools."},
            {"role": "user", "content": "{}"},
        ]
        self.tools = [
            {
                "type": "function",
                "function": {
                    "name": "list_commits",
                    "description": "List commits",
                    "parameters": {"type": "object", "properties": {}},
                },
            }
        ]
        self.tool_call = SimpleNamespace(
            id="call-1",
            function=SimpleNamespace(name="list_commits", arguments="{}"),
        )
        self.message = SimpleNamespace(
            content="", tool_calls=[self.tool_call], refusal=None
        )
        self.choice = SimpleNamespace(finish_reason="tool_calls", message=self.message)
        self.response = SimpleNamespace(
            choices=[self.choice],
            model="resolved-test-model",
            id="test-response",
            usage=None,
        )
        env = patch.dict(os.environ, {"DEEPSEEK_API_KEY": "test-key"})
        env.start()
        self.addCleanup(env.stop)
        sdk = patch("openai.OpenAI")
        self.client_class = sdk.start()
        self.addCleanup(sdk.stop)
        self.create = self.client_class.return_value.__enter__.return_value.chat.completions.create
        self.create.return_value = self.response

    def test_requests_tool_calls_from_deepseek_without_retries(self):
        assistant_msg, run = chat_with_tools(
            self.messages, self.tools, "chosen-model"
        )
        self.assertEqual(assistant_msg["role"], "assistant")
        self.assertEqual(len(assistant_msg["tool_calls"]), 1)
        self.assertEqual(
            assistant_msg["tool_calls"][0]["function"]["name"], "list_commits"
        )
        request = self.create.call_args.kwargs
        self.assertEqual(request["tools"], self.tools)
        self.assertEqual(request["tool_choice"], "auto")
        self.assertEqual(request["extra_body"], {"thinking": {"type": "disabled"}})
        self.assertEqual(request["max_tokens"], 8000)
        self.assertEqual(request["model"], "chosen-model")
        self.assertEqual(self.client_class.call_args.kwargs["max_retries"], 0)
        self.assertEqual(self.client_class.call_args.kwargs["base_url"], BASE_URL)
        self.assertEqual(self.client_class.call_args.kwargs["api_key"], "test-key")
        self.assertEqual(run["provider"], "deepseek")
        self.assertEqual(run["returned_model"], "resolved-test-model")
        self.assertEqual(run["finish_reason"], "tool_calls")

    def test_incomplete_and_refused_outputs_are_rejected(self):
        for reason, refusal in (
            ("length", None),
            ("content_filter", None),
            ("stop", "Declined"),
        ):
            with self.subTest(reason=reason, refusal=refusal):
                self.choice.finish_reason = reason
                self.message.refusal = refusal
                with self.assertRaises(ValidationError):
                    chat_with_tools(self.messages, self.tools, "chosen-model")

    def test_missing_credentials_and_invalid_settings_fail_before_request(self):
        with (
            patch.dict(os.environ, {"DEEPSEEK_API_KEY": ""}),
            self.assertRaisesRegex(ValidationError, "DEEPSEEK_API_KEY"),
        ):
            chat_with_tools(self.messages, self.tools, "chosen-model")
        with self.assertRaisesRegex(ValidationError, "Choose a model"):
            chat_with_tools(self.messages, self.tools, "")
        with self.assertRaisesRegex(ValidationError, "positive"):
            chat_with_tools(
                self.messages, self.tools, "chosen-model", max_output_tokens=0
            )
        self.create.assert_not_called()

    def test_api_failure_does_not_echo_private_request_data(self):
        from openai import APIConnectionError

        self.create.side_effect = APIConnectionError(
            message="private source text", request=SimpleNamespace()
        )
        with self.assertRaisesRegex(ValidationError, "DeepSeek request failed") as caught:
            chat_with_tools(self.messages, self.tools, "chosen-model")
        self.assertNotIn("private source text", str(caught.exception))

    def test_real_sdk_serialization_and_response_parsing_with_mock_transport(self):
        import httpx

        requests = []

        def handle(request):
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "id": "mock-completion",
                    "object": "chat.completion",
                    "created": 0,
                    "model": "test-model",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "tool_calls",
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "tc-1",
                                        "type": "function",
                                        "function": {
                                            "name": "list_commits",
                                            "arguments": "{}",
                                        },
                                    }
                                ],
                            },
                        }
                    ],
                    "usage": {
                        "prompt_tokens": 10,
                        "completion_tokens": 5,
                        "total_tokens": 15,
                    },
                },
            )

        client = self.real_client_class(
            api_key="test-key",
            base_url=BASE_URL,
            max_retries=0,
            http_client=httpx.Client(transport=httpx.MockTransport(handle)),
        )
        self.client_class.return_value = client
        assistant_msg, run = chat_with_tools(self.messages, self.tools, "chosen-model")
        self.assertEqual(len(assistant_msg["tool_calls"]), 1)
        self.assertEqual(len(requests), 1)
        self.assertEqual(str(requests[0].url), BASE_URL + "/chat/completions")
        body = json.loads(requests[0].content)
        self.assertEqual(body["thinking"], {"type": "disabled"})
        self.assertEqual(body["tool_choice"], "auto")
        self.assertEqual(len(body["tools"]), 1)
        self.assertEqual(run["usage"]["total_tokens"], 15)
