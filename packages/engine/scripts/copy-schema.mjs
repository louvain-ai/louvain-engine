#!/usr/bin/env node
/**
 * The engine's schema goes into its package, so a host that makes its own databases loads the schema of the engine it
 * runs (`engineSchema()`, `src/store/schema.ts`) instead of fetching a file from the repository. The build copies it
 * into its own output, beside the modules, from the engine's repository or, in the repository
 * the engine is exported from, from where the generator writes it.
 *
 *   node scripts/copy-schema.mjs     (from the package's directory, after tsc)
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const SOURCES = ["db/baseline.sql", "scripts/engine-export/baseline.sql"];

/** Copies the repository's schema into the package at `pkgDir`; returns the file written. */
function copySchema(pkgDir, root = join(pkgDir, "..", "..")) {
  const from = SOURCES.map((path) => join(root, path)).find((path) => existsSync(path));
  if (!from) throw new Error(`copy-schema: no schema at ${SOURCES.join(" or ")} under ${root}`);
  const to = join(pkgDir, "dist", "schema", "baseline.sql");
  mkdirSync(join(pkgDir, "dist", "schema"), { recursive: true });
  copyFileSync(from, to);
  return to;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  copySchema(process.cwd());
  console.log("copy-schema: the engine's schema into the build");
}
