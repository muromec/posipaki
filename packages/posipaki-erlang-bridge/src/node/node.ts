// ── a node: what it serves, and the nodes it connects to ────────────────────
//
// One module, both directions. Another node connects to the processes served at this node: a listener, the registration
// that makes it findable in a mapper, and a table from a name and a pid to a process. This node connects to another: a
// connection per node, the pids it answers at, the watches it sets and the starts it asks for.
//
// It is not a process. Nothing waits in a mailbox for a frame — a connection is read where its frames arrive — and a
// served process is an ordinary actor: it hears one term as an in-message, `{from, body}`, and answers with one
// out-message, `{to, body}`.
//
// The tables are the whole of the routing: a name a node sends to, and a pid this node minted for a process. A pid for a
// process it does not serve names nobody here, however well this node knows it.

import type { AnyProcess, Message, SenderInfo } from "posipaki";
import type { Channel } from "posipaki/port";
import { socketChannel } from "posipaki/port/node";

import {
  nodeName,
  refFromName,
  refOf,
  type NodeRef,
  type PidTerm,
  type ProcessHandle,
  type Watch,
} from "./refs.ts";
import { open, type Connection } from "../connection/connection.ts";
import type { Control } from "../connection/control.ts";
import {
  epmdPort,
  epmdRegister,
  mapperAnswers,
  MapperPortTaken,
  serveEpmd,
  type Mapper,
  type Registration,
} from "../epmd/epmd.ts";
import { DEFAULT_TIMEOUT_MS, type Peer } from "../connection/handshake.ts";
import { listen, type Listener } from "../connection/listen.ts";
import type { WireMessage } from "../connection/messages.ts";
import {
  fromWire,
  forWire,
  processAt,
  senderPidOf,
  type ErlangProcess,
  type Start,
  type TermSender,
  type VisibleTerm,
} from "../process/processes.ts";
import { atom, binary, integer, isTerm, list, reference, render, tuple, type Term } from "../etf/terms.ts";
import { toValue, type Value } from "../etf/values.ts";
import { withTimeout } from "../timeout.ts";

/**
 * A term, either direction.
 *
 * It carries no address and no sender: what a term says about where its answer goes is in the term, and a process that
 * wants to answer holds a handle to the one it answers.
 */
export interface EtfTerm {
  type: "ETF_RAW";
  body: VisibleTerm;
}

/** What a process registered `raw: true` is handed: the term, as it arrived. */
export interface EtfValue {
  type: "ETF";
  /** The term as a value: a binary is `Uint8Array`, a string is a string, an atom is a symbol, a tuple is an array. */
  value: Value;
  /** The same term, as the term it was: what `sendRaw` takes and what a handler reads when it needs the shape. */
  raw: VisibleTerm;
}

/** Whether a message is a term. */
export function isEtfTerm(message: unknown): message is EtfTerm {
  return typeof message === "object" && message !== null && Reflect.get(message, "type") === "ETF_RAW";
}

/** Whether a message is a value. */
export function isEtfValue(message: unknown): message is EtfValue {
  return typeof message === "object" && message !== null && Reflect.get(message, "type") === "ETF";
}

/** A watch another node set on a process of this node, until the process ends or the node cancels it. */
interface PeerWatch {
  /** The address the node used: a pid, or a name. The answer carries this, not the pid it resolved to. */
  readonly asked: Term;
  /** The pid that asked, which is where the answer goes. */
  readonly watcher: Term;
  /** The reference the node minted for this watch, echoed back unchanged. */
  readonly ref: Term;
  readonly process: AnyProcess;
  /** The connection the watch came in on: the answer goes back the way it was asked for. */
  readonly messages: Channel<WireMessage>;
}


/** The port of the mapper on every host this protocol talks to. */
const EPMD_PORT = 4369;

export interface NodeOptions {
  /** The name this node answers to on the wire, `name@host`: what every pid it mints carries. */
  readonly name: string;
  /** The cookie a handshake proves, both ways. */
  readonly cookie: string;
  /**
   * What this runtime does about the mapper on this host.
   *
   * `start: "never"` (the default) requires a mapper that already answers, which is a host with a real epmd on it.
   * `"auto"` serves one when none does, which is what a host running only this runtime needs. `port` is the mapper's,
   * 4369 unless a caller names another.
   */
  readonly epmd?: { readonly port?: number; readonly start?: "auto" | "never" };
  /** The incarnation every pid this node mints carries, so two runs of one name are told apart. Default: 32 bits drawn. */
  readonly creation?: number;
  /** The flags this node offers in a handshake. Default: the mandatory set. */
  readonly flags?: readonly [high: number, low: number];
  /**
   * Whether this node's name is put in the mapper. Default true.
   *
   * `false` runs a node nobody can look up, for a caller that names its port itself. Erlang's `-hidden` still registers
   * the node: it keeps it out of the mesh, which is a different fact.
   */
  readonly register?: boolean;
  /** The port to listen on. Default 0: the OS picks one, and the handle answers it. */
  readonly port?: number;
  /** The interface to bind. Default `0.0.0.0`: a node bound to loopback can be connected to from this host only. */
  readonly host?: string;
  /** How long a handshake may take on a connection this node opens. Default 10 s. */
  readonly connectMs?: number;
}

/** How an RPC to another node is answered, and how long it may take. */
export interface RpcOptions {
  /** Default 10 s: a node without the `rpc` application holds no `rex`, and erts drops what is sent to it. */
  readonly timeoutMs?: number;
}

/** The incarnation a node draws when nobody dictates one: 32 bits, so two runs of the same name disagree. */
function drawCreation(): number {
  return Math.floor(Math.random() * 0x1_0000_0000);
}

