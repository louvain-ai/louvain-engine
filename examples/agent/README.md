# An agent's side of the engine

`agent.ts` and `agent.py` do what an agent does with the engine's tools, without the agent: they connect to the tool
server over MCP with the token the server wrote, list the tools, search the sample corpus, read the top document and
print the matching passage with its source. Neither calls a model or needs an API key.

```sh
./engine up
./engine ingest folder --folder examples/sample-corpus
node --import tsx examples/agent/agent.ts
python3 examples/agent/agent.py
```

Pass your own question as an argument. Both scripts exit non-zero when any step fails, and `--expect <title>` also
fails unless the top document's title contains it, so either works as an end-to-end check of the tool server (the stack
job in `.github/workflows/ci.yml` runs `agent.ts` that way, and `python3 examples/agent/agent.py --expect lease-renewal`
runs beside it). `agent.ts` speaks MCP's JSON-RPC over HTTP with `fetch`, and `agent.py` uses only the Python standard
library (`urllib.request`); to see what an MCP client library adds, read them beside your own client's documentation.

Run the Python example's self-contained tests with the standard library alone:

```sh
python3 -m unittest examples/agent/test_agent.py
```
