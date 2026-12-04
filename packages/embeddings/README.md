# @louvain/embeddings

The engine's embedder: one object, made once from its settings, that embeds documents and queries through a sidecar
when one is configured and in process otherwise, says whether its sidecars agree with its model, and names the space
its vectors are in.

```ts
import { createEmbedder } from "@louvain/embeddings";

const embedder = createEmbedder(); // settings from the environment, read on first use
const query = await embedder.embedQuery("who approved the budget");
const passages = await embedder.embed(["The budget was approved on 3 March."], "bulk");
```

Settings come from the environment, or from a parsed value or a function passed to `createEmbedder`:

- `LOUVAIN_EMBEDDING_MODEL` names the model (default `Xenova/bge-base-en-v1.5`), with its pooling, query instruction
  and dimensions beside it.
- `LOUVAIN_EMBEDDINGS_URL` is the sidecar for queries, and `LOUVAIN_EMBEDDINGS_BULK_URL` the one for indexing (the
  query sidecar when unset). Without either, the model runs in process through `@huggingface/transformers`.
- `LOUVAIN_SIDECAR_TOKEN` is the bearer token the sidecars require.
- `HF_HOME` is where the model's files are cached. The library downloads what the cache lacks, so an image should
  carry them: `node scripts/bake-model.mjs <HF_HOME>` (in this package's source) writes the default model's files
  there, fetched at a pinned hub commit and checked by sha256, and a start then makes no request.

Two lanes keep a bulk index from queueing in front of someone's question: `interactive` for queries, `bulk` for
indexing. A sidecar that answers in another model's space is reported (`sidecarDisagreement`), never mixed in: a
change of model is a re-index, never silent.

Licensed under Apache-2.0.
