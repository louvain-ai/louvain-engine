#!/usr/bin/env python3
"""What an agent does with the engine, without the agent: connect to the tool server
over MCP with its token, list the tools, search, read the top document and print the
passage that matched, with its source. No model, no API key: this is the tools' side of
the conversation, and it exits non-zero when any step fails, so it also checks the
server. The default question asks the sample corpus, whose company, people and places
are invented.

  ./engine up
  ./engine ingest folder --folder examples/sample-corpus
  python3 examples/agent/agent.py ["<question>"] [--expect <title>]

The server's address is http://127.0.0.1:<LOUVAIN_ENGINE_PORT, default 8080>/mcp (the
port from the shell or `.env`, as `./engine` reads it) and its token is
LOUVAIN_ENGINE_TOKEN, else the file `.engine/token`. `--expect <title>` also fails
unless the top document's title contains it.

MCP over HTTP is JSON-RPC in POST bodies; this file speaks it with `urllib.request` so
that it needs only the Python standard library.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any, TextIO

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_QUESTION = "When does the Harbour Street lease renew?"
DEFAULT_PORT = 8080
DEFAULT_TIMEOUT_SECONDS = 30.0
PROTOCOL_VERSION = "2025-06-18"
CLIENT_INFO = {"name": "engine-example-agent", "version": "0.1.0"}
REQUIRED_TOOLS = ("louvain_search_sources", "louvain_read_source")

_USAGE = (
    'usage: python3 examples/agent/agent.py ["<question>"] [--expect <title>]\n'
    "\n"
    "Connect to the running Louvain engine over MCP, list its tools, search,\n"
    "read the top document, and print the matching passage with its source.\n"
    "\n"
    "options:\n"
    "  --expect <title>  fail unless the top result's title contains <title>\n"
    "  -h, --help        show this help message and exit\n"
)

_BEARER_RE = re.compile(r"(?i)(Bearer\s+)([^\s\"',;]+)")
_KV_SECRET_RE = re.compile(
    r"(?i)(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret)"
    r"\s*[=:]\s*)([^\s\"',;&]+)"
)
_KNOWN_KEY_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}"
    r"|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b"
)


class AgentError(Exception):
    """Raised when configuration, transport, protocol, or assertion steps fail."""


def redact_secrets(text: str, secrets: Iterable[str] = ()) -> str:
    """Replace active tokens and common credential patterns with [REDACTED]."""
    redacted = text
    for secret in secrets:
        if secret:
            redacted = redacted.replace(secret, "[REDACTED]")
    redacted = _BEARER_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _KV_SECRET_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _KNOWN_KEY_RE.sub("[REDACTED]", redacted)
    return redacted


def unquote_env_value(raw: str) -> str:
    """Strip surrounding whitespace and at most one matching pair of outer quotes."""
    value = raw.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
        return value[1:-1]
    return value


def setting(
    name: str,
    *,
    root: Path = ROOT,
    environ: Mapping[str, str] | None = None,
) -> str | None:
    """Read an engine setting from the shell, else the repository's `.env`."""
    env_map = os.environ if environ is None else environ
    from_env = env_map.get(name)
    if from_env:
        return from_env

    env_path = root / ".env"
    if not env_path.is_file():
        return None

    prefix = f"{name}="
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.rstrip("\r").lstrip(" ")
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].lstrip(" ")
        if line.startswith(prefix):
            value = unquote_env_value(line[len(prefix) :])
            return value or None
    return None


def read_port(
    *,
    root: Path = ROOT,
    environ: Mapping[str, str] | None = None,
) -> int:
    """Return LOUVAIN_ENGINE_PORT as an integer in 1..65535 (default 8080)."""
    raw = setting("LOUVAIN_ENGINE_PORT", root=root, environ=environ)
    if raw is None:
        return DEFAULT_PORT
    if not raw.isdigit():
        raise AgentError(
            f"LOUVAIN_ENGINE_PORT must be a port number from 1 to 65535, not '{raw}'"
        )
    port = int(raw)
    if port < 1 or port > 65535:
        raise AgentError(
            f"LOUVAIN_ENGINE_PORT must be a port number from 1 to 65535, not '{raw}'"
        )
    return port


