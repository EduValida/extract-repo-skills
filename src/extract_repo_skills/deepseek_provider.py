"""DeepSeek Chat Completions adapter using the compatible OpenAI Python client."""

import os

from .contracts import ValidationError, parse_json


BASE_URL = "https://api.deepseek.com"
DEFAULT_MODEL = "deepseek-flash"


def assess(prepared: dict, model: str, *, max_output_tokens: int = 8_000) -> tuple[dict, dict]:
    if not model or not model.strip():
        raise ValidationError("Choose a model with --model or DEEPSEEK_MODEL")
    if max_output_tokens < 1:
        raise ValidationError("max_output_tokens must be positive")
    api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if not api_key:
        raise ValidationError("Set DEEPSEEK_API_KEY in your environment before analyzing")
    try:
        from openai import APIError, OpenAI
    except ImportError as exc:
        raise ValidationError("Install the LLM extra: uv sync --extra llm") from exc

    request = prepared["request"]
    try:
        with OpenAI(api_key=api_key, base_url=BASE_URL, timeout=60.0, max_retries=0) as client:
            response = client.chat.completions.create(
                model=model,
                messages=request["messages"],
                response_format=request["response_format"],
                max_tokens=max_output_tokens,
                stream=False,
                extra_body={"thinking": {"type": "disabled"}},
            )
    except APIError as exc:
        # Provider errors can contain submitted content; do not echo their bodies.
        status = getattr(exc, "status_code", None)
        detail = f" (HTTP {status})" if status else ""
        raise ValidationError(f"DeepSeek request failed{detail}: {type(exc).__name__}") from exc
    if len(response.choices) != 1 or response.choices[0].finish_reason != "stop":
        raise ValidationError("DeepSeek response did not complete normally; no report was accepted")
    message = response.choices[0].message
    if getattr(message, "refusal", None) or message.tool_calls:
        raise ValidationError("DeepSeek did not return an assessment; no report was accepted")
    if not message.content or not message.content.strip():
        raise ValidationError("DeepSeek returned no assessment text")
    result = parse_json(message.content)
    run = {
        "provider": "deepseek", "base_url": BASE_URL,
        "requested_model": model, "returned_model": response.model,
        "thinking": "disabled", "max_output_tokens": max_output_tokens,
        "response_id": response.id,
        "usage": response.usage.model_dump() if response.usage else None,
        "prompt_version": prepared["prompt_version"], "input_sha256": prepared["input_sha256"],
        "catalog": prepared["report_context"]["catalog"],
        "human_review_required": True,
    }
    if "commits" in prepared:
        run["commits"] = prepared["commits"]
    else:
        run["commit"] = prepared["commit"]
    return result, run


def chat_with_tools(
    messages: list[dict],
    tools: list[dict],
    model: str,
    *,
    max_output_tokens: int = 8_000,
    tool_choice: str | dict = "auto",
) -> tuple[dict, dict]:
    """Run one tool-calling chat completion turn via the OpenAI-compatible DeepSeek API."""
    if not model or not model.strip():
        raise ValidationError("Choose a model with --model or DEEPSEEK_MODEL")
    if max_output_tokens < 1:
        raise ValidationError("max_output_tokens must be positive")
    api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if not api_key:
        raise ValidationError("Set DEEPSEEK_API_KEY in your environment before analyzing")
    try:
        from openai import APIError, OpenAI
    except ImportError as exc:
        raise ValidationError("Install the LLM extra: uv sync --extra llm") from exc

    try:
        with OpenAI(api_key=api_key, base_url=BASE_URL, timeout=60.0, max_retries=0) as client:
            response = client.chat.completions.create(
                model=model,
                messages=messages,
                tools=tools,
                tool_choice=tool_choice,
                max_tokens=max_output_tokens,
                stream=False,
                extra_body={"thinking": {"type": "disabled"}},
            )
    except APIError as exc:
        # Provider errors can contain submitted content; do not echo their bodies.
        status = getattr(exc, "status_code", None)
        detail = f" (HTTP {status})" if status else ""
        raise ValidationError(f"DeepSeek request failed{detail}: {type(exc).__name__}") from exc

    if len(response.choices) != 1:
        raise ValidationError("DeepSeek response did not contain a single choice")
    choice = response.choices[0]
    if choice.finish_reason not in ("stop", "tool_calls"):
        raise ValidationError("DeepSeek response did not complete normally; no report was accepted")
    message = choice.message
    if getattr(message, "refusal", None):
        raise ValidationError("DeepSeek refused the assessment request")

    tool_calls = [
        {
            "id": tc.id,
            "type": "function",
            "function": {
                "name": tc.function.name,
                "arguments": tc.function.arguments or "{}",
            },
        }
        for tc in (message.tool_calls or [])
    ]
    assistant_msg: dict = {
        "role": "assistant",
        "content": message.content or "",
    }
    if tool_calls:
        assistant_msg["tool_calls"] = tool_calls

    turn_run = {
        "provider": "deepseek",
        "base_url": BASE_URL,
        "requested_model": model,
        "returned_model": response.model,
        "thinking": "disabled",
        "finish_reason": choice.finish_reason,
        "response_id": response.id,
        "usage": response.usage.model_dump() if response.usage else None,
    }
    return assistant_msg, turn_run
