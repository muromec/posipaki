// ── a node, as it is named ─────────────────────────────────────────────────
//
// Nothing here has a runtime: what a reference is, and how a joined name is spelled, are the whole of the file.  A node
// of another runtime is named, never held — `NodeRef` is that name and the host that answers for it.

import type { Term } from "../etf/terms.ts";

/** A node, as it is named: its name, and the host that answers for it. */
export interface NodeRef {
  /** The node's name in the mapper, without a host: `robot` for `robot@192.168.88.20`. */
  readonly node: string;
  /** Where that name is found: the host to ask the mapper on. */
  readonly host: string;
}

/** A node's name, as the wire spells it: one atom, `name@host`. */
export function nodeName(ref: NodeRef): string {
  return `${ref.node}@${ref.host}`;
}

/** The reference a joined node name names. */
export function refFromName(name: string): NodeRef {
  const at = name.indexOf("@");
  if (at <= 0 || at === name.length - 1) {
    throw new Error(`${name} is not a node name: it has no host`);
  }
  return { node: name.slice(0, at), host: name.slice(at + 1) };
}

/** The reference a pid names. A pid carries the joined name and nothing else. */
export function refOf(pid: PidTerm): NodeRef {
  return refFromName(pid.node);
}

/** A node's name, as a reference. */
export function nodeRef(node: string, host: string): NodeRef {
  return { node, host };
}

/** A pid, as the wire writes it: a node, an id, a serial, and the incarnation of the node that minted it. */
export type PidTerm = Extract<Term, { kind: "pid" }>;

/** What this runtime knows a process by: its name in the tree, and the symbol the framework gave it. */
export interface ProcessHandle {
  readonly pname: string;
  readonly id: symbol;
}

/** A watch this side set: what settles with the reason, and how to stop waiting for it. */
export interface Watch {
  /** Settles with the reason the process ended. It never rejects: a node that goes answers `noconnection`. */
  readonly ended: Promise<Term>;
  /** Stops waiting. The node is told, and `ended` stays pending. */
  cancel(): void;
}
