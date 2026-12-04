// ── instance ─────────────────────────────────────────────────────────────
//
// The container a tree of processes lives in.  One is made by the first spawn and set active, so an
// application that never thinks about instances still has one.  A test builds its own and sets it, so
// that every case starts from an empty container rather than from the names the last case left.

import type { AnyProcess } from "./process.async.js";
import { createRegistry, type Registry } from "./registry.js";

/** The container a tree of processes lives in: the names it knows, and later the cluster it speaks to. */
export interface PosipakiInstance {
  readonly registry: Registry;
}

export function createPosipaki(): PosipakiInstance {
  return { registry: createRegistry() };
}

let active: PosipakiInstance | null = null;

/** Puts an instance in place for what starts next.  Null says nothing is active. */
export function setActivePosipaki(instance: PosipakiInstance | null): void {
  active = instance;
}

/** The instance a spawn starts in: the active one, made here the first time anything asks. */
export function activePosipaki(): PosipakiInstance {
  active ??= createPosipaki();
  return active;
}

/** A name's process in the active instance, or null.  For a caller that is not a process itself. */
export function whois(name: string): AnyProcess | null {
  return activePosipaki().registry.whereis(name);
}
