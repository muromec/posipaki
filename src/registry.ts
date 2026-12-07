// ── registry ─────────────────────────────────────────────────────────────
//
// The names an instance answers to: one table, one owner.  A process holds at most one name at a
// time, and a name is whatever the caller states — a tree path included, since that is the name a
// forked actor already has.

import type { AnyProcess } from "./process.async.js";

/** The processes an instance knows by name. */
export interface Registry {
  /** Refused when another process holds the name.  A process that already holds one name moves. */
  register(name: string, process: AnyProcess): void;
  whereis(name: string): AnyProcess | null;
  /** Every held name, in the order the names were taken. */
  registered(): string[];
  /** Frees the name.  The process is untouched. */
  unregister(name: string): void;
}

export function createRegistry(): Registry {
  const byName = new Map<string, AnyProcess>();
  const byProcess = new Map<AnyProcess, string>();

  return {
    register(name, process) {
      const holder = byName.get(name);
      if (holder !== undefined && holder !== process) {
        throw new Error(`'${name}' is held by ${holder.pname}; unregister it first`);
      }
      const previous = byProcess.get(process);
      if (previous !== undefined && previous !== name) {
        byName.delete(previous);
      }
      byName.set(name, process);
      byProcess.set(process, name);
    },

    whereis(name) {
      return byName.get(name) ?? null;
    },

    registered() {
      return [...byName.keys()];
    },

    unregister(name) {
      const holder = byName.get(name);
      if (holder === undefined) {
        return;
      }
      byName.delete(name);
      byProcess.delete(holder);
    },
  };
}