/** An actor definition another node may start here: what it is given is the terms the spawn request carried. */
export interface SpawnExport {
  spawn(args: readonly VisibleTerm[]): Promise<AnyProcess>;
}
/** A node this side runs: what it answers to, where it listens, and the processes it serves. */
export interface ErlangNode {
  /** The name it answers to, `name@host`. */
  readonly name: string;
  /** The incarnation every pid this node mints carries: a pid from another one names nobody here. */
  readonly creation: number;
  /** Links a process this node serves to one on another node: whichever ends first takes the other with it. */
  link(from: PidTerm, to: PidTerm): Promise<void>;
  /** Ends a link this side set. The node is told, and neither end is owed anything after it. */
  unlink(from: PidTerm, to: PidTerm): Promise<void>;
  readonly port: number;
  /** Registers a process under a name: what another node addresses it by. A name already held is refused. */
  registerProcess(name: string, process: AnyProcess, options?: { raw?: boolean }): void;
  /**
   * Exports an actor definition under `module:function/arity`, for another node that asks this node to start it.
   *
   * What the request carried is what the definition is given: the terms, in order, as its args.
   */
  exportSpawn(name: string, definition: SpawnExport, options?: { raw?: boolean }): void;
  /** The pids this node serves, in the order they were minted. */
  pids(): PidTerm[];
  /** The names this node serves. */
  names(): string[];
  /** The pid a name is served at, or null when nothing holds it here. */
  pidOfName(name: string): PidTerm | null;
  /** Serves the processes on a connection whose frames nobody else reads — one this side opened. */
  attach(messages: Channel<WireMessage>): void;
  /** The channel to one node, opened on first use and shared by everything that addresses it. */
  channel(ref: NodeRef): Promise<Channel<WireMessage>>;
  /** One term to a process of another node. `{2, '', To}` carries no sender. */
  send(pid: PidTerm, body: Term): Promise<void>;
  /** One term to a registered name. `{6, From, '', Name}` carries the sender, so one is needed. */
  sendReg(name: string, ref: NodeRef, body: Term, from: TermSender): Promise<void>;
  /** Watches a process of another node: what settles with the reason it ended. */
  watch(pid: PidTerm): Promise<Watch>;
  /** The same watch, where the other node knows the process by a registered name. */
  watchName(ref: NodeRef, name: string): Promise<Watch>;
  /** Ends a process of another node with `kill`. `{3, From, To, kill}` carries a sender, and this node mints one. */
  kill(pid: PidTerm): Promise<void>;
  /** Asks a node to start `module:function(args)` and answers a handle to the process. */
  spawn(ref: NodeRef, call: Start): Promise<ErlangProcess>;
  /** Asks a node to run `module:function(args)` and answers what it answered: an RPC over the node's own server. */
  rpc(ref: NodeRef, call: Start, options?: RpcOptions): Promise<VisibleTerm>;
  /**
   * The pid this node answers at for a process: minted once for its lifetime, and served by the same call.
   *
   * Serving it is what makes the address mean something: a pid this node wrote for a process nothing routes to would
   * promise more than it keeps.
   */
  pidOf(process: AnyProcess): PidTerm;
  /**
   * Where a node listens.
   *
   * The default asks the mapper at `ref.host`; a runtime that finds nodes another way replaces this one function.
   */
  locate(ref: NodeRef): Promise<number>;
  /** The process a pid names here, or null for a pid this node does not serve. */
  processOf(pid: PidTerm): AnyProcess | null;
  close(): Promise<void>;
}

