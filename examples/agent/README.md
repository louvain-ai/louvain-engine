# An agent's side of the engine

`agent.ts` does what an agent does with the engine's tools, without the agent: it connects to the tool server over MCP
with the token the server wrote, lists the tools, searches the sample corpus, reads the top document and prints the
matching passage with its source. It calls no model and needs no API key. `agent.py` is the same steps in Python, with
only the standard library.

```sh
./engine up
./engine ingest folder --folder examples/sample-corpus
node --import tsx examples/agent/agent.ts   # or: python3 examples/agent/agent.py
```

Pass your own question as an argument. Each script exits non-zero when any step fails, and `--expect <title>` also fails
unless the top document's title contains it, so it works as an end-to-end check of the tool server (the stack job in
`.github/workflows/ci.yml` runs both that way). They speak MCP's JSON-RPC over HTTP with `fetch` and `urllib`; to see what an MCP
client library adds, read one beside your own client's documentation.
