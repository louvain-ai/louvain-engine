/**
 * The engine's schema, as its build carries it beside its modules (`scripts/copy-schema.mjs` writes it there): what
 * an empty database is loaded with before the first start. A host that makes its own databases loads the schema of
 * the engine it runs from here, at that engine's version, instead of fetching the repository's file.
 */
import { readFileSync } from "node:fs";

/** Named from the package's root, so the built module and its source read the one file the build wrote. */
const BASELINE = new URL("../../dist/schema/baseline.sql", import.meta.url);

export function engineSchema(): string {
  try {
    return readFileSync(BASELINE, "utf8");
  } catch (err) {
    throw new Error("This copy of the engine carries no schema: build the package to write it.", {
      cause: err,
    });
  }
}
