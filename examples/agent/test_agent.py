"""Unit and loopback tests for `examples/agent/agent.py`.

Stdlib only, so these run on any Python 3 interpreter:

    python3 -m unittest examples/agent/test_agent.py
"""

from __future__ import annotations

import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

AGENT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(AGENT_DIR))

import agent

TOKEN = "test-bearer-token-0123456789abcdef0123456789abcdef"
SUPPORTED_VERSIONS = {"2025-03-26", "2025-06-18", "2025-11-25"}


def _default_tools() -> list[dict[str, str]]:
    return [
        {"name": "louvain_search_sources", "title": "Search the loaded documents"},
        {"name": "louvain_lookup_source", "title": "Open a document by its identifier"},
        {"name": "louvain_read_source", "title": "Read one document in full"},
    ]


def _default_search_result() -> dict[str, Any]:
    return {
        "sources": [
            {
                "id": "9a1ac4976ad1",
                "title": "lease-renewal",
                "excerpt": "The Harbour Street lease\n  renews on   1 October 2027.",
                "modifiedAt": "2026-11-15T10:20:30Z",
            }
        ],
        "matched": True,
    }


def _default_document_result() -> dict[str, Any]:
    return {
        "title": "lease-renewal",
        "text": (
            "The Harbour Street lease renews on 1 October 2027 "
            "with a 90-day notice window."
        ),
        "textLength": 78,
    }