/** Starts a node: it listens, registers its name where it is told, serves what it is given, and connects to the rest. */
export async function startNode(launch: NodeOptions): Promise<ErlangNode> {
  // One node per name: two of them would mint the same pids and answer for each other's processes.
  if (running.has(launch.name)) throw new Error(`the node ${launch.name} is already running`);

  const cookie = launch.cookie;
  const creation = launch.creation ?? drawCreation();
  const flags = launch.flags;
  const connectMs = launch.connectMs;
  const register = launch.register ?? true;

  const byName = new Map<string, AnyProcess>();
  const byId = new Map<symbol, AnyProcess>();
  /** How to stop reading each connection's frames. */
  const reading = new Map<Channel<WireMessage>, () => void>();
  /** The node at the other end of each connection, by the connection: what a term's sender is when the term names none. */
  const nodeOf = new Map<Channel<WireMessage>, string>();

  /** The nodes each of this node's processes is linked to, by the process's own id. */
  const linked = new Map<symbol, Set<PidTerm>>();
  /** Records a link another node made to a process at this one, or one this node made to a process there. */
  const linkTo = (process: AnyProcess, remote: PidTerm): void => {
    const known = linked.get(process.id) ?? new Set<PidTerm>();
    known.add(remote);
    linked.set(process.id, known);
  };

  /** Forgets one link. Both ends are told when one of them ends, so a link ends once. */
  const unlinkFrom = (process: AnyProcess, remote: PidTerm): void => {
    linked.get(process.id)?.delete(remote);
  };

  /** Sends a control message about a process of this node to the node that holds `pid`. */
  const controlTo = async (pid: PidTerm, said: Control): Promise<void> => {
    const messages = await channel(refOf(pid));
    await messages.send({ kind: "message", control: said, payload: null });
  };

  /** The pid this node answers at for a process it serves. */
  const pidFor = (process: AnyProcess): PidTerm => pidOf(process);

  /** Watches another node set, by the octets of the ref it minted: one table, walked when a process ends. */
  const watches = new Map<string, PeerWatch>();
  /** The answers on their way out: `close` lets them finish before the connections they go over are let go. */
  const sending = new Set<Promise<void>>();

  /** The process a pid names, when this node serves it. A pid of a process it does not serve names nobody here. */
  const byPid = (address: Term): AnyProcess | null => {
    if (address.kind !== "pid") return null;
    const holder = holderOf(address);
    return holder === null ? null : (byId.get(holder.id) ?? null);
  };

  /** One answer to a watch, addressed as the node asked it: what it watched, the pid that asked, and the ref. */
  const answerWatch = (messages: Channel<WireMessage>, asked: Term, watcher: Term, ref: Term, reason: Term): void => {
    const sent = messages
      .send({
        kind: "message",
        control: { kind: "monitorExit", from: asked, to: watcher, ref, reason },
        payload: null,
      })
      .catch((error: unknown) => {
        // The wire went first: the node is not there to be told, and a second complaint about it is noise.
        console.error(
          `erlang-node: ${launch.name} could not say why a process ended: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    sending.add(sent);
    void sent.finally(() => sending.delete(sent));
  };

  /**
   * The names this node answers itself, before any process is looked up: `net_kernel`, which is how a stock node asks
   * to be let in. A watch on one is kept and never fired, because there is nothing here that ends; a question to one is
   * answered by the node.
   */
  const selfServed = new Set(["net_kernel"]);

  /** Records a watch another node set, or answers `noproc` when the address names nobody here. */
  const startWatch = (messages: Channel<WireMessage>, from: Term, to: Term, ref: Term): void => {
    if (ref.kind !== "ref" || from.kind !== "pid") {
      console.error(`erlang-node: ${launch.name} was asked to watch without a ref to answer by: ${render(ref)}`);
      return;
    }
    // A name this node answers itself is there as long as the node is: the watch is kept, and nothing ends it.
    if (to.kind === "atom" && selfServed.has(to.name)) return;
    const process = to.kind === "atom" ? (byName.get(to.name) ?? null) : byPid(to);
    if (process === null) {
      // An address nobody answers is a watch that ends at once: erts says `noproc` rather than leaving it open.
      answerWatch(messages, to, from, ref, atom("noproc"));
      return;
    }
    watches.set(ref.bytes.toString("hex"), { asked: to, watcher: from, ref, process, messages });
  };

  /** Forgets a watch the node cancelled. Its ref is the whole of the key, so nothing else has to be named. */
  const stopWatch = (ref: Term): void => {
    if (ref.kind === "ref") watches.delete(ref.bytes.toString("hex"));
  };

  /** Tells every node watching `process`, in the words the wire uses for it, that the process is over. */
  const answerEnded = (process: AnyProcess, reason: Term): void => {
    for (const [key, watch] of watches) {
      if (watch.process !== process) continue;
      watches.delete(key);
      answerWatch(watch.messages, watch.asked, watch.watcher, watch.ref, reason);
    }
  };
  /** Says why a process of this node is over: to every watch it had, and down every link it was part of. */
  const ended = (process: AnyProcess, reason: Term): void => {
    answerEnded(process, reason);
    for (const peer of linked.get(process.id) ?? []) {
      void controlTo(peer, { kind: "exit", from: pidFor(process), to: peer, reason }).catch(() => undefined);
    }
    linked.delete(process.id);
  };

  /**
   * A stock node asking to be let in: `net_kernel`'s own question, asked of the name this node answers itself.
   *
   * The call is `{'$gen_call', {From, Tag}, {is_auth, Node}}` and the answer is `{Tag, yes}` at `From`, with the tag sent
   * back exactly as it arrived — `[alias | Ref]` when the caller minted an alias for its reply. The caller puts a node it
   * gets no answer from out of its table at once, so a name this node leaves unanswered is a node `net_adm:ping` calls
   * `pang` about after a handshake that worked.
   */
  const answerNetKernel = (from: Term, payload: Term, messages: Channel<WireMessage>): void => {
    const call = payload.kind === "tuple" ? payload.items : [];
    const asked = call[2];
    const authorised =
      call[0]?.kind === "atom" &&
      call[0].name === "$gen_call" &&
      asked?.kind === "tuple" &&
      asked.items[0]?.kind === "atom" &&
      asked.items[0].name === "is_auth";
    if (!authorised) {
      console.error(`erlang-node: ${launch.name} was asked ${render(payload)} of net_kernel, and answers only is_auth`);
      return;
    }
    const tag = call[1]?.kind === "tuple" ? call[1].items[1] : undefined;
    if (tag === undefined) {
      console.error(`erlang-node: ${launch.name} was asked ${render(payload)}, which names no tag to answer with`);
      return;
    }
    void messages.send({ kind: "message", control: { kind: "send", to: from }, payload: tuple(tag, atom("yes")) });
  };

  /** What another node says, read on the connection it said it on: a message goes to the process it names, a watch is kept. */
  const deliveredOn = (messages: Channel<WireMessage>) => (said: WireMessage): void => {
    if (said.kind !== "message") return;
    const control = said.control;
    if (control.kind === "monitor") {
      startWatch(messages, control.from, control.to, control.ref);
      return;
    }
    if (control.kind === "demonitor") {
      stopWatch(control.ref);
      return;
    }
    if (control.kind === "link") {
      const process = byPid(control.to);
      if (process !== null && control.from.kind === "pid") linkTo(process, control.from);
      return;
    }
    if (control.kind === "unlink") {
      const process = byPid(control.to);
      if (process !== null && control.from.kind === "pid") unlinkFrom(process, control.from);
      return;
    }
    if (control.kind === "exit") {
      // A link ends both ends. A normal exit ends nothing, which is what makes a link survivable.
      if (control.reason.kind === "atom" && control.reason.name === "normal") return;
      const process = byPid(control.to);
      if (process === null) {
        console.error(`erlang-node: ${launch.name} was told a linked process ended, and serves no ${render(control.to)}`);
        return;
      }
      void process.stop();
      return;
    }
    if (control.kind === "spawn") {
      // A start another node asked for: the definition is this node's to find, and the answer is a pid it serves or the word.
      void answerStart(messages, control, said.payload).catch((failure: unknown) => {
        console.error(`erlang-node: ${launch.name} could not answer a start: ${failure instanceof Error ? failure.message : String(failure)}`);
      });
      return;
    }
    if (control.kind !== "send" && control.kind !== "regSend") return;

    // A name this node answers itself: `net_kernel` lets a node in, and no process here receives it.
    if (control.kind === "regSend" && selfServed.has(control.to)) {
      answerNetKernel(control.from, said.payload ?? atom(""), messages);
      return;
    }
    const process = control.kind === "regSend" ? (byName.get(control.to) ?? null) : byPid(control.to);
    if (process === null) {
      // A pid minted for a question is served by nothing: the RPC answer is read here, not delivered to a process.
      const waiter = control.kind === "send" && control.to.kind === "pid" ? asking.get(control.to.id) : undefined;
      if (waiter !== undefined && control.kind === "send" && control.to.kind === "pid") {
        asking.delete(control.to.id);
        waiter.settle(said.payload ?? atom(""));
        return;
      }
      // erts drops a message for a name nobody answers without a word. This side says it once and keeps the
      // connection: another node's bookkeeping is not a reason to fail a wire.
      console.error(`erlang-node: ${launch.name} was addressed ${described(control)}, which serves nobody here`);
      return;
    }
    const term: VisibleTerm = fromWire(said.payload ?? atom(""), {
      local: (pid) => servedBy(pid),
      remote: (pid) => processAt(pid, made),
    });
    // `raw: true` is handed the term; everyone else the value it is, with the term beside it for what a value cannot
    // say — a ref, a list where an array would be a tuple.
    const asked = rawOnly.has(process.id)
      ? ({ type: "ETF_RAW", body: term } satisfies EtfTerm)
      : ({ type: "ETF", value: toValue(term), raw: term } satisfies EtfValue);
    // Which node it came from: the one sender fact both kinds of send have between them.
    const from = nodeOf.get(messages);
    void process.send(asked, from === undefined ? undefined : { fromName: from, fromId: Symbol.for(from) });
  };

  const attach = (messages: Channel<WireMessage>): void => {
    if (reading.has(messages)) return;
    reading.set(messages, messages.onFrame(deliveredOn(messages)));
    messages.onClose(() => {
      reading.delete(messages);
      nodeOf.delete(messages);
      // Nothing is owed to a watcher that is no longer there: a watch goes with the wire it came in on.
      for (const [key, watch] of watches) {
        if (watch.messages === messages) watches.delete(key);
      }
    });
  };

  /** Drops the names and the address a process held: it is gone, so nothing may resolve it to it. */
  const forget = (process: AnyProcess): void => {
    for (const [name, served] of byName) {
      if (served.id === process.id) byName.delete(name);
    }
    byId.delete(process.id);
    rawOnly.delete(process.id);
  };

  /** Puts a process in the pid table: what a `{2}` to its address resolves against. Idempotent. */
  const serve = (process: AnyProcess): void => {
    if (byId.has(process.id)) return;
    byId.set(process.id, process);
    // A process ends twice: the tables let go of it, and the promise says why. A crash leaves its error on that promise
    // and nowhere else, so the watch is answered from there — after the name is gone, which the answer does not need: it
    // carries the address the node asked with.
    void process.wait().then(
      () => {
        forget(process);
        ended(process, reasonOf(process.exitReason));
      },
      (failure: unknown) => {
        forget(process);
        ended(process, reasonOf(failure));
      },
    );
  };
  /** Registers a process under a name: what a `{6}` resolves against. A name already held by another is refused. */
  const registerProcess = (name: string, process: AnyProcess, options: { raw?: boolean } = {}): void => {
    const known = byName.get(name);
    if (known !== undefined && known.id !== process.id) {
      throw new Error(`${launch.name} already serves ${name} with ${known.pname}`);
    }
    byName.set(name, process);
    if (options.raw === true) rawOnly.add(process.id);
    pidOf(process);
  };

  /** The actor definitions another node may ask this node to start, by `module:function/arity`. */
  const factories = new Map<string, { definition: SpawnExport; raw: boolean }>();
  /** The processes handed the term itself: everyone else is handed the value and the raw term beside it. */
  const rawOnly = new Set<symbol>();
  /** Exports a definition under the name a spawn request composes from its module, function and arity. */
  const exportSpawn = (
    name: string,
    definition: SpawnExport,
    options: { raw?: boolean } = {},
  ): void => {
    if (!/^[a-zA-Z_][\w.]*:[a-zA-Z_]\w*\/\d+$/.test(name)) {
      throw new Error(`${name} is not a spawn name: a definition is exported as module:function/arity`);
    }
    factories.set(name, { definition, raw: options.raw === true });
  };
  /** The pids this node serves, in the order they were minted. */
  const servedPids = (): PidTerm[] => [...pids.values()];
  /** The names this node serves. */
  const servedNames = (): string[] => [...byName.keys()];
  /** The pid a name is served at, or null when nothing holds it here. */
  const pidOfName = (name: string): PidTerm | null => {
    const process = byName.get(name);
    return process === undefined ? null : pidOf(process);
  };

  /** Starts what another node asked for: the pid it got, or the word it was refused with, as the request asked to be told. */
  const answerStart = async (
    messages: Channel<WireMessage>,
    asked: Extract<Control, { kind: "spawn" }>,
    payload: Term | null,
  ): Promise<void> => {
    const options = startOptionsOf(asked.options);
    const reply = (answer: Term): Promise<void> =>
      messages.send({
        kind: "message",
        control: { kind: "spawnReply", ref: asked.ref, to: asked.from, flags: integer(0), answer },
        payload: null,
      });
    // `{reply, error_only}` is what erpc asks for: a start that worked says nothing, and the caller reads its answer
    // from the monitor it asked for below.
    const refuse = async (answer: Term): Promise<void> => {
      if (options.reply !== "never") await reply(answer);
    };
    const call = spawnNameOf(asked.call);
    if (call === null) {
      await refuse(tuple(atom("error"), atom("badarg")));
      return;
    }
    const exported = factories.get(`${call.module}:${call.function}/${call.arity}`);
    if (exported === undefined) {
      // What erts says when `apply` meets nothing: the module, the function and the arity it looked for.
      await refuse(
        tuple(atom("error"), tuple(atom("undef"), tuple(atom(call.module), atom(call.function), integer(call.arity)))),
      );
      return;
    }
    // What the request carried is what the definition is given: a pid of this node as the process it serves, a pid of
    // another node as a handle to send to.
    const args = (payload?.kind === "list" ? payload.items : []).map((arg) =>
      fromWire(arg, { local: (pid) => servedBy(pid), remote: (pid) => processAt(pid, made) }),
    );
    let started: AnyProcess;
    try {
      started = await exported.definition.spawn(args);
      if (exported.raw) rawOnly.add(started.id);
    } catch (failure) {
      await refuse(tuple(atom("error"), failureTerm(failure)));
      return;
    }
    const pid = pidOf(started);
    // A start that asks for a monitor reads the answer as `{'DOWN', Ref, process, Pid, Reason}` with the request's own
    // ref: it is a watch like any other, kept under the ref the caller minted.
    if (options.monitor && asked.ref.kind === "ref") {
      watches.set(asked.ref.bytes.toString("hex"), {
        asked: pid,
        watcher: asked.from,
        ref: asked.ref,
        process: started,
        messages,
      });
    }
    if (options.reply === "always") await reply(pid);
  };

  // ── connecting to another node ────────────────────────────────────────────
  //
  // A node of another runtime is named, never held: a reference turns into a connection the first time it is used, and
  // what this side remembers about another node is that table and nothing else.

  let locate = async (ref: NodeRef): Promise<number> =>
    epmdPort(await socketChannel({ host: ref.host, port: EPMD_PORT }), { host: ref.host, name: ref.node });

  /** The mapper this runtime started for its own host, when the policy said to: it is this process's to close. */
  let ownMapper: Mapper | null = null;

  /**
   * The registration that makes this node findable: the mapper at its host, started here when the policy allows it.
   *
   * A port already taken is read as another mapper answering at it. The bind is a race, and on a host where several
   * processes come and go, losing it is the normal case.
   */
  const joinMapper = async (ref: NodeRef, port: number): Promise<Registration> => {
    const mapperPort = launch.epmd?.port ?? EPMD_PORT;
    if (launch.epmd?.start === "auto" && !(await mapperAnswers(ref.host, mapperPort))) {
      try {
        ownMapper = await serveEpmd(mapperPort);
      } catch (error) {
        // Another process took the port between the probe and this bind: its mapper answers, so the registration goes
        // there instead of this node failing to start.
        if (!(error instanceof MapperPortTaken)) throw error;
      }
    }
    return epmdRegister({ host: ref.host, name: ref.node, port, mapperPort });
  };

  /** The connections to other nodes, by the name the wire knows a node by: opened on first use, then shared. */
  const connections = new Map<string, Promise<Connection>>();
  const dialled = new Set<Channel<WireMessage>>();


  /** The connection to one node, opened on first use and shared by everything that addresses it. */
  const connection = (ref: NodeRef): Promise<Connection> => {
    const key = nodeName(ref);
    const known = connections.get(key);
    if (known !== undefined) return known;
    if (key === launch.name) {
      return Promise.reject(new Error(`${key} is this side's own name: a pid on it is not sent over a wire`));
    }
    const made = (async () => {
      const port = await locate(ref);
      const opened = await open(port, {
        host: ref.host,
        node: ref.node,
        cookie,
        name: launch.name,
        creation,
        ...(flags === undefined ? {} : { flags }),
        ...(connectMs === undefined ? {} : { timeoutMs: connectMs }),
      });
      opened.messages.onFrame(readsAnswers);
      opened.messages.onClose(() => {
        connections.delete(key);
        settleOver(opened.messages, atom("noconnection"));
        startFailed(opened.messages, new Error("the connection went before the node answered"));
      });
      // A connection this side opened is read as this node too: another node answers on it, not on a second one.
      attach(opened.messages);
      nodeOf.set(opened.messages, opened.peer.name);
      dialled.add(opened.messages);
      return opened;
    })();
    const guarded = made.catch((error: unknown) => {
      connections.delete(key);
      throw error;
    });
    connections.set(key, guarded);
    return guarded;
  };

  /** The channel to one node, which is what everything above the wire takes. */
  const channel = async (ref: NodeRef): Promise<Channel<WireMessage>> => (await connection(ref)).messages;

  /** One term to a process of another node. `{2, '', To}` carries no sender, so a stale incarnation is all to refuse. */
  const sendTo = async (pid: PidTerm, payload: Term): Promise<void> => {
    const where = await connection(refOf(pid));
    if (where.peer.creation !== pid.creation) {
      throw new Error(
        `${pid.node} answers as incarnation ${where.peer.creation}, and this pid was minted by ${pid.creation}: ` +
          "the message is for a node that is not there any more",
      );
    }
    await where.messages.send({ kind: "message", control: { kind: "send", to: pid }, payload });
  };

  let nextId = 1;
  /** The pid each process answers at, by the symbol the framework gave it, and who each pid names. */
  const pids = new Map<symbol, PidTerm>();
  const owners = new Map<number, ProcessHandle>();

  /** Mints an address for a handle, remembered once: what a watcher or a sender of this side writes on the wire. */
  const addressFor = (handle: ProcessHandle): PidTerm => {
    const known = pids.get(handle.id);
    if (known !== undefined) return known;
    const minted: PidTerm = { kind: "pid", node: launch.name, id: nextId++, serial: 0, creation: creation };
    pids.set(handle.id, minted);
    owners.set(minted.id, handle);
    return minted;
  };

  /**
   * The pid this node answers at for a process: minted once, and the address another node that holds it sends to.
   *
   * Minting is the whole of it: a pid this node wrote for a process nothing can route a term to would promise more than
   * it keeps, so the same call is the one that serves the process.
   */
  const pidOf = (process: AnyProcess): PidTerm => {
    serve(process);
    return addressFor(process);
  };

  /** The process a pid of this node names, or null for a pid of another node or another incarnation. */
  const holderOf = (pid: PidTerm): ProcessHandle | null => {
    if (pid.node !== launch.name || pid.creation !== creation) return null;
    return owners.get(pid.id) ?? null;
  };

  /** The watches this side set, by the octets of the ref it minted, with the connection each went over. */
  const watching = new Map<string, { resolve: (reason: Term) => void; messages: Channel<WireMessage> }>();
  let nextRef = 1;

  /** The answers awaited from a node's RPC server, by the pid minted for the question and the connection it went over. */
  const asking = new Map<number, { settle: (answer: Term | null) => void; messages: Channel<WireMessage> }>();

  /** Settles every watch that went over a connection: another node that is gone answers nothing. */
  const settleOver = (messages: Channel<WireMessage>, reason: Term): void => {
    for (const [key, held] of watching) {
      if (held.messages !== messages) continue;
      watching.delete(key);
      held.resolve(reason);
    }
    // A question a gone node never answered: the caller is told, rather than left waiting on a connection that is over.
    for (const [id, held] of asking) {
      if (held.messages !== messages) continue;
      asking.delete(id);
      held.settle(null);
    }
  };

  /**
   * Watches a process on another node: `ended` settles with the reason it ended, and never rejects.
   *
   * The watcher is a pid of this side minted for the occasion — an answer is addressed to one, and this side is the only
   * reader of those addresses.
   */
  const watchOver = async (to: Term, ref: NodeRef): Promise<Watch> => {
    const where = await connection(ref);
    const watcher = addressFor({ pname: `watch:${nextRef}`, id: Symbol("watch") });
    const minted = reference(launch.name, creation, [nextRef, 0, 0, 0]);
    nextRef += 1;
    const key = minted.bytes.toString("hex");
    const ended = new Promise<Term>((resolve) => watching.set(key, { resolve, messages: where.messages }));
    await where.messages.send({
      kind: "message",
      control: { kind: "monitor", from: watcher, to, ref: minted },
      payload: null,
    });
    return {
      ended,
      cancel: () => {
        // A watch already answered is gone from the table, and the node is not owed a second word about it.
        if (!watching.delete(key)) return;
        void where.messages
          .send({ kind: "message", control: { kind: "demonitor", from: watcher, to, ref: minted }, payload: null })
          .catch(() => undefined);
      },
    };
  };

  /** Settles the watch a ref names: what another node answered on the connection the watch went over. */
  const answered = (ref: Term, reason: Term): void => {
    if (ref.kind !== "ref") return;
    const key = ref.bytes.toString("hex");
    const held = watching.get(key);
    if (held === undefined) return;
    watching.delete(key);
    held.resolve(reason);
  };


  /**
   * Asks a node to run `module:function(args)` and answers what it answered.
   *
   * It is `rex`, the RPC server the `rpc` application registers on every node: `{6, From, '', rex}` carrying
   * `{From, {call, Module, Function, Args}}`, answered to `From` as `{rex, From, Reply}`. An application asks for what it
   * needs through this — `erlang:whereis` among other things — rather than the node knowing any one of those questions.
   *
   * The address is served by nothing, so the answer is read off this table rather than delivered to a process.
   */
  const rpc = async (ref: NodeRef, call: Start, bounds: RpcOptions = {}): Promise<VisibleTerm> => {
    const where = await connection(ref);
    const asked = addressFor({ pname: `call:${nextRef}`, id: Symbol("call") });
    nextRef += 1;
    const answer = new Promise<Term | null>((settle) => asking.set(asked.id, { settle, messages: where.messages }));
    // `{call, Module, Function, Args, GroupLeader}`: the caller is the group leader, as `rpc:call` has it, so a call
    // that prints sends its io to this side, where an address with no process drops it.
    const request = tuple(
      atom("call"),
      atom(call.module),
      atom(call.function),
      forWire(list(...call.args), pidOf),
      asked,
    );
    try {
      await where.messages.send({
        kind: "message",
        control: { kind: "regSend", from: asked, to: "rex" },
        payload: tuple(asked, request),
      });
      // A node whose `rpc` application is not running holds no `rex`, and erts drops a message to a name nobody holds
      // without a word: without a bound, the caller would wait on an answer that is never coming.
      const said = await withTimeout(
        answer,
        bounds.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        `${ref.node}@${ref.host} did not answer an RPC: a node serves one only with the rpc application running`,
      );
      if (said === null) throw new Error(`the connection to ${ref.node}@${ref.host} went before it answered`);
      const replied =
        said.kind === "tuple" && said.items.length === 2 && said.items[0]?.kind === "atom" && said.items[0].name === "rex";
      if (!replied) throw new Error(`${ref.node}@${ref.host} answered ${render(said)}, and an RPC answers {rex, Reply}`);
      return fromWire(said.items[1] ?? atom(""), {
        local: (pid) => servedBy(pid),
        remote: (pid) => processAt(pid, made),
      });
    } finally {
      asking.delete(asked.id);
    }
  };

  /** The starts this side asked for, by the octets of the ref it minted: the answer carries that ref back. */
  const starting = new Map<
    string,
    { resolve: (pid: PidTerm) => void; reject: (why: Error) => void; messages: Channel<WireMessage> }
  >();

  /** The answer to a start: a pid for the process, or the word the node refused it with. */
  const answeredStart = (ref: Term, answer: Term): void => {
    if (ref.kind !== "ref") return;
    const key = ref.bytes.toString("hex");
    const held = starting.get(key);
    if (held === undefined) return;
    starting.delete(key);
    if (answer.kind === "pid") {
      held.resolve(answer);
      return;
    }
    held.reject(new Error(`the node refused to start a process: ${render(answer)}`));
  };

  /** A connection that went cannot answer: every start it carried is refused rather than left waiting. */
  const startFailed = (messages: Channel<WireMessage>, why: Error): void => {
    for (const [key, held] of starting) {
      if (held.messages !== messages) continue;
      starting.delete(key);
      held.reject(why);
    }
  };

  /**
   * Asks a node to start `module:function(args)` and answers a handle to the process it started.
   *
   * Erlang's own vocabulary: a module, a function and its arity in the control tuple, the arguments in the message after
   * it. What comes back names the ref this side minted, and carries the pid or the reason it was refused.
   */
  const startOn = async (ref: NodeRef, call: Start): Promise<ErlangProcess> => {
    const where = await connection(ref);
    const from = addressFor({ pname: `spawn:${nextRef}`, id: Symbol("spawn") });
    const minted = reference(launch.name, creation, [nextRef, 0, 0, 0]);
    nextRef += 1;
    const started = new Promise<PidTerm>((resolve, reject) => {
      starting.set(minted.bytes.toString("hex"), { resolve, reject, messages: where.messages });
    });
    await where.messages.send({
      kind: "message",
      control: {
        kind: "spawn",
        ref: minted,
        from,
        groupLeader: from,
        call: tuple(atom(call.module), atom(call.function), integer(call.args.length)),
        options: list(),
      },
      payload: forWire(list(...call.args), pidOf),
    });
    return processAt(await started, made);
  };

  /** The reader a connection of this side needs: an answer is read on the wire the question went out over. */
  const readsAnswers = (said: WireMessage): void => {
    if (said.kind !== "message") return;
    const control = said.control;
    if (control.kind === "monitorExit") {
      answered(control.ref, control.reason);
      return;
    }
    if (control.kind === "spawnReply") answeredStart(control.ref, control.answer);
  };

  /** The process this node serves that a pid of this node names: a pid of a process it does not serve names nobody. */
  const servedBy = (pid: PidTerm): AnyProcess | null => {
    const holder = holderOf(pid);
    return holder === null ? null : (byId.get(holder.id) ?? null);
  };

  /** One term to a name a node registered. `{6, From, '', Name}` carries a sender, so one is given. */
  const sendReg = async (name: string, ref: NodeRef, body: Term, from: TermSender): Promise<void> => {
    const messages = await channel(ref);
    await messages.send({
      kind: "message",
      control: { kind: "regSend", from: senderPidOf(from, pidOf), to: name },
      payload: forWire(body, pidOf),
    });
  };

  /** Ends a process of another node with `kill`. `{3, From, To, kill}` carries a sender, so this node mints one. */
  const killOn = async (pid: PidTerm): Promise<void> => {
    const from = addressFor({ pname: `exit:${nextRef}`, id: Symbol("exit") });
    nextRef += 1;
    await controlTo(pid, { kind: "exit", from, to: pid, reason: atom("kill") });
  };

  /** Links a process this node serves to one over there: whichever ends first takes the other with it. */
  const linkFrom = async (from: PidTerm, to: PidTerm): Promise<void> => {
    const process = byPid(from);
    if (process === null) throw new Error(`${launch.name} serves no ${render(from)}, so nothing here can be linked`);
    linkTo(process, to);
    await controlTo(to, { kind: "link", from: pidFor(process), to });
  };


  /** Says a connection another node opened is how a pid on that node is answered, so this side sends over it, not a second. */
  const adopt = (peer: Peer, messages: Channel<WireMessage>): void => {
    const ref = refOf({ kind: "pid", node: peer.name, id: 0, serial: 0, creation: peer.creation });
    connections.set(nodeName(ref), Promise.resolve({ messages, peer }));
    connections.set(peer.name, Promise.resolve({ messages, peer }));
    // A watch this side sets is answered on whichever wire it went over, an arrived connection included.
    messages.onFrame(readsAnswers);
    // A connection another node opened is the way to it until it ends: after that a pid on that node opens a new one.
    messages.onClose(() => {
      connections.delete(nodeName(ref));
      connections.delete(peer.name);
      settleOver(messages, atom("noconnection"));
      startFailed(messages, new Error("the connection went before the node answered"));
    });
  };

  /** Lets go of every connection this side dialled, and of the mapper it started, if there was one. */
  const closeConnections = async (): Promise<void> => {
    const all = [...dialled];
    dialled.clear();
    connections.clear();
    for (const messages of all) await messages.close("this side is done").catch(() => undefined);
    // A mapper this runtime started goes with it: the registrations were connections to it, and both end here.
    await ownMapper?.close().catch(() => undefined);
    ownMapper = null;
  };
  const listener: Listener = await listen(
    {
      name: launch.name,
      cookie,
      creation,
      ...(launch.host === undefined ? {} : { host: launch.host }),
      ...(launch.port === undefined ? {} : { port: launch.port }),
      ...(flags === undefined ? {} : { flags }),
    },
    {
      onConnection(peer, messages) {
        // A connection that arrived is how a pid on that node is answered: this side sends over this one rather than
        // opening a second, and this node reads what comes back.
        adopt(peer, messages);
        nodeOf.set(messages, peer.name);
        attach(messages);
      },
      onRefused(error) {
        console.error(`erlang-node: ${launch.name} refused a connection: ${error.message}`);
      },
    },
  );

  let registration: Registration | null = null;
  try {
    registration = register ? await joinMapper(refFromName(launch.name), listener.port) : null;
  } catch (error) {
    await listener.close();
    throw error;
  }

  const made: ErlangNode = {
    name: launch.name,
    creation,
    port: listener.port,
    // The answer may be replaced by whoever started this node: `locate` reads what is there when a connection is made.
    get locate() {
      return locate;
    },
    set locate(answer: (ref: NodeRef) => Promise<number>) {
      locate = answer;
    },
    registerProcess,
    exportSpawn,
    pids: servedPids,
    names: servedNames,
    pidOfName,
    attach,
    channel,
    send: sendTo,
    sendReg,
    watch: (pid: PidTerm) => watchOver(pid, refOf(pid)),
    watchName: (ref: NodeRef, name: string) => watchOver(atom(name), ref),
    spawn: startOn,
    rpc,
    pidOf,
    processOf: servedBy,
    kill: killOn,
    link: linkFrom,
    async unlink(from: PidTerm, to: PidTerm): Promise<void> {
      const process = byPid(from);
      if (process === null) return;
      unlinkFrom(process, to);
      await controlTo(to, { kind: "unlink", from: pidFor(process), to });
    },
    async close(): Promise<void> {
      // By name first: nothing new is started against a node that is going.
      running.delete(launch.name);
      await registration?.close();
      for (const stop of reading.values()) stop();
      reading.clear();
      byName.clear();
      byId.clear();
      watches.clear();
      // The answers already queued go out before the wire they go over: another node that watched a process reads why it
      // ended, and `noconnection` is a different fact.
      await Promise.allSettled(sending);
      // And then the connections, this side's and the ones another node opened: they end with the node.
      await closeConnections();
      await listener.close();
    },
  };
  // The name is taken only once the node is up: a start that failed leaves nothing behind to refuse the next one.
  running.add(launch.name);
  return made;
}


/** How an address reads in a refusal. */
function described(control: Control): string {
  if (control.kind === "regSend") return `the name ${control.to}`;
  if (control.kind !== "send" || control.to.kind !== "pid") return "an address this side does not read";
  return `the pid ${control.to.node}.${control.to.id}`;
}

/** The reason a process of this node is over: what it said, or `normal` for a process that said nothing. */
function reasonOf(end: unknown): Term {
  // A stop this runtime agreed to is not news: a watcher reads it as `normal`.
  if (end === undefined || end === "stopped") return atom("normal");
  if (isTerm(end)) return end;
  if (typeof end === "string") return binary(Buffer.from(end, "utf8"));
  return failureTerm(end);
}
/**
 * The failure a process died of, as another node reads it: `{error, Message}`.
 *
 * A term of its own, so another node can match it. The stack is not carried: what another node acts on is that this was a failure,
 * and a sentence is what this side has.
 */
function failureTerm(failure: unknown): Term {
  return tuple(atom("error"), binary(Buffer.from(failure instanceof Error ? failure.message : String(failure), "utf8")));
}

/** What a spawn request asks for besides the start: how it is answered, and whether the caller watches it. */
interface StartOptions {
  readonly reply: "always" | "error_only" | "never";
  readonly monitor: boolean;
}

/** The options a spawn request carries: `{reply, always | error_only | never}` and a monitor, which is how erpc reads. */
function startOptionsOf(options: Term): StartOptions {
  let reply: StartOptions["reply"] = "always";
  let monitor = false;
  for (const item of options.kind === "list" ? options.items : []) {
    if (item.kind === "atom" && item.name === "monitor") monitor = true;
    if (item.kind !== "tuple" || item.items.length !== 2) continue;
    const [word, value] = item.items;
    if (word?.kind !== "atom") continue;
    if (word.name === "monitor") monitor = true;
    if (word.name === "reply" && value?.kind === "atom" && (value.name === "always" || value.name === "error_only" || value.name === "never")) {
      reply = value.name;
    }
  }
  return { reply, monitor };
}

/** The name a spawn request addresses: its module, function and arity, or null when the request carries no such call. */
function spawnNameOf(call: Term): { module: string; function: string; arity: number } | null {
  if (call.kind !== "tuple") return null;
  const [module, fname, arity] = call.items;
  if (module?.kind !== "atom" || fname?.kind !== "atom" || arity?.kind !== "int") return null;
  return { module: module.name, function: fname.name, arity: arity.value };
}



/** The names of the nodes this runtime runs: one per name, since two would mint the same pids. */
const running = new Set<string>();
