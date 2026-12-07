// ── what a run needs that the machine already knows ────────────────────────
//
// `erl` claims a name from the host it runs on and reads `~/.erlang.cookie` without being told. A demo says the same
// facts the same way: the cookie is the config entry's business, and a name only has to be short where a `-sname` node is
// the peer.

import { hostname } from "node:os";

/** This machine's short host name: the host part of a `-sname` node, and what a short peer name is completed with. */
export function shortHost(): string {
  return hostname().split(".")[0] ?? hostname();
}

/** The node name this side claims: the one given, or `posipaki` on this host. */
export function nameOf(given?: string): string {
  return given ?? `posipaki@${shortHost()}`;
}
