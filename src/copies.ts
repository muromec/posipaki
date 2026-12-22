// ── more than one copy of posipaki in one process ─────────────────────────
//
// A plugin bundled with its own posipaki beside a host that holds another copy puts two module copies in
// one process: their symbols, classes and module state are separate values.  A Symbol.for marker on
// globalThis is the one thing two copies can agree on, so the second one says so when it loads.

import { LIB_VERSION } from "./version.js";

/** Where the copies loaded so far are noted: a registered symbol, so every copy sees the same slot. */
const LOADED = Symbol.for("posipaki:loaded");

interface Loaded {
  version: string;
}

/**
 * Note one loaded copy in the process-wide registry.
 *
 * Answers null for the first copy, and the sentence to print when another one was already there.
 */
export function noteCopy(registry: Record<symbol, unknown>, version: string): string | null {
  const first = registry[LOADED] as Loaded | undefined;
  if (first === undefined) {
    registry[LOADED] = { version } satisfies Loaded;
    return null;
  }
  return `posipaki: another copy is loaded in this process (${first.version} and ${version}). Keep posipaki external (a peer dependency) instead of inlining it — copies do not share symbols or classes.`;
}

const doubled = noteCopy(globalThis as unknown as Record<symbol, unknown>, LIB_VERSION);
if (doubled !== null) console.warn(doubled);
