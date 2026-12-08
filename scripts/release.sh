#!/usr/bin/env bash
# ── one command for a release ──────────────────────────────────────────────
# Builds the tree, checks what is about to be published, and publishes the packages named:
# the core first, then the ones that depend on it.
#
#   bash scripts/release.sh                          everything
#   bash scripts/release.sh posipaki                  the core alone, as a patch
#   bash scripts/release.sh --dry-run [package ...]   pack where a token would be needed
#
# A package whose version is already on the registry is not published again — the list of
# what goes out is the caller's, and nothing here asks the registry what it already has.
#
# The tree has to be clean, and every package has to name a range that takes the core's
# version: a 0.x caret never passes the next minor, so a package left on the old range
# installs a second posipaki beside the first one.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DRY=false
WANTED=()
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=true ;;
    *) WANTED+=("$arg") ;;
  esac
done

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
  # A 0.x caret covers one minor, so a patch release needs no new range: what has to hold is that
  # the range this package names takes the version being published.
  case "$range" in
    "^${VERSION%.*}".*) ;;
    *) refuse "packages/$name names posipaki $range, which does not take $VERSION" ;;
  esac
done

# What this run publishes, and where each one lives.
TARGETS=("$ROOT")
if [ ${#WANTED[@]} -gt 0 ]; then
  TARGETS=()
  for name in "${WANTED[@]}"; do
    if [ "$name" = posipaki ]; then
      TARGETS+=("$ROOT")
    elif [ -d "$ROOT/packages/$name" ]; then
      TARGETS+=("$ROOT/packages/$name")
    else
      refuse "no package named $name; the core is 'posipaki', the rest are directories under packages/"
    fi
  done
else
  for name in "${PACKAGES[@]}"; do TARGETS+=("$ROOT/packages/$name"); done
fi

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

for dir in "${TARGETS[@]}"; do
  out "$dir"
done

if [ "$DRY" = true ]; then echo "packed $VERSION"; else echo "released $VERSION"; fi