def read_token(
    *,
    root: Path = ROOT,
    environ: Mapping[str, str] | None = None,
) -> str:
    """Return LOUVAIN_ENGINE_TOKEN, else `.engine/token`."""
    from_setting = setting("LOUVAIN_ENGINE_TOKEN", root=root, environ=environ)
    if from_setting:
        return from_setting
    token_path = root / ".engine" / "token"
    if not token_path.is_file():
        raise AgentError("no token yet: run ./engine up first")
    value = token_path.read_text(encoding="utf-8").strip()
    if not value:
        raise AgentError("no token yet: run ./engine up first")
    return value


def parse_args(argv: Sequence[str]) -> tuple[str, str | None, bool]:
    """Parse CLI arguments: optional question words and `--expect <title>`."""
    expected: str | None = None
    words: list[str] = []
    index = 0
    positional_only = False

    while index < len(argv):
        arg = argv[index]
        if positional_only:
            words.append(arg)
            index += 1
            continue
        if arg == "--":
            positional_only = True
            index += 1
            continue
        if arg in ("-h", "--help"):
            return DEFAULT_QUESTION, None, True
        if arg == "--expect":
            if index + 1 >= len(argv) or not argv[index + 1].strip():
                raise AgentError("--expect requires a title")
            expected = argv[index + 1]
            index += 2
            continue
        if arg.startswith("--expect="):
            value = arg[len("--expect=") :]
            if not value.strip():
                raise AgentError("--expect requires a title")
            expected = value
            index += 1
            continue
        if arg.startswith("--"):
            raise AgentError(f"unknown option: {arg}")
        words.append(arg)
        index += 1

    question = " ".join(words).strip() or DEFAULT_QUESTION
    return question, expected, False


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse HTTP redirects so bearer tokens are never forwarded elsewhere."""

    def redirect_request(  # type: ignore[override]
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> None:
        raise urllib.error.HTTPError(req.full_url, code, msg, headers, fp)


def _parse_sse_json(body: str, method: str) -> dict[str, Any]:
    """Extract the first JSON-RPC object from a text/event-stream response body."""
    data_lines: list[str] = []
    events: list[str] = []
    for line in body.splitlines():
        if line.startswith("data:"):
            data_lines.append(line[len("data:") :].lstrip(" "))
        elif not line.strip() and data_lines:
            events.append("\n".join(data_lines))
            data_lines = []
    if data_lines:
        events.append("\n".join(data_lines))

    for payload in events:
        if not payload.strip():
            continue
        try:
            parsed = json.loads(payload)
        except json.JSONDecodeError as exc:
            raise AgentError(f"{method}: invalid JSON in event stream") from exc
        if isinstance(parsed, dict) and ("result" in parsed or "error" in parsed):
            return parsed
    raise AgentError(f"{method}: no JSON-RPC payload in event stream")


class McpClient:
    """Minimal MCP Streamable HTTP client using only the Python standard library."""

    def __init__(
        self,
        url: str,
        bearer: str,
        *,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ) -> None:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise AgentError(f"unsupported server URL: {url}")
        self.url = url
        self.bearer = bearer
        self.timeout = timeout
        self._next_id = 1
        self._protocol_version: str | None = None
        # Bypass ambient HTTP_PROXY and refuse redirects so tokens never leave loopback.
        self._opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            _NoRedirectHandler(),
        )

    def _headers(self) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self.bearer}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self._protocol_version:
            headers["MCP-Protocol-Version"] = self._protocol_version
        return headers

    def _post(
        self, method_label: str, payload: dict[str, Any]
    ) -> tuple[int, str, bytes]:
        body = json.dumps(payload).encode()
        request = urllib.request.Request(
            self.url,
            data=body,
            headers=self._headers(),
            method="POST",
        )
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                status = response.status
                content_type = response.headers.get("Content-Type", "")
                raw = response.read()
                return status, content_type, raw
        except urllib.error.HTTPError as exc:
            if exc.code == 401:
                raise AgentError(
                    f"the server at {self.url} refused the token"
                ) from None
            if 300 <= exc.code < 400:
                raise AgentError(
                    f"{method_label}: the server answered redirect {exc.code}"
                ) from None
            raise AgentError(
                f"{method_label}: the server answered {exc.code}"
            ) from None
        except TimeoutError as exc:
            raise AgentError(
                f"{method_label}: the server at {self.url} timed out"
            ) from exc
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, TimeoutError):
                raise AgentError(
                    f"{method_label}: the server at {self.url} timed out"
                ) from exc
            raise AgentError(
                f"nothing is answering at {self.url}. Run ./engine up first."
            ) from exc
        except OSError as exc:
            raise AgentError(
                f"nothing is answering at {self.url}. Run ./engine up first."
            ) from exc

    def rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """Execute one JSON-RPC call and return its `result` object."""
        request_id = self._next_id
        self._next_id += 1
        payload: dict[str, Any] = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
        }
        if params is not None:
            payload["params"] = params

        status, content_type, raw = self._post(method, payload)
        if status < 200 or status >= 300:
            raise AgentError(f"{method}: the server answered {status}")

        text = raw.decode("utf-8", errors="replace")
        if content_type.lower().startswith("text/event-stream"):
            reply = _parse_sse_json(text, method)
        else:
            try:
                reply = json.loads(text)
            except json.JSONDecodeError as exc:
                raise AgentError(f"{method}: invalid JSON reply") from exc

        if not isinstance(reply, dict):
            raise AgentError(f"{method}: unexpected JSON-RPC reply")

        error = reply.get("error")
        if error is not None:
            message = error.get("message") if isinstance(error, dict) else str(error)
            safe_message = redact_secrets(str(message or "error"), (self.bearer,))
            raise AgentError(f"{method}: {safe_message}")

        result = reply.get("result")
        if not isinstance(result, dict):
            raise AgentError(f"{method}: no result")
        return result

    def notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        """Send one JSON-RPC notification (no `id`, accepts 200/202/204 empty body)."""
        payload: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        status, _, _ = self._post(method, payload)
        if status < 200 or status >= 300:
            raise AgentError(f"{method}: the server answered {status}")

    def initialize(self) -> dict[str, Any]:
        """Run the MCP initialize handshake and capture the agreed protocol version."""
        result = self.rpc(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": CLIENT_INFO,
            },
        )
        agreed = result.get("protocolVersion")
        if isinstance(agreed, str) and agreed:
            self._protocol_version = agreed
        return result

    def list_tools(self) -> list[dict[str, Any]]:
        """List the server's advertised MCP tools."""
        result = self.rpc("tools/list")
        tools = result.get("tools")
        if not isinstance(tools, list):
            raise AgentError("tools/list: missing tools list")
        return [tool for tool in tools if isinstance(tool, dict)]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """Call one MCP tool and return its structured result object."""
        out = self.rpc("tools/call", {"name": name, "arguments": arguments})
        if out.get("isError"):
            detail = redact_secrets(json.dumps(out.get("content")), (self.bearer,))
            raise AgentError(f"{name}: {detail}")

        structured = out.get("structuredContent")
        if isinstance(structured, dict):
            return structured

        content = out.get("content")
        if isinstance(content, list) and content:
            first = content[0]
            if isinstance(first, dict) and isinstance(first.get("text"), str):
                try:
                    parsed = json.loads(first["text"])
                except json.JSONDecodeError as exc:
                    raise AgentError(f"{name}: tool returned non-JSON text") from exc
                if isinstance(parsed, dict):
                    return parsed

        raise AgentError(f"{name}: missing structuredContent")