class MockMcpServer:
    """In-process loopback MCP server matching `packages/engine/src/server`."""

    def __init__(self, *, token: str = TOKEN) -> None:
        self.token = token
        self.requests: list[dict[str, Any]] = []
        self.tools: list[dict[str, Any]] = _default_tools()
        self.search_result: dict[str, Any] = _default_search_result()
        self.read_result: dict[str, Any] = _default_document_result()
        self.use_sse = False
        self.raw_override: tuple[int, str, bytes] | None = None
        self.omit_structured_content = False
        self.override_status: int | None = None
        self.notify_status = 202
        self.redirect_to: str | None = None
        self.rpc_error: dict[str, Any] | None = None
        self.tool_error_content: list[dict[str, str]] | None = None
        self.hold_event: threading.Event | None = None
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        self.port = int(self._server.server_address[1])
        self.url = f"http://127.0.0.1:{self.port}/mcp"
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            kwargs={"poll_interval": 0.02},
            daemon=True,
        )
        self._thread.start()

    def close(self) -> None:
        if self.hold_event is not None:
            self.hold_event.set()
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=2)

    def _make_handler(self) -> type[BaseHTTPRequestHandler]:
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def _send(
                self,
                status: int,
                body: bytes = b"",
                *,
                content_type: str = "application/json",
                extra_headers: dict[str, str] | None = None,
            ) -> None:
                self.send_response(status)
                if body:
                    self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                for key, value in (extra_headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                if body:
                    self.wfile.write(body)

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                if outer.hold_event is not None:
                    outer.hold_event.wait(timeout=5)
                    return

                if self.path != "/mcp":
                    self._send(404, b'{"error":"not_found"}')
                    return

                if self.headers.get("Authorization") != f"Bearer {outer.token}":
                    self._send(
                        401,
                        b'{"error":"unauthorized"}',
                        extra_headers={"WWW-Authenticate": "Bearer"},
                    )
                    return

                accept = self.headers.get("Accept", "")
                if (
                    "application/json" not in accept
                    or "text/event-stream" not in accept
                ):
                    self._send(406, b'{"error":"not_acceptable"}')
                    return

                proto_header = self.headers.get("MCP-Protocol-Version")
                if proto_header and proto_header not in SUPPORTED_VERSIONS:
                    self._send(400, b'{"error":"unsupported_protocol"}')
                    return

                if outer.redirect_to is not None:
                    self._send(302, b"", extra_headers={"Location": outer.redirect_to})
                    return

                if outer.override_status is not None:
                    self._send(outer.override_status, b'{"error":"injected"}')
                    return

                if outer.raw_override is not None:
                    status, ctype, raw_body = outer.raw_override
                    self._send(status, raw_body, content_type=ctype)
                    return

                payload = json.loads(raw.decode())
                outer.requests.append(
                    {
                        "headers": dict(self.headers.items()),
                        "body": payload,
                    }
                )

                method = payload.get("method")
                request_id = payload.get("id")

                if method == "notifications/initialized":
                    self._send(outer.notify_status)
                    return

                if outer.rpc_error is not None:
                    self._send_reply(
                        {
                            "jsonrpc": "2.0",
                            "id": request_id,
                            "error": outer.rpc_error,
                        }
                    )
                    return

                if method == "initialize":
                    result: dict[str, Any] = {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {"tools": {"listChanged": False}},
                        "serverInfo": {"name": "louvain-engine", "version": "0.1.0"},
                    }
                elif method == "tools/list":
                    result = {"tools": outer.tools}
                elif method == "tools/call":
                    params = payload.get("params") or {}
                    tool_name = params.get("name")
                    if outer.tool_error_content is not None:
                        result = {"content": outer.tool_error_content, "isError": True}
                    elif tool_name == "louvain_search_sources":
                        result = self._wrap_tool(outer.search_result)
                    elif tool_name == "louvain_read_source":
                        result = self._wrap_tool(outer.read_result)
                    else:
                        self._send_reply(
                            {
                                "jsonrpc": "2.0",
                                "id": request_id,
                                "error": {
                                    "code": -32602,
                                    "message": f"Unknown tool: {tool_name}",
                                },
                            }
                        )
                        return
                else:
                    self._send_reply(
                        {
                            "jsonrpc": "2.0",
                            "id": request_id,
                            "error": {
                                "code": -32601,
                                "message": f"Method not found: {method}",
                            },
                        }
                    )
                    return

                self._send_reply({"jsonrpc": "2.0", "id": request_id, "result": result})

            def _wrap_tool(self, data: dict[str, Any]) -> dict[str, Any]:
                wrapped: dict[str, Any] = {
                    "content": [{"type": "text", "text": json.dumps(data)}],
                }
                if not outer.omit_structured_content:
                    wrapped["structuredContent"] = data
                return wrapped

            def _send_reply(self, reply: dict[str, Any]) -> None:
                encoded = json.dumps(reply)
                if outer.use_sse:
                    sse_body = f"event: message\ndata: {encoded}\n\n".encode()
                    self._send(200, sse_body, content_type="text/event-stream")
                else:
                    self._send(200, encoded.encode(), content_type="application/json")

        return Handler


class SettingAndConfigTests(unittest.TestCase):
    def test_setting_prefers_environ_over_dotenv(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".env").write_text("LOUVAIN_ENGINE_PORT=9090\n", encoding="utf-8")
            value = agent.setting(
                "LOUVAIN_ENGINE_PORT",
                root=root,
                environ={"LOUVAIN_ENGINE_PORT": "8123"},
            )
            self.assertEqual(value, "8123")

    def test_setting_reads_dotenv_plain_quoted_and_export_lines(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".env").write_text(
                "# comment\r\n"
                "  LOUVAIN_ENGINE_PORT='9091'\r\n"
                'export LOUVAIN_ENGINE_TOKEN="tok$literal"\r\n',
                encoding="utf-8",
            )
            port = agent.setting("LOUVAIN_ENGINE_PORT", root=root, environ={})
            tok = agent.setting("LOUVAIN_ENGINE_TOKEN", root=root, environ={})
            self.assertEqual(port, "9091")
            self.assertEqual(tok, "tok$literal")

    def test_setting_returns_none_for_missing_or_empty_value(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertIsNone(
                agent.setting("LOUVAIN_ENGINE_PORT", root=root, environ={})
            )
            (root / ".env").write_text("LOUVAIN_ENGINE_PORT=\n", encoding="utf-8")
            self.assertIsNone(
                agent.setting("LOUVAIN_ENGINE_PORT", root=root, environ={})
            )

    def test_unquote_env_value_removes_only_matching_outer_quotes(self) -> None:
        self.assertEqual(agent.unquote_env_value(' "hello" '), "hello")
        self.assertEqual(agent.unquote_env_value("'hello'"), "hello")
        self.assertEqual(agent.unquote_env_value("\"mismatched'"), "\"mismatched'")
        self.assertEqual(agent.unquote_env_value('""'), "")

    def test_read_port_defaults_to_8080(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(agent.read_port(root=Path(tmp), environ={}), 8080)

    def test_read_port_accepts_valid_boundaries(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(
                agent.read_port(root=root, environ={"LOUVAIN_ENGINE_PORT": "1"}),
                1,
            )
            self.assertEqual(
                agent.read_port(root=root, environ={"LOUVAIN_ENGINE_PORT": "65535"}),
                65535,
            )

    def test_read_port_rejects_invalid_values(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for bad in ("0", "65536", "70000", "abc", "-1"):
                with self.subTest(bad=bad), self.assertRaises(agent.AgentError):
                    agent.read_port(root=root, environ={"LOUVAIN_ENGINE_PORT": bad})

    def test_read_token_falls_back_from_env_to_dotenv_to_token_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".engine").mkdir()
            (root / ".engine" / "token").write_text("file-token\n", encoding="utf-8")
            self.assertEqual(agent.read_token(root=root, environ={}), "file-token")

            (root / ".env").write_text(
                "LOUVAIN_ENGINE_TOKEN=dotenv-token\n", encoding="utf-8"
            )
            self.assertEqual(agent.read_token(root=root, environ={}), "dotenv-token")

            from_env = agent.read_token(
                root=root, environ={"LOUVAIN_ENGINE_TOKEN": "env-token"}
            )
            self.assertEqual(from_env, "env-token")

    def test_read_token_fails_when_missing_or_blank(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaisesRegex(agent.AgentError, "run ./engine up first"):
                agent.read_token(root=root, environ={})

            (root / ".engine").mkdir()
            (root / ".engine" / "token").write_text("   \n", encoding="utf-8")
            with self.assertRaisesRegex(agent.AgentError, "run ./engine up first"):
                agent.read_token(root=root, environ={})

    def test_client_rejects_unsupported_url_schemes(self) -> None:
        bad_urls = (
            "file:///etc/passwd",
            "ftp://127.0.0.1/mcp",
            "http:///mcp",
            "not-a-url",
        )
        for bad_url in bad_urls:
            with self.subTest(bad_url=bad_url), self.assertRaises(agent.AgentError):
                agent.McpClient(bad_url, TOKEN)


class CliArgParsingTests(unittest.TestCase):
    def test_defaults_when_no_args(self) -> None:
        question, expected, show_help = agent.parse_args([])
        self.assertEqual(question, agent.DEFAULT_QUESTION)
        self.assertIsNone(expected)
        self.assertFalse(show_help)

    def test_expect_before_or_after_question_and_equals_form(self) -> None:
        q1, exp1, _ = agent.parse_args(["--expect", "lease-renewal"])
        self.assertEqual(q1, agent.DEFAULT_QUESTION)
        self.assertEqual(exp1, "lease-renewal")

        q2, exp2, _ = agent.parse_args(["Harbour", "Street", "--expect", "lease"])
        self.assertEqual(q2, "Harbour Street")
        self.assertEqual(exp2, "lease")

        q3, exp3, _ = agent.parse_args(["--expect=hiring-plan", "headcount", "2027"])
        self.assertEqual(q3, "headcount 2027")
        self.assertEqual(exp3, "hiring-plan")

    def test_help_flags(self) -> None:
        for flag in ("-h", "--help"):
            with self.subTest(flag=flag):
                _, _, show_help = agent.parse_args([flag])
                self.assertTrue(show_help)

    def test_double_dash_allows_flag_like_question(self) -> None:
        question, expected, show_help = agent.parse_args(
            ["--expect", "lease", "--", "--raw-query"]
        )
        self.assertEqual(question, "--raw-query")
        self.assertEqual(expected, "lease")
        self.assertFalse(show_help)

    def test_expect_missing_or_blank_value_fails(self) -> None:
        bad_argvs = (["--expect"], ["--expect", ""], ["--expect="], ["--expect", "   "])
        for argv in bad_argvs:
            with (
                self.subTest(argv=argv),
                self.assertRaisesRegex(agent.AgentError, "--expect"),
            ):
                agent.parse_args(argv)

    def test_unknown_option_fails(self) -> None:
        with self.assertRaisesRegex(agent.AgentError, "unknown option: --bogus"):
            agent.parse_args(["--bogus"])

    def test_main_help_exits_zero_without_token(self) -> None:
        stdout, stderr = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as tmp:
            code = agent.main(
                ["--help"],
                root=Path(tmp),
                environ={},
                stdout=stdout,
                stderr=stderr,
            )
        self.assertEqual(code, 0)
        self.assertIn("usage: python3 examples/agent/agent.py", stdout.getvalue())
        self.assertEqual(stderr.getvalue(), "")


class SecretRedactionTests(unittest.TestCase):
    def test_redacts_active_bearer_token(self) -> None:
        leaked = f"server echoed token {TOKEN} in failure"
        self.assertEqual(
            agent.redact_secrets(leaked, (TOKEN,)),
            "server echoed token [REDACTED] in failure",
        )

    def test_redacts_bearer_header_and_key_value_patterns(self) -> None:
        sample = "Authorization: Bearer abc123xyz api_key=secret_val token:tok999"
        redacted = agent.redact_secrets(sample)
        self.assertNotIn("abc123xyz", redacted)
        self.assertNotIn("secret_val", redacted)
        self.assertNotIn("tok999", redacted)
        self.assertEqual(redacted.count("[REDACTED]"), 3)

    def test_redacts_known_api_key_prefixes(self) -> None:
        fake_keys = [
            "sk-" + "a" * 24,
            "ghp_" + "b" * 24,
            "gho_" + "c" * 24,
            "github_pat_" + "d" * 24,
            "xoxb-1234567890-abcdef",
        ]
        for key in fake_keys:
            with self.subTest(prefix=key[:5]):
                redacted = agent.redact_secrets(f"err={key}")
                self.assertNotIn(key, redacted)
                self.assertIn("[REDACTED]", redacted)

    def test_preserves_document_ids_and_normal_text(self) -> None:
        text = "Source: lease-renewal · 2026-11-15 · 9a1ac4976ad1"
        self.assertEqual(agent.redact_secrets(text, (TOKEN,)), text)


class McpLoopbackServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.mock = MockMcpServer()

    def tearDown(self) -> None:
        self.mock.close()

    def test_happy_path_end_to_end_and_wire_contract(self) -> None:
        stdout = io.StringIO()
        summary = agent.run_agent(
            url=self.mock.url,
            bearer=TOKEN,
            question=agent.DEFAULT_QUESTION,
            expected="lease-renewal",
            stdout=stdout,
        )

        methods = [req["body"]["method"] for req in self.mock.requests]
        self.assertEqual(
            methods,
            [
                "initialize",
                "notifications/initialized",
                "tools/list",
                "tools/call",
                "tools/call",
            ],
        )

        # Notification carries no id; tools/list omits null params.
        self.assertNotIn("id", self.mock.requests[1]["body"])
        self.assertNotIn("params", self.mock.requests[2]["body"])

        # Negotiated protocol version header is carried after initialize.
        self.assertEqual(
            self.mock.requests[2]["headers"].get("Mcp-Protocol-Version"),
            "2025-06-18",
        )

        # Tool call arguments match examples/agent/agent.ts exactly.
        search_call = self.mock.requests[3]["body"]["params"]
        self.assertEqual(
            search_call,
            {
                "name": "louvain_search_sources",
                "arguments": {"query": agent.DEFAULT_QUESTION, "limit": 3},
            },
        )
        read_call = self.mock.requests[4]["body"]["params"]
        self.assertEqual(
            read_call,
            {
                "name": "louvain_read_source",
                "arguments": {"sourceId": "9a1ac4976ad1"},
            },
        )

        output = stdout.getvalue()
        self.assertIn(f"Connected to louvain-engine 0.1.0 at {self.mock.url}", output)
        self.assertIn(
            "Tools: louvain_search_sources, louvain_lookup_source, louvain_read_source",
            output,
        )
        self.assertIn(f"Searching: {agent.DEFAULT_QUESTION}", output)
        self.assertIn("Top result: lease-renewal (78 characters read)", output)
        self.assertIn("  The Harbour Street lease renews on 1 October 2027.", output)
        self.assertIn("Source: lease-renewal · 2026-11-15 · 9a1ac4976ad1", output)
        self.assertNotIn(TOKEN, output)
        self.assertEqual(summary["top"]["id"], "9a1ac4976ad1")

    def test_expect_is_case_insensitive_and_fails_on_mismatch(self) -> None:
        stdout = io.StringIO()
        agent.run_agent(
            url=self.mock.url,
            bearer=TOKEN,
            question="lease",
            expected="LEASE-RENEWAL",
            stdout=stdout,
        )
        with self.assertRaisesRegex(
            agent.AgentError,
            'expected the top result to be "hiring-plan", got "lease-renewal"',
        ):
            agent.run_agent(
                url=self.mock.url,
                bearer=TOKEN,
                question="lease",
                expected="hiring-plan",
                stdout=io.StringIO(),
            )

    def test_excerpt_date_and_text_length_fallbacks(self) -> None:
        self.mock.search_result = {"sources": [{"id": "doc-42"}]}
        self.mock.read_result = {
            "text": "First\t\nline   second line.",
            "textLength": True,
        }
        stdout = io.StringIO()
        agent.run_agent(
            url=self.mock.url, bearer=TOKEN, question="fallback", stdout=stdout
        )
        output = stdout.getvalue()
        self.assertIn("Top result: (untitled) (26 characters read)", output)
        self.assertIn("  First line second line.", output)
        self.assertIn("Source: (untitled) · undated · doc-42", output)

    def test_sse_event_stream_responses_are_parsed(self) -> None:
        self.mock.use_sse = True
        stdout = io.StringIO()
        agent.run_agent(
            url=self.mock.url,
            bearer=TOKEN,
            question="sse test",
            expected="lease-renewal",
            stdout=stdout,
        )
        self.assertIn("Top result: lease-renewal", stdout.getvalue())

    def test_falls_back_to_content_text_json_when_structured_omitted(self) -> None:
        self.mock.omit_structured_content = True
        stdout = io.StringIO()
        agent.run_agent(
            url=self.mock.url,
            bearer=TOKEN,
            question="text fallback",
            expected="lease-renewal",
            stdout=stdout,
        )
        self.assertIn("Top result: lease-renewal", stdout.getvalue())

    def test_invalid_json_and_empty_sse_replies_fail_cleanly(self) -> None:
        self.mock.raw_override = (200, "application/json", b"{broken json")
        with self.assertRaisesRegex(agent.AgentError, "initialize: invalid JSON reply"):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

        self.mock.raw_override = (200, "text/event-stream", b": keepalive\n\n")
        with self.assertRaisesRegex(
            agent.AgentError, "no JSON-RPC payload in event stream"
        ):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

    def test_refused_token_401_fails_without_leaking_token(self) -> None:
        stdout, stderr = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as tmp:
            code = agent.main(
                [],
                root=Path(tmp),
                environ={
                    "LOUVAIN_ENGINE_PORT": str(self.mock.port),
                    "LOUVAIN_ENGINE_TOKEN": "wrong-secret-token-value",
                },
                stdout=stdout,
                stderr=stderr,
            )
        self.assertEqual(code, 1)
        self.assertIn("refused the token", stderr.getvalue())
        self.assertNotIn("wrong-secret-token-value", stderr.getvalue())

    def test_http_500_and_redirect_are_refused(self) -> None:
        self.mock.override_status = 500
        with self.assertRaisesRegex(
            agent.AgentError, "initialize: the server answered 500"
        ):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

        self.mock.override_status = None
        self.mock.redirect_to = "http://127.0.0.1:9/steal"
        with self.assertRaisesRegex(agent.AgentError, "redirect 302"):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

    def test_non_2xx_notification_fails(self) -> None:
        self.mock.notify_status = 503
        with self.assertRaisesRegex(
            agent.AgentError, "notifications/initialized: the server answered 503"
        ):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

    def test_jsonrpc_error_redacts_echoed_token(self) -> None:
        self.mock.rpc_error = {"code": -32000, "message": f"bad auth Bearer {TOKEN}"}
        with self.assertRaises(agent.AgentError) as ctx:
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )
        self.assertNotIn(TOKEN, str(ctx.exception))
        self.assertIn("[REDACTED]", str(ctx.exception))

    def test_tool_is_error_fails_with_redacted_message(self) -> None:
        self.mock.tool_error_content = [{"type": "text", "text": f"denied for {TOKEN}"}]
        with self.assertRaises(agent.AgentError) as ctx:
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )
        self.assertIn("louvain_search_sources:", str(ctx.exception))
        self.assertNotIn(TOKEN, str(ctx.exception))
        self.assertIn("[REDACTED]", str(ctx.exception))

    def test_missing_required_tool_fails(self) -> None:
        self.mock.tools = [{"name": "louvain_search_sources"}]
        with self.assertRaisesRegex(
            agent.AgentError, "the server offers no louvain_read_source"
        ):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

    def test_empty_search_results_and_missing_id_fail(self) -> None:
        self.mock.search_result = {"sources": [], "matched": False}
        with self.assertRaisesRegex(agent.AgentError, "examples/sample-corpus"):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

        self.mock.search_result = {"sources": [{"title": "lease-renewal"}]}
        with self.assertRaisesRegex(agent.AgentError, "carried no id"):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

    def test_empty_document_text_fails(self) -> None:
        self.mock.read_result = {"title": "lease-renewal", "text": ""}
        with self.assertRaisesRegex(agent.AgentError, "came back with no text"):
            agent.run_agent(
                url=self.mock.url, bearer=TOKEN, question="q", stdout=io.StringIO()
            )

    def test_unreachable_server_reports_nothing_answering(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("127.0.0.1", 0))
            closed_port = sock.getsockname()[1]

        with self.assertRaisesRegex(agent.AgentError, "nothing is answering"):
            agent.run_agent(
                url=f"http://127.0.0.1:{closed_port}/mcp",
                bearer=TOKEN,
                question="q",
                stdout=io.StringIO(),
                timeout=5.0,
            )

    def test_slow_server_reports_timeout(self) -> None:
        self.mock.hold_event = threading.Event()
        with self.assertRaisesRegex(agent.AgentError, "timed out"):
            agent.run_agent(
                url=self.mock.url,
                bearer=TOKEN,
                question="q",
                stdout=io.StringIO(),
                timeout=0.05,
            )

    def test_main_reads_dotenv_and_token_file_and_ignores_http_proxy(self) -> None:
        stdout, stderr = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".env").write_text(
                f"LOUVAIN_ENGINE_PORT={self.mock.port}\n", encoding="utf-8"
            )
            (root / ".engine").mkdir()
            (root / ".engine" / "token").write_text(f"{TOKEN}\n", encoding="utf-8")
            code = agent.main(
                ["--expect", "lease-renewal"],
                root=root,
                environ={
                    "HTTP_PROXY": "http://127.0.0.1:1",
                    "HTTPS_PROXY": "http://127.0.0.1:1",
                },
                stdout=stdout,
                stderr=stderr,
            )
        self.assertEqual(code, 0, stderr.getvalue())
        self.assertIn("Top result: lease-renewal", stdout.getvalue())
        self.assertEqual(stderr.getvalue(), "")

    def test_cli_subprocess_exits_zero_on_match_and_one_on_mismatch(self) -> None:
        env = dict(os.environ)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        env["LOUVAIN_ENGINE_PORT"] = str(self.mock.port)
        env["LOUVAIN_ENGINE_TOKEN"] = TOKEN

        ok = subprocess.run(
            [sys.executable, str(AGENT_DIR / "agent.py"), "--expect", "lease-renewal"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
            timeout=10,
            check=False,
        )
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertIn("Top result: lease-renewal", ok.stdout)

        bad = subprocess.run(
            [sys.executable, str(AGENT_DIR / "agent.py"), "--expect", "nonexistent"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
            timeout=10,
            check=False,
        )
        self.assertEqual(bad.returncode, 1)
        self.assertIn('expected the top result to be "nonexistent"', bad.stderr)
        self.assertNotIn(TOKEN, bad.stderr)


if __name__ == "__main__":
    unittest.main()
