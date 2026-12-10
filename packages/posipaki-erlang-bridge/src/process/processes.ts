// ── processes in a term ─────────────────────────────────────────────────────
//
// An actor says *which process*; the layers say *which address*. A term on its way out may carry a process of this
// side — `{kind: "process", handle}` — and the walk replaces it with the pid this node minted for it. A term on its way
// in carries pids, and the walk replaces each with the process it names: one of ours becomes a local handle, one of the
// node's becomes an `ErlangProcess`, which sends and watches through the node the term arrived on.
// Both replacements are structural: a process can sit at any depth of a tuple, a list or a map, and the walk goes
// everywhere a term goes. `write` refuses both kinds, so a term that has not been through here cannot be put on the
// wire by accident.

import type { AnyProcess } from "posipaki";
import type { RemoteProcessRef } from "posipaki/remote";

import type { NodeRef, ProcessHandle, Watch } from "../node/refs.ts";
import type { ErlangNode, EtfTerm } from "../node/node.ts";
import { render, type Term } from "../etf/terms.ts";
import { toTerm, type Value } from "../etf/values.ts";

/** A pid, as the wire writes it. */
export type PidTerm = Extract<Term, { kind: "pid" }>;

/** A process of this side in a term that has not crossed: the layers below swap it for its pid. */
export interface LocalProcess {
  readonly kind: "process";
  readonly handle: AnyProcess;
}

/** The leaf that stands for a process of the other node. */
export interface RemoteInTerm {
  readonly kind: "remote";
  readonly process: ErlangProcess;
}

/** A term a caller may build: the wire's own leaves, and a process of either side. */
export type VisibleTerm = Term<LocalProcess | RemoteInTerm>;

/** The value a local process is written as, before it crosses. */
export function processTerm(handle: AnyProcess): Term<LocalProcess> {
  return { kind: "process", handle };
}

/** The value a process on the other node is read as. */
export function remoteTerm(process: ErlangProcess): Term<RemoteInTerm> {
  return { kind: "remote", process };
}

function isProcess(term: VisibleTerm): term is LocalProcess {
  return term.kind === "process";
}

function isRemote(term: VisibleTerm): term is RemoteInTerm {
  return term.kind === "remote";
}

/** The same term with every process replaced by the address `pidOf` gives it. */
export function forWire(term: VisibleTerm, pidOf: (process: AnyProcess) => PidTerm): Term {
  if (isProcess(term)) return pidOf(term.handle);
  if (isRemote(term)) return term.process.pid;
  switch (term.kind) {
    case "tuple":
      return { kind: "tuple", items: term.items.map((item) => forWire(item, pidOf)) };
    case "list": {
      const items = term.items.map((item) => forWire(item, pidOf));
      return term.tail === undefined ? { kind: "list", items } : { kind: "list", items, tail: forWire(term.tail, pidOf) };
    }
    case "map":
      return { kind: "map", pairs: term.pairs.map(([key, value]) => [forWire(key, pidOf), forWire(value, pidOf)]) };
    case "atom":
    case "int":
    case "float":
    case "binary":
    case "string":
    case "pid":
    case "ref":
      return term;
  }
}

/** What a pid means to the caller of a proxy. */
export interface Readers {
  /** A pid of this runtime's own node: the process it names, or null when nobody holds that id. */
  local(pid: PidTerm): AnyProcess | null;
  /** A pid of the node the term came from: how to send back to it. */
  remote(pid: PidTerm): ErlangProcess;
}

/** The same term with every pid replaced by the process it names, whichever side of the wire that is. */
export function fromWire(term: Term, readers: Readers): VisibleTerm {
  switch (term.kind) {
    case "pid": {
      const mine = readers.local(term);
      return mine === null ? remoteTerm(readers.remote(term)) : processTerm(mine);
    }
    case "tuple":
      return { kind: "tuple", items: term.items.map((item) => fromWire(item, readers)) };
    case "list": {
      const items = term.items.map((item) => fromWire(item, readers));
      return term.tail === undefined ? { kind: "list", items } : { kind: "list", items, tail: fromWire(term.tail, readers) };
    }
    case "map":
      return {
        kind: "map",
        pairs: term.pairs.map(([key, value]) => [fromWire(key, readers), fromWire(value, readers)]),
      };
    case "atom":
    case "int":
    case "float":
    case "binary":
    case "string":
    case "ref":
      return term;
  }
}

/** A term as one line, with a process named as what it is rather than as an address. */
export function show(term: VisibleTerm): string {
  if (term.kind === "process") return `#process<${term.handle.pname}>`;
  if (term.kind === "remote") return `#remote<${describe(term.process)}>`;
  switch (term.kind) {
    case "tuple":
      return `{${term.items.map(show).join(", ")}}`;
    case "list":
      return `[${term.items.map(show).join(", ")}${term.tail === undefined ? "" : ` | ${show(term.tail)}`}]`;
    case "map":
      return `#{${term.pairs.map(([key, value]) => `${show(key)} => ${show(value)}`).join(", ")}}`;
    default:
      return render(term);
  }
}

/** What a node is asked to start: one module and function, and the arguments it is called with. */
export interface Start {
  readonly module: string;
  readonly function: string;
  /** The function's parameters. A process of this side may be one: it crosses as its pid. */
  readonly args: readonly VisibleTerm[];
}

