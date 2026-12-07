#!/usr/bin/env bash
# ── one command for a release ──────────────────────────────────────────────
# Builds the tree, checks what is about to be published, and publishes every package in
# dependency order: the core first, then the packages that name it.
#
#   bash scripts/release.sh             publish
#   bash scripts/release.sh --dry-run   build, check, and pack each package into a temporary
#                                       directory: no registry, no token needed
#
# The tree has to be clean, and every package has to name the core's version: a 0.x caret
# never takes the next minor, so a package left on the old range installs a second posipaki
# beside the first one.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DRY=false
if [ "${1:-}" = "--dry-run" ]; then DRY=true; shift; fi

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

# One package out: published, or packed where there is no registry to publish to.
out() {
  local dir="$1"
  local said
  said="$(json "$dir/package.json" name) $(json "$dir/package.json" version)"
  if [ "$DRY" = true ]; then
    local held
    held="$(mktemp -d)"
    ( cd "$dir" && bun pm pack --destination "$held" >/dev/null && ls "$held" )
    rm -rf "$held"
    echo "packed $said"
  else
    echo "publishing $said"
    ( cd "$dir" && bun publish --access public )
  fi
}

out "$ROOT"
for name in "${PACKAGES[@]}"; do
  out "$ROOT/packages/$name"
done

if [ "$DRY" = true ]; then echo "packed $VERSION"; else echo "released $VERSION"; fi
