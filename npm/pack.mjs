#!/usr/bin/env node
/**
 * The npm package `louvain-engine`, staged from this checkout's committed files:
 *
 *   node npm/pack.mjs <stage>        then  npm pack <stage>  or  npm publish <stage> --provenance
 *
 * The stage holds the launcher (`bin/`), the repository as committed (`tree/`, less its CI and this folder) and
 * `tree.json`, what the launcher gives back on lay-out: npm drops every `.gitignore` and every executable bit, so
 * each is shipped under a plain name or listed. The package has no dependencies: `./engine up` installs from the
 * lockfile inside the laid-out folder, as it does in a clone.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
/** What a laid-out engine does not run: its CI and the packaging itself. */
const LEFT_OUT = [/^\.github\//, /^npm\//];
/** Names npm never packs, shipped under a plain one and renamed back by the launcher. */
const NPM_DROPS = new Map([[".gitignore", "gitignore"]]);

/** Every committed file with its mode, from git's own index: what is not committed cannot ship. */
function committed(root) {
  return execFileSync("git", ["ls-files", "-s", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split("\t");
      return { path, executable: meta.startsWith("100755") };
    })
    .filter(({ path }) => !LEFT_OUT.some((re) => re.test(path)));
}

function shippedPath(path) {
  const plain = NPM_DROPS.get(basename(path));
  return plain ? join(dirname(path), plain) : path;
}

function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

export function stage(root, out) {
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty`);
  const renamed = {};
  const executable = [];
  for (const { path, executable: x } of committed(root)) {
    const shipped = shippedPath(path);
    copy(join(root, path), join(out, "tree", shipped));
    if (shipped !== path) renamed[shipped] = path;
    if (x) executable.push(path);
  }
  const manifest = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8"));
  manifest.version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  writeFileSync(join(out, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(out, "tree.json"), `${JSON.stringify({ renamed, executable }, null, 2)}\n`);
  copy(join(HERE, "louvain-engine.mjs"), join(out, "bin", "louvain-engine.mjs"));
  for (const file of ["README.md", "LICENSE", "NOTICE"]) copy(join(root, file), join(out, file));
  return { version: manifest.version };
}

if (realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url))) {
  const [out] = process.argv.slice(2);
  if (!out) {
    console.error("usage: node npm/pack.mjs <empty stage directory>");
    process.exit(1);
  }
  const { version } = stage(ROOT, resolve(out));
  console.log(`louvain-engine ${version} staged in ${resolve(out)}`);
}