/** `ETF` as this side composes it: a value to write, made a term on the way out. */
export interface ErlangValue {
  type: "ETF";
  value: Value;
}

/** What a handle takes: the two messages a served process is handed, in the other direction. */
export type ErlangSend = ErlangValue | EtfTerm;

/**
 * A process on another node, by the pid it has.
 *
 * A pid is what a term carries and what an exit or a link names, so every verb here writes one. A pid is also what an
 * actor may stand on: `send` takes the message that actor is given, and `sendRaw` the term it becomes.
 */
export interface ErlangProcess extends RemoteProcessRef<ErlangSend, never, VisibleTerm> {
  readonly pid: PidTerm;
  /** A watch on it: settles with the reason it ended and never rejects. Nothing is owed the other way. */
  monitor(): Promise<Watch>;
  /** Ends it with `kill`. The wire wants a sender, and this side mints one. */
  kill(): Promise<void>;
  /** Links a process of this side to this one: whichever ends first takes the other with it. */
  link(process: AnyProcess): Promise<void>;
  /** The reason it ended: `monitor().ended`. */
  wait(): Promise<VisibleTerm>;
}

/**
 * A process on another node, by the name its node registered.
 *
 * A name is written into `{6}` and `{19}` as it stands, and the node holding it resolves it when the message lands. It has
 * no pid, so nothing here exits it or links it. `{6}` carries the process sending it, so a handle for a name is made with
 * the one that sends.
 */
export interface ErlangNamedProcess extends RemoteProcessRef<ErlangSend, never, VisibleTerm> {
  /** The node that holds the name. */
  readonly ref: NodeRef;
  readonly name: string;
  /** A watch on the name. `{19}` may carry a name, and the answer names the pid it resolved to. */
  monitor(): Promise<Watch>;
}

/** Whether a value is a process of another node, by the pid it carries. */
export function isErlangProcess(value: unknown): value is ErlangProcess {
  return typeof value === "object" && value !== null && "pid" in value;
}

/** Whether a value is a process of another node that its node knows by name. */
export function isNamedProcess(value: unknown): value is ErlangNamedProcess {
  return typeof value === "object" && value !== null && "name" in value && "ref" in value;
}

/** A sender a term may name: a process of this side, or one over there. */
export type TermSender = AnyProcess | ErlangProcess;

/** The pid a `{6}` writes as its sender: one over there is relayed as it stands, a process of this side is minted. */
export function senderPidOf(from: TermSender, pidOf: (process: AnyProcess) => PidTerm): PidTerm {
  return "pname" in from ? pidOf(from) : from.pid;
}

/** What both handles answer the same way: no term arrives through a handle, and nothing here hears it end. */
const unmoved = {
  state: null,
  /** What comes in is routed by the node, so a subscription here is answered and never called. */
  subscribe: () => () => undefined,
  isConnected: (): boolean => true,
  hasEnded: (): boolean => false,
};

/** A process of another node, by the pid it has. */
export function processAt(pid: PidTerm, node: ErlangNode): ErlangProcess {
  const watch = (): Promise<Watch> => node.watch(pid);
  const sendRaw = (body: VisibleTerm): Promise<void> => node.send(pid, forWire(body, (handle) => node.pidOf(handle)));
  const kill = async (): Promise<void> => {
    await node.kill(pid);
  };
  const handle: ErlangProcess = {
    ...unmoved,
    pid,
    async send(asked) {
      // A value becomes a term on the way out; a term is written as it stands.
      if (asked.type === "ETF") await node.send(pid, toTerm(asked.value, (process) => node.pidOf(process)));
      else await sendRaw(asked.body);
    },
    sendRaw,
    monitor: watch,
    kill,
    /** A STOP ends it there: `{3}` is the one verb this node has for that, and it is a kill. */
    stop: kill,
    async link(process) {
      await node.link(node.pidOf(process), pid);
    },
    async wait() {
      return fromWire(await (await watch()).ended, {
        local: (found) => node.processOf(found),
        remote: (found) => processAt(found, node),
      });
    },
  };
  return handle;
}

/** A process of another node, by the name its node registered; `from` is the process a `{6}` says sent it. */
export function processNamed(ref: NodeRef, name: string, node: ErlangNode, from: TermSender): ErlangNamedProcess {
  const sendRaw = (body: VisibleTerm): Promise<void> =>
    node.sendReg(name, ref, forWire(body, (handle) => node.pidOf(handle)), from);
  const handle: ErlangNamedProcess = {
    ...unmoved,
    ref,
    name,
    async send(asked) {
      if (asked.type === "ETF") await node.sendReg(name, ref, toTerm(asked.value, (p) => node.pidOf(p)), from);
      else await sendRaw(asked.body);
    },
    sendRaw,
    monitor: () => node.watchName(ref, name),
    // A name is resolved by the node holding it: this side never has the pid `{3}` needs.
    stop: async () => {
      throw new Error(`a name is not ended from here: ${name} is held by ${ref.host}, and this side has no pid for it`);
    },
  };
  return handle;
}

/** An address as one line, for a message that names one. */
function describe(where: ErlangProcess | ErlangNamedProcess): string {
  return isErlangProcess(where) ? `${where.pid.node}.${where.pid.id}` : `${where.name}@${where.ref.host}`;
}
