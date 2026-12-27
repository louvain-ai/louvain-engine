# `@louvain/answerer-chat`

An `answerer` plugin for Louvain Engine: a bounded tool-calling `agent` over any `Model`, shipped with
`chatCompletions` for any OpenAI-compatible `POST {baseUrl}/chat/completions` server (local or remote).

```ts
import { agent, chatCompletions } from "@louvain/answerer-chat";
import { defineEngine } from "@louvain/engine-core";

export default defineEngine({
  answerer: agent({
    model: chatCompletions({
      baseUrl: "http://127.0.0.1:8000/v1",
      model: "Qwen/Qwen3-32B",
      keyFile: "/run/secrets/answer-key",
    }),
  }),
});
```

- `keyFile` is read once at start (never from `process.env`, never logged). Omit `keyFile` for a local server that
  requires no `Authorization` header.
- An unreadable `keyFile` starts the answerer `notReady` naming the file rather than crashing the engine.
- `rounds` (1–10, default 6) and `tokens` (20,000–400,000, default 100,000) bound spend per answer.
