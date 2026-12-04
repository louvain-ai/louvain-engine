#!/usr/bin/env node
/**
 * `npx louvain-engine <command>`: the released repository, laid out once in a folder of yours, then its `./engine`
 * run there with your arguments. The package holds the tree as tagged (`tree/`); nothing is fetched that `./engine up`
 * does not fetch from a clone. The folder is `./louvain-engine`, or `LOUVAIN_ENGINE_DIR`. `./engine` runs from its own
 * folder, so a path given to `--folder`, `--records` or `--files` is handed on whole when it exists from your folder.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_MARK = ".engine-release";

function fail(sentence) {
  console.error(`louvain-engine: ${sentence}`);
  process.exit(1);
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Copy the tree, give back what npm will not carry as it is (dot-files' names, the executable bit), mark the release. */
function layOut(dir, version) {
  const { renamed, executable } = readJson(join(PACKAGE, "tree.json"));
  cpSync(join(PACKAGE, "tree"), dir, { recursive: true, errorOnExist: true, force: false });
  for (const [shipped, real] of Object.entries(renamed))
    renameSync(join(dir, shipped), join(dir, real));
  for (const path of executable) chmodSync(join(dir, path), 0o755);
  writeFileSync(join(dir, RELEASE_MARK), `${version}\n`);
  console.error(`louvain-engine: laid out ${version} in ${dir}`);
}

/** The folder to run in: laid out now, or one this release laid out before, or a clone. Anything else is refused. */
function engineFolder(dir, version) {
  if (!existsSync(dir)) return layOut(dir, version);
  const mark = join(dir, RELEASE_MARK);
  if (existsSync(mark)) {
    const held = readFileSync(mark, "utf8").trim();
    if (held !== version)
      fail(
        `${dir} holds ${held} and this is ${version}: run npx louvain-engine@${held}, or move it aside.`,
      );
    return;
  }
  if (!existsSync(join(dir, "engine")) || !existsSync(join(dir, "engine.config.ts")))
    fail(`${dir} exists and is not an engine folder: set LOUVAIN_ENGINE_DIR to another path.`);
}

/** The ingest flags that name a path: the folder and records sources' own, and where files are read under. */
const PATH_FLAGS = new Set(["--folder", "--records", "--files"]);

/** `--folder ./docs` as you meant it: a path flag's value that exists from your folder becomes that path, whole. */
function fromCaller(args, cwd = process.cwd()) {
  return args.map((arg, i) =>
    i > 0 && PATH_FLAGS.has(args[i - 1]) && existsSync(resolve(cwd, arg)) ? resolve(cwd, arg) : arg,
  );
}

function main(args) {
  if (process.platform === "win32")
    fail("the engine runs under bash: on Windows, run it inside WSL.");
  const { version } = readJson(join(PACKAGE, "package.json"));
  const dir = resolve(process.env.LOUVAIN_ENGINE_DIR || "louvain-engine");
  engineFolder(dir, version);
  const run = spawnSync(join(dir, "engine"), fromCaller(args), { cwd: dir, stdio: "inherit" });
  if (run.error) fail(`could not run ${join(dir, "engine")}: ${run.error.message}`);
  process.exit(run.status ?? 1);
}

main(process.argv.slice(2));
