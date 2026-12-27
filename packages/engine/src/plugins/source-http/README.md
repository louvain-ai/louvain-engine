# source-http

The HTTP ingest door (`POST /ingest`) shipped with `@louvain/engine`.

```ts
import { defineEngine } from "@louvain/engine-core";
import { folder, http, records } from "@louvain/engine";

export default defineEngine({
  sources: [folder(), records(), http({ token: process.env.LOUVAIN_ENGINE_INGEST_TOKEN })],
});
```

With a `token` (at least 32 characters, distinct from any reader's token), `http({ token })` admits the operator's
single writer into the default org and any collection. With no `token` (`http()`), `POST /ingest` admits only writers
resolved by the host's `ServerOptions.writerOf`. With neither, the server refuses to start.
