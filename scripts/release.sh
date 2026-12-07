#!/usr/bin/env bash
# ── one command for a release ──────────────────────────────────────────────
# Builds the tree, checks what is about to be published, and publishes every package in
# dependency order: the core first, then the packages that name it.
#
#   bash scripts/release.sh             publish
#   bash scripts/release.sh --dry-run   pack and report, publish nothing
#
# The tree has to be clean, and every package has to name the core's version: a 0.x caret
# never takes the next minor, so a package left on the old range installs a second posipaki
# beside the first one.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DRY=()
if [ "${1:-}" = "--dry-run" ]; then DRY=(--dry-run); shift; fi

# The packages that are published beside the core, in the order they go out.
PACKAGES=(remote-bwrap remote-podman remote-ssh durable-actor posipaki-erlang-bridge)

refuse() { echo "release: $*" >&2; exit 1; }

RUNNER=""
for candidate in node bun; do
  if command -v "$candidate" >/dev/null 2>&1; then RUNNER="$(command -v "$candidate")"; break; fi
done
[ -n "$RUNNER" ] || refuse "neither node nor bun is on this machine"

# One field out of a package.json, through whichever runtime this machine has.
json() {
  PKG_FILE="$1" PKG_FIELD="$2" "$RUNNER" -e '
    const pkg = JSON.parse(require("node:fs").readFileSync(process.env.PKG_FILE, "utf8"));
    let value = pkg;
    for (const step of process.env.PKG_FIELD.split(".")) value = value?.[step];
    console.log(value ?? "");
  '
}

[ -z "$(git status --porcelain)" ] || refuse "the tree has changes: commit or stash them first"

VERSION="$(json "$ROOT/package.json" version)"
STATED="$(sed -n 's/^export const LIB_VERSION = "\([^"]*\)";$/\1/p' src/version.ts)"
[ "$VERSION" = "$STATED" ] || refuse "package.json says $VERSION and src/version.ts says $STATED"

for name in "${PACKAGES[@]}"; do
  range="$(json "$ROOT/packages/$name/package.json" dependencies.posipaki)"
  [ "$range" = "^$VERSION" ] || refuse "packages/$name names posipaki $range, and this release is $VERSION"
done

echo "building $VERSION"
bash "$ROOT/scripts/build.sh"
bash "$ROOT/scripts/check-dist.sh"

publish() {
  local dir="$1"
  local said
  said="$(json "$dir/package.json" name) $(json "$dir/package.json" version)"
  echo "publishing $said"
  ( cd "$dir" && bun publish --access public "${DRY[@]}" )
}

publish "$ROOT"
for name in "${PACKAGES[@]}"; do
  publish "$ROOT/packages/$name"
done

echo "released $VERSION"
