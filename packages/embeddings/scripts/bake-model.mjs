#!/usr/bin/env node
/**
 * The default model's files, fetched once into an image so a machine never downloads them when it starts.
 *
 *   node packages/embeddings/scripts/bake-model.mjs <cache dir>
 *
 * Why: the in-process path (`src/local.ts`) reads its model through `@huggingface/transformers`, which downloads what
 * its cache lacks. A container's cache is its root filesystem, and a machine's root filesystem is the image again each
 * time it starts, so every start fetched the 436 MB ONNX file before the sidecar listened. The bulk lane stops when
 * idle and starts on the next embed, so every wake downloaded the model again, and a hub outage was a bulk lane that
 * could not start. Baked, a start reads its disk.
 *
 * What it writes: exactly the files the library reads for a `feature-extraction` pipeline at `dtype: "fp32"`, at the
 * paths it looks for them on the main revision (`<cache dir>/<model>/<file>`, its file-cache key), so a start finds
 * every one and makes no request. They are fetched at a hub COMMIT and refused unless each sha256 matches: a branch
 * moves under the same name, a commit does not, and a file that does not match fails the build where it is cheap.
 * The commit is the one `main` names and the one the Python embedder bakes, so the
 * bytes are the ones every stored vector came from: no vector space changes.
 *
 * A deployment that names another model (`LOUVAIN_EMBEDDING_MODEL`) is not served by these files and downloads its own
 * as before; this bakes the default alone.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The model, the hub commit its files are fetched at, and each file's sha256. A test holds the model to the default. */
export const BAKED_MODEL = "Xenova/bge-base-en-v1.5";
export const BAKED_REVISION = "4d6cd88e18e51a5e020c2c305726d76ada9c03cf";
export const BAKED_FILES = {
  "config.json": "d83c21fa7366994560727112ef0a31d8a2ec1c280c2a3e66326fdb877f64c91e",
  "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  "onnx/model.onnx": "9bc579acdba21c253c62a9bf866891355a63ffa3442b52c8a37d75b2ccb91848",
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** One file at the pinned commit, checked, written whole or not at all. A file already there and matching is kept. */
async function bake(dir, file, digest) {
  const target = join(dir, BAKED_MODEL, file);
  const held = await readFile(target).catch(() => null);
  if (held && sha256(held) === digest) return;
  const url = `https://huggingface.co/${BAKED_MODEL}/resolve/${BAKED_REVISION}/${file}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${file}: the hub answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== digest) throw new Error(`${file}: sha256 ${got}, expected ${digest}`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(`${target}.part`, bytes);
  await rename(`${target}.part`, target);
  console.log(`baked ${BAKED_MODEL}/${file} (${bytes.length} bytes)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: bake-model.mjs <cache dir>");
    process.exit(2);
  }
  for (const [file, digest] of Object.entries(BAKED_FILES)) await bake(dir, file, digest);
}
