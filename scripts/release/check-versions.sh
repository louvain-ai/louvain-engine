#!/usr/bin/env bash
# The tag's version against every package the release publishes, and the launcher's root: one shared version, or
# nothing is published.
#   scripts/release/check-versions.sh 0.4.0
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
want="${1:?usage: check-versions.sh <version>}"
status=0
for manifest in package.json packages/{engine-core,doctext,embeddings,netguard,engine}/package.json \
                packages/plugins/{engine-pg-rebac,step-redact,reader-text,reader-documents,answerer-chat}/package.json; do
  have="$(node -p "require('./$manifest').version")"
  if [ "$have" != "$want" ]; then
    echo "$manifest is at $have, not $want" >&2
    status=1
  fi
done
exit "$status"
