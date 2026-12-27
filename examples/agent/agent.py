#!/usr/bin/env python3
"""`agent.ts` in Python: what an agent does with the engine, without the agent, using only the standard library.

It connects to the tool server over MCP with its token, lists the tools, searches, reads the top document and prints the
passage that matched, with its source. No model, no API key. It exits non-zero when any step fails, so it also checks
the server.

  ./engine up
  ./engine ingest folder --folder examples/sample-corpus
  python3 examples/agent/agent.py ["<question>"] [--expect <title>]

The server's address and token are found as `agent.ts` finds them, and `--expect <title>` also fails unless the top
document's title contains it.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, NoReturn

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_QUESTION = "When does the Harbour Street lease renew?"


def fail(message: str) -> NoReturn:
    sys.stdout.flush()  # what was printed so far, before the reason
    sys.exit(f"agent: {message}")


def setting(name: str) -> str | None:
    """The engine's setting from the shell, else the repository's `.env` (the one `./engine` loads)."""
    if os.environ.get(name):
        return os.environ[name]
    env = ROOT / ".env"
    for line in env.read_text(encoding="utf-8").splitlines() if env.is_file() else []:
        if line.startswith(f"{name}="):
            return line[len(name) + 1 :].strip() or None
    return None


def token() -> str:
    file = ROOT / ".engine" / "token"
    found = setting("LOUVAIN_ENGINE_TOKEN") or (file.read_text(encoding="utf-8").strip() if file.is_file() else "")
    return found or fail("no token yet: run ./engine up first")


class Client:
    """MCP over HTTP is JSON-RPC in POST bodies; this speaks it with `urllib`."""

    def __init__(self, url: str, bearer: str) -> None:
        self.url = url
        self.bearer = bearer
        self.next_id = 1
        # urllib sends even a loopback request, token and all, to an HTTP_PROXY in the shell unless told not to.
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def post(self, message: dict[str, Any]) -> bytes:
        request = urllib.request.Request(
            self.url,
            data=json.dumps({"jsonrpc": "2.0", **message}).encode(),
            headers={
                "Authorization": f"Bearer {self.bearer}",
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            },
        )
        try:
            with self.opener.open(request, timeout=30) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code == 401:
                fail(f"the server at {self.url} refused the token")
            fail(f"{message['method']}: the server answered {error.code}")
        except OSError:
            fail(f"nothing is answering at {self.url}. Run ./engine up first.")

    def rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """One JSON-RPC call; its result, or a failure naming the method."""
        message: dict[str, Any] = {"id": self.next_id, "method": method}
        if params is not None:
            message["params"] = params
        self.next_id += 1
        reply = json.loads(self.post(message))
        if reply.get("error") or not reply.get("result"):
            fail(f"{method}: {(reply.get('error') or {}).get('message', 'no result')}")
        return reply["result"]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """A tool's structured result; a tool that reports an error fails the run."""
        out = self.rpc("tools/call", {"name": name, "arguments": arguments})
        if out.get("isError"):
            fail(f"{name}: {json.dumps(out.get('content'))}")
        return out.get("structuredContent") or {}


def main() -> None:
    parser = argparse.ArgumentParser(description="Search the engine and read the top document, over MCP.")
    parser.add_argument("question", nargs="*", help=f'what to search for (default: "{DEFAULT_QUESTION}")')
    parser.add_argument("--expect", metavar="<title>", help="fail unless the top document's title contains this")
    args = parser.parse_args()
    question = " ".join(args.question) or DEFAULT_QUESTION

    url = f"http://127.0.0.1:{setting('LOUVAIN_ENGINE_PORT') or '8080'}/mcp"
    client = Client(url, token())
    server = client.rpc(
        "initialize",
        {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "engine-example-agent", "version": "0.1.0"},
        },
    )["serverInfo"]
    print(f"Connected to {server['name']} {server['version']} at {url}")
    client.post({"method": "notifications/initialized"})

    tools = [tool["name"] for tool in client.rpc("tools/list")["tools"]]
    print(f"Tools: {', '.join(tools)}")
    for needed in ("louvain_search_sources", "louvain_read_source"):
        if needed not in tools:
            fail(f"the server offers no {needed}")

    print(f"\nSearching: {question}")
    sources = client.call_tool("louvain_search_sources", {"query": question, "limit": 3}).get("sources")
    if not sources:
        fail(
            "the search found nothing. Load the sample documents with "
            "./engine ingest folder --folder examples/sample-corpus"
        )
    top = sources[0]
    title = top.get("title") or "(untitled)"
    if args.expect and args.expect.lower() not in title.lower():
        fail(f'expected the top result to be "{args.expect}", got "{title}"')

    doc = client.call_tool("louvain_read_source", {"sourceId": top["id"]})
    text = doc.get("text") or fail(f"the document {top['id']} came back with no text")
    print(f"Top result: {title} ({doc.get('textLength', len(text))} characters read)")
    print(f"\n  {' '.join((top.get('excerpt') or text[:400]).split())}\n")
    print(f"Source: {doc.get('title') or title} · {(top.get('modifiedAt') or 'undated')[:10]} · {top['id']}")


if __name__ == "__main__":
    main()
