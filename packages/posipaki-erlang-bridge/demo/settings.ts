// ── what a run needs that the machine already knows ────────────────────────
//
// `erl` needs no cookie on its command line: it reads `~/.erlang.cookie` and claims a name from the host it runs on. A
// demo says the same facts the same way, so neither is a knob here.

import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";

/** The file `erl` keeps its cookie in. */
const COOKIE_FILE = `${homedir()}/.erlang.cookie`;

/**
 * The cookie a run uses: the one in `~/.erlang.cookie`.
 *
 * A missing file is a missing fact, not something to invent. `erl` writes it on its first run, so a run that finds none
 * is told to start the Erlang side, which is the thing it is waiting for anyway.
 */
export function cookieOf(): string {
  try {
    return readFileSync(COOKIE_FILE, "utf8").trim();
  } catch {
    throw new Error(
      `no cookie at ${COOKIE_FILE}: start the Erlang side first, which writes one — erl -sname robot -noshell -eval 'robot:start().'`,
    );
  }
}

/** This machine's short host name: the host part of a `-sname` node, and what a short peer name is completed with. */
export function shortHost(): string {
  return hostname().split(".")[0] ?? hostname();
}

/** The node name this side claims: the one given, or `posipaki` on this host. */
export function nameOf(given?: string): string {
  return given ?? `posipaki@${shortHost()}`;
}