def run_agent(
    *,
    url: str,
    bearer: str,
    question: str,
    expected: str | None = None,
    stdout: TextIO | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Execute the full initialize -> list tools -> search -> read flow."""
    out = sys.stdout if stdout is None else stdout
    client = McpClient(url, bearer, timeout=timeout)

    init = client.initialize()
    server_info = init.get("serverInfo")
    server = server_info if isinstance(server_info, dict) else {}
    server_name = server.get("name") or "mcp-server"
    server_version = server.get("version") or "unknown"
    print(f"Connected to {server_name} {server_version} at {url}", file=out)

    client.notify("notifications/initialized")

    tools = client.list_tools()
    tool_names = [
        str(tool["name"]) for tool in tools if isinstance(tool.get("name"), str)
    ]
    print(f"Tools: {', '.join(tool_names)}", file=out)
    for needed in REQUIRED_TOOLS:
        if needed not in tool_names:
            raise AgentError(f"the server offers no {needed}")

    print(f"\nSearching: {question}", file=out)
    page = client.call_tool("louvain_search_sources", {"query": question, "limit": 3})
    sources = page.get("sources")
    top = (
        sources[0]
        if isinstance(sources, list) and sources and isinstance(sources[0], dict)
        else None
    )
    if top is None:
        raise AgentError(
            "the search found nothing. Load the sample documents with "
            "./engine ingest folder --folder examples/sample-corpus"
        )

    top_title = top.get("title") if isinstance(top.get("title"), str) else None
    if expected is not None and (
        top_title is None or expected.lower() not in top_title.lower()
    ):
        shown_title = top_title or "(untitled)"
        raise AgentError(
            f'expected the top result to be "{expected}", got "{shown_title}"'
        )

    source_id = top.get("id")
    if not isinstance(source_id, str) or not source_id:
        raise AgentError("the top search result carried no id")

    doc = client.call_tool("louvain_read_source", {"sourceId": source_id})
    text = doc.get("text")
    if not isinstance(text, str) or not text:
        raise AgentError(f"the document {source_id} came back with no text")

    display_title = top_title or "(untitled)"
    text_length = doc.get("textLength")
    char_count = (
        text_length
        if isinstance(text_length, int) and not isinstance(text_length, bool)
        else len(text)
    )
    print(f"Top result: {display_title} ({char_count} characters read)", file=out)

    excerpt = top.get("excerpt")
    raw_snippet = excerpt if isinstance(excerpt, str) and excerpt else text[:400]
    collapsed = " ".join(raw_snippet.split())
    print(f"\n  {collapsed}\n", file=out)

    doc_title = doc.get("title") if isinstance(doc.get("title"), str) else None
    source_label = doc_title or top_title or "(untitled)"
    modified_at = top.get("modifiedAt")
    date_label = (
        modified_at[:10]
        if isinstance(modified_at, str) and len(modified_at) >= 10
        else "undated"
    )
    print(f"Source: {source_label} · {date_label} · {source_id}", file=out)

    return {
        "server": {"name": server_name, "version": server_version},
        "tools": tool_names,
        "top": top,
        "document": doc,
    }


def main(
    argv: Sequence[str] | None = None,
    *,
    root: Path = ROOT,
    environ: Mapping[str, str] | None = None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
) -> int:
    """CLI entrypoint; returns 0 on success and 1 on any failure."""
    out = sys.stdout if stdout is None else stdout
    err = sys.stderr if stderr is None else stderr
    bearer = ""
    try:
        raw_args = sys.argv[1:] if argv is None else argv
        question, expected, show_help = parse_args(raw_args)
        if show_help:
            out.write(_USAGE)
            return 0
        port = read_port(root=root, environ=environ)
        bearer = read_token(root=root, environ=environ)
        url = f"http://127.0.0.1:{port}/mcp"
        run_agent(
            url=url,
            bearer=bearer,
            question=question,
            expected=expected,
            stdout=out,
            timeout=timeout,
        )
        return 0
    except AgentError as exc:
        safe_message = redact_secrets(str(exc), (bearer,))
        print(f"agent: {safe_message}", file=err)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
