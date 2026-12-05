#!/usr/bin/env bash
# Packs each library with pnpm (which writes `workspace:*` as the exact version) and publishes it, dependencies first,
# then stages and publishes the `louvain-engine` launcher (npm/pack.mjs), then the file readers. The readers come last
# because they are new on npm: a package's first publish has no trusted publisher to authenticate it, so until each is
# set up on npmjs.com a failure there must not stop the packages before it. Run by publish.yml, where npm's trusted
# publishing authenticates and adds provenance. A version already on npm is skipped, so a rerun publishes only what is
# missing. With DRY_RUN=true nothing is published (`npm publish --dry-run`).
#   scripts/release/publish.sh 0.4.0 <empty directory for the packs>
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
version="${1:?usage: publish.sh <version> <out dir>}"
out="${2:?usage: publish.sh <version> <out dir>}"
mkdir -p "$out"
dry=()
[ "${DRY_RUN:-true}" = "false" ] || dry=(--dry-run)

published() { npm view "$1@$version" version >/dev/null 2>&1; }

publish() { # publish <package name> <tarball or directory>
  if published "$1"; then
    echo "$1@$version is already on npm: skipped"
    return
  fi
  npm publish "$2" --access public "${dry[@]}"
}

library() { # library <directory under packages/>
  local name
  name="$(node -p "require('./packages/$1/package.json').name")"
  (cd "packages/$1" && pnpm pack --pack-destination "$out" >/dev/null)
  publish "$name" "$out/$(echo "${name#@}" | tr / -)-$version.tgz"
}

for dir in engine-core doctext embeddings netguard engine plugins/engine-pg-rebac plugins/step-redact; do
  library "$dir"
done

node npm/pack.mjs "$out/louvain-engine"
publish louvain-engine "$out/louvain-engine"

for dir in plugins/reader-text plugins/reader-documents; do
  library "$dir"
done
