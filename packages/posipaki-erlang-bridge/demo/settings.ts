// ── what the demo shares with `erl` ────────────────────────────────────────
//
// The demo pairs with `erl -sname robot`, so its own node claims a short name.  Everything else about it is the config
// entry's default.

import { hostname } from "node:os";

/** This machine's short host name: the host part of a `-sname` node, and what a short peer name is completed with. */
export function shortHost(): string {
  return hostname().split(".")[0] ?? hostname();
}

/** The node name this side claims: the one given, or `posipaki` on this host. */
export function nameOf(given?: string): string {
  return given ?? `posipaki@${shortHost()}`;
}
