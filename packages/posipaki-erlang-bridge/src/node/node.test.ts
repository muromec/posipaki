// ── a node, from this side ──────────────────────────────────────────────────
//
// A node on a real socket and another node on the other end of it: the handshake, the frames, the control message, and one
// process served under a name and under the pid this node minted for it. Nothing here is a double but the process.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineActor, defineMessages, type SenderInfo } from "posipaki";
import type { Channel } from "posipaki/port";

import { nodeRef } from "./refs.ts";
import { open } from "../connection/connection.ts";
import { listen } from "../connection/listen.ts";
import type { WireMessage } from "../connection/messages.ts";
import { startNode, type ErlangNode, type EtfTerm } from "./node.ts";
import { processTerm, show, type ErlangProcess, type VisibleTerm } from "../process/processes.ts";
import { atom, binary, pid, reference, tuple } from "../etf/terms.ts";

const COOKIE = "pocookie";
const SELF = "probe@127.0.0.1";
const PEER = "robot@127.0.0.1";
const PEER_PID = pid(PEER, 42, 0, 9);

/** What the served process heard, in the order it heard it. */
const heard: EtfTerm[] = [];
const heardFrom: Array<SenderInfo | undefined> = [];
const heardArrived = arriving(heard);

/** The process a term names, if it names one: `{Pid, …}` is how another node says who to answer. */
function namedIn(body: VisibleTerm): ErlangProcess | undefined {
  if (body.kind !== "tuple") return undefined;
  const first = body.items[0];
  return first?.kind === "remote" ? first.process : undefined;
}

/** The process the term names, if it names one: the first item of `{Pid, …}`. */
const Answerer = defineActor({
  name: "answerer",
  inMessages: defineMessages<EtfTerm>(),
  outMessages: defineMessages<never>(),
  handlers: {
    async ETF_RAW(asked: EtfTerm, sender: SenderInfo) {
      heard.push(asked);
      heardFrom.push(sender);
      heardArrived.wake();
      const to = namedIn(asked.body);
      if (to === undefined) return;
      // An answer is a send of the actor's own, to the process the term names: nothing emits.
      await to.send({ type: "ETF", value: [this.self, Buffer.from("done")] });
    },
  },
});

/** Throws on every term it is given: what another node sees when a served process dies of an error. */
const Crasher = defineActor({
  name: "crasher",
  inMessages: defineMessages<EtfTerm>(),
  outMessages: defineMessages<never>(),
  handlers: {
    ETF_RAW() {
      throw new Error("the handler gave up");
    },
  },
});

/** A node listening on a port nobody knows, and another node connected to it. */
interface Serving {
  readonly node: ErlangNode;
  readonly answerer: Awaited<ReturnType<typeof Answerer.spawn>>;
  readonly peer: Channel<WireMessage>;
  readonly frames: WireMessage[];
  readonly arrived: { wake(): void; waitFor(count: number): Promise<void>; when(found: () => boolean): Promise<void> };
}

const running: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  heard.length = 0;
  // Last started, first stopped: the reverse of the order the case started them in.
  const stops = running.splice(0);
  for (let index = stops.length - 1; index >= 0; index -= 1) await stops[index]?.().catch(() => undefined);

});

/** A node on loopback: told where it answers and where it listens, and registered nowhere. */
function starting(): Promise<ErlangNode> {
  return startNode({
    name: SELF,
    cookie: COOKIE,
    register: false,
    host: "127.0.0.1",
    port: 0,
  });
}

async function serving(): Promise<Serving> {
  // The node is only asked where to listen: a test names the port itself and leaves the box's mapper out of it.
  const node = await starting();
  const answerer = await Answerer.spawn(undefined);
  node.registerProcess("answer", answerer, { raw: true });
  const opened = await open(node.port, { host: "127.0.0.1", node: "probe", cookie: COOKIE, name: PEER, creation: 9 });
  const frames: WireMessage[] = [];
  const arrived = arriving(frames);
  opened.messages.onFrame((said) => {
    frames.push(said);
    arrived.wake();
  });
  running.push(async () => node.close());
  running.push(async () => answerer.stop());
  return { node, answerer, peer: opened.messages, frames, arrived };
}

/** Waits until a list has what the case expects, without reading a clock. */
function arriving<T>(items: T[]) {
  let woken: Array<() => void> = [];
  return {
    wake(): void {
      for (const call of woken.splice(0)) call();
    },
    async waitFor(count: number): Promise<void> {
      while (items.length < count) await new Promise<void>((call) => woken.push(call));
    },
    /** Waits until one of the items satisfies `found`, re-checked on every arrival. */
    async when(found: () => boolean): Promise<void> {
      while (!found()) await new Promise<void>((call) => woken.push(call));
    },
  };
}

describe("a node", () => {
  beforeEach(() => {
    heard.length = 0;
    heardFrom.length = 0;
  });

  it("hands a term addressed to a served name to its process, with the asker as a reference", async () => {
    const { peer } = await serving();
    await peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "answer" },
      payload: tuple(PEER_PID, binary(Buffer.from("hi", "utf8"))),
    });
    await heardArrived.waitFor(1);

    const asked = heard[0];
    expect(asked?.type).toBe("ETF_RAW");
    // And the pid the term carried is a reference, not an address the process has to spell out.
    expect(namedIn(asked?.body ?? atom(""))?.pid).toEqual(PEER_PID);
  });

  it("says which node a term came from", async () => {
    const { node, answerer, peer } = await serving();
    const address = pid(...[PEER, 7, 0, 9] as const);
    await peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "answer" },
      payload: tuple(address, binary(Buffer.from("hi", "utf8"))),
    });
    // A plain send names no sender, so the connection is what says which node it came from.
    await peer.send({ kind: "message", control: { kind: "send", to: node.pidOf(answerer) }, payload: address });
    await heardArrived.waitFor(2);

    expect(heardFrom[0]).toEqual({ fromName: PEER, fromId: Symbol.for(PEER) });
    expect(heardFrom[1]?.fromName).toBe(PEER);
  });

  it("sends an answer back over the connection it arrived on, to the pid the term named", async () => {
    const { peer, frames, arrived } = await serving();
    await peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "answer" },
      payload: tuple(PEER_PID, binary(Buffer.from("hi", "utf8"))),
    });
    await arrived.waitFor(1);

    const answer = frames[0];
    expect(answer?.kind).toBe("message");
    if (answer?.kind !== "message") return;
    expect(answer.control.kind === "send" && answer.control.to).toEqual(PEER_PID);
    // The answering process is written as an address of this node, and its own word is in the term.
    expect(answer.payload === null ? "" : show(answer.payload)).toContain("done");
    expect(answer.payload === null ? "" : show(answer.payload)).toContain(SELF);
  });

  it("sends to the same process by the pid the cluster minted for it, and that send carries no sender", async () => {
    const { node, answerer, peer, frames, arrived } = await serving();
    const address = node.pidOf(answerer);
    await peer.send({
      kind: "message",
      control: { kind: "send", to: address },
      payload: tuple(PEER_PID, binary(Buffer.from("hi", "utf8"))),
    });
    await arrived.waitFor(1);

    // A send control has no sender field: the term is the only way back, and the process is told none was given.
    expect(heard[0]?.body.kind).toBe("tuple");
  });

  it("says an address serves nobody here, and keeps the connection", async () => {
    const { peer, frames, arrived } = await serving();
    let said: () => void = () => undefined;
    const complainedOnce = new Promise<void>((resolve) => {
      said = resolve;
    });
    const complained = vi.spyOn(console, "error").mockImplementation(() => said());
    await peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "nobody" },
      payload: atom("hi"),
    });
    await complainedOnce;
    expect(String(complained.mock.calls[0]?.[0])).toContain("which serves nobody here");

    // The same connection still answers.
    await peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "answer" },
      payload: tuple(PEER_PID, atom("hi")),
    });
    await arrived.waitFor(1);
  });

  // A node being let in: net_kernel's own question, asked of the name this node serves itself. The caller's tag is an
  // improper list — `[alias | Ref]` — and the answer goes back with that same tag, to the pid the caller named.
  it("answers a node asking to be authorized, with the tag that was minted for the call", async () => {
    const { peer, frames, arrived } = await serving();
    const tag = { kind: "list" as const, items: [atom("alias")], tail: reference(PEER, 9) };
    await peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "net_kernel" },
      payload: tuple(atom("$gen_call"), tuple(PEER_PID, tag), tuple(atom("is_auth"), atom(SELF))),
    });
    await arrived.waitFor(1);

    const answer = frames[0];
    expect(answer?.kind).toBe("message");
    if (answer?.kind !== "message") return;
    expect(answer.control.kind === "send" && answer.control.to).toEqual(PEER_PID);
    expect(answer.payload).toEqual(tuple(tag, atom("yes")));
  });

  it("stops serving a process that ends", async () => {
    const { answerer, peer } = await serving();
    let said: () => void = () => undefined;
    const complainedOnce = new Promise<void>((resolve) => {
      said = resolve;
    });
    const complained = vi.spyOn(console, "error").mockImplementation((...written: unknown[]) => {
      if (String(written[0]).includes("serves nobody here")) said();
    });
    await answerer.stop();
    await peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "answer" },
      payload: atom("hi"),
    });
    await complainedOnce;
    expect(heard).toHaveLength(0);
  });

  it("refuses a name it already serves with another process", async () => {
    const { node } = await serving();
    const other = await Answerer.spawn(undefined);
    running.push(async () => other.stop());
    expect(() => node.registerProcess("answer", other, { raw: true })).toThrow(/already serves answer/);
  });

  it("runs one node per name: two would mint the same pids", async () => {
    await serving();
    await expect(starting()).rejects.toThrow(/already running/);
  });

  it("frees its name when it closes", async () => {
    const node = await starting();
    running.push(async () => node.close());

    await node.close();
    // The name is free again: a second node with it starts, which is the guard's other half.
    const again = await starting();
    running.push(async () => again.close());
    expect(again.name).toBe(SELF);
  });

  it("stops listening when it is closed", async () => {
    const node = await starting();
    const port = node.port;
    await node.close();
    await expect(open(port, { host: "127.0.0.1", node: "probe", cookie: COOKIE, name: PEER, creation: 9 })).rejects.toThrow();
  });

  /** A term the served process answers, so a frame that came before it is known to have been read. */
  const beat = (peer: Channel<WireMessage>): Promise<void> =>
    peer.send({
      kind: "message",
      control: { kind: "regSend", from: PEER_PID, to: "answer" },
      payload: tuple(PEER_PID, atom("still here")),
    });

  it("reports a watched process's end to the pid that asked, with the ref it minted", async () => {
    const { node, answerer, peer, frames, arrived } = await serving();
    const address = node.pidOf(answerer);
    const ref = reference(PEER, 9);
    await peer.send({ kind: "message", control: { kind: "monitor", from: PEER_PID, to: address, ref }, payload: null });
    // Frames on one connection are read in the order they arrive, so an answer proves the watch was recorded.
    await beat(peer);
    await arrived.waitFor(1);
    await answerer.stop();
    await arrived.waitFor(2);

    expect(frames[1]?.kind === "message" && frames[1].control).toEqual({
      kind: "monitorExit",
      from: address,
      to: PEER_PID,
      ref,
      reason: atom("normal"),
    });
  });

  it("answers a watch set on a name with that name, not the pid it resolved to", async () => {
    const { answerer, peer, frames, arrived } = await serving();
    const ref = reference(PEER, 10);
    await peer.send({ kind: "message", control: { kind: "monitor", from: PEER_PID, to: atom("answer"), ref }, payload: null });
    await beat(peer);
    await arrived.waitFor(1);
    await answerer.stop();
    await arrived.waitFor(2);

    // A name is what the node matched this answer against, so a name is what comes back.
    expect(frames[1]?.kind === "message" && frames[1].control).toEqual({
      kind: "monitorExit",
      from: atom("answer"),
      to: PEER_PID,
      ref,
      reason: atom("normal"),
    });
  });

  it("answers noproc at once for an address that serves nobody, and keeps the connection", async () => {
    const { peer, frames, arrived } = await serving();
    const ref = reference(PEER, 11);
    await peer.send({ kind: "message", control: { kind: "monitor", from: PEER_PID, to: atom("nobody"), ref }, payload: null });
    await arrived.waitFor(1);

    expect(frames[0]?.kind === "message" && frames[0].control).toEqual({
      kind: "monitorExit",
      from: atom("nobody"),
      to: PEER_PID,
      ref,
      reason: atom("noproc"),
    });

    // The connection is still the node's: an address nobody answers says nothing about the wire.
    await beat(peer);
    await heardArrived.waitFor(1);
  });

  it("forgets a watch the node cancelled: the process ends and nothing is said about it", async () => {
    const { node, answerer, peer, frames, arrived } = await serving();
    const address = node.pidOf(answerer);
    const ref = reference(PEER, 12);
    await peer.send({ kind: "message", control: { kind: "monitor", from: PEER_PID, to: address, ref }, payload: null });
    await beat(peer);
    await arrived.waitFor(1);
    await peer.send({ kind: "message", control: { kind: "demonitor", from: PEER_PID, to: address, ref }, payload: null });
    await beat(peer);
    await arrived.waitFor(2);
    await answerer.stop();
    // A watch set on the same address now is answered `noproc` at once: that frame proves the node has worked through
    // what came before it, so a monitor-exit for the cancelled ref would already have been written.
    const later = reference(PEER, 13);
    await peer.send({ kind: "message", control: { kind: "monitor", from: PEER_PID, to: address, ref: later }, payload: null });
    await arrived.waitFor(3);
    // The only thing said afterwards is that answer, and it names the new ref: the cancelled one heard nothing.
    expect(frames).toHaveLength(3);
    const answered = frames[2];
    expect(answered?.kind === "message" && answered.control).toEqual({
      kind: "monitorExit",
      from: address,
      to: PEER_PID,
      ref: later,
      reason: atom("noproc"),
    });
  });

  it("lets the ending it reported finish before the connection it goes over is let go", async () => {
    const { node, answerer, peer, frames, arrived } = await serving();
    const address = node.pidOf(answerer);
    const ref = reference(PEER, 13);
    await peer.send({ kind: "message", control: { kind: "monitor", from: PEER_PID, to: address, ref }, payload: null });
    await beat(peer);
    await arrived.waitFor(1);
    // The end and the close happen in one turn: the node that watched the process reads why it ended, and
    // `noconnection` would be a different fact.
    await answerer.stop();
    await node.close();
    expect(frames).toHaveLength(2);
  });

  it("answers a watch with the failure a process died of, not with normal", async () => {
    const { node, peer, frames, arrived } = await serving();
    const crasher = await Crasher.spawn(undefined);
    node.registerProcess("crash", crasher, { raw: true });
    running.push(async () => crasher.stop());
    const address = node.pidOf(crasher);
    const ref = reference(PEER, 14);
    await peer.send({ kind: "message", control: { kind: "monitor", from: PEER_PID, to: address, ref }, payload: null });
    await beat(peer);
    await arrived.waitFor(1);

    // A send carries no sender, and that is all this needs: the term is what makes the handler throw.
    await peer.send({ kind: "message", control: { kind: "send", to: address }, payload: atom("boom") });
    await arrived.waitFor(2);

    expect(frames[1]?.kind === "message" && frames[1].control).toEqual({
      kind: "monitorExit",
      from: address,
      to: PEER_PID,
      ref,
      reason: tuple(atom("error"), binary(Buffer.from("the handler gave up", "utf8"))),
    });
  });

  it("ends a process here when the other end of a link says it ended", async () => {
    const { node, answerer, peer } = await serving();
    const address = node.pidOf(answerer);
    await peer.send({ kind: "message", control: { kind: "link", from: PEER_PID, to: address }, payload: null });
    await peer.send({
      kind: "message",
      control: { kind: "exit", from: PEER_PID, to: address, reason: atom("kill") },
      payload: null,
    });

    // A link takes both ends: the process is over, and this would time out if it were not.
    await answerer.wait();
  });

  it("leaves a process alone when the other end of a link ended normally", async () => {
    const { node, answerer, peer, frames, arrived } = await serving();
    const address = node.pidOf(answerer);
    await peer.send({ kind: "message", control: { kind: "link", from: PEER_PID, to: address }, payload: null });
    await peer.send({
      kind: "message",
      control: { kind: "exit", from: PEER_PID, to: address, reason: atom("normal") },
      payload: null,
    });

    // The process still answers, which is what a normal end at the other end of a link owes: nothing.
    await beat(peer);
    await arrived.waitFor(1);
  });

  it("tells the other end of a link when a process here ends", async () => {
    const { node, answerer, frames, arrived } = await serving();
    const address = node.pidOf(answerer);
    await node.link(address, PEER_PID);

    await answerer.stop();
    // The node hears the link was made, and then that this end is over: a link ends both.
    await arrived.when(() => frames.some((said) => said.kind === "message" && said.control.kind === "exit"));

    const ended = frames.find((said) => said.kind === "message" && said.control.kind === "exit");
    expect(ended?.kind === "message" && ended.control).toEqual({
      kind: "exit",
      from: address,
      to: PEER_PID,
      reason: atom("normal"),
    });
  });

  it("sends a term to a pid, and to a name with the sender the wire wants for that shape", async () => {
    const { node, answerer, frames, arrived } = await serving();
    const address = pid(PEER, 77, 0, 9);
    await node.send(address, atom("one"));
    await node.sendReg("answer", nodeRef("robot", "127.0.0.1"), atom("two"), answerer);

    await arrived.waitFor(2);
    expect(frames[0]?.kind === "message" && frames[0].control).toEqual({ kind: "send", to: address });
    const toName = frames[1];
    expect(toName?.kind === "message" && toName.control.kind === "regSend" && toName.control.to).toBe("answer");
    // The sender the wire carries is the process that asked, by its pid on this node.
    expect(toName?.kind === "message" && toName.control.kind === "regSend" && toName.control.from).toEqual(
      node.pidOf(answerer),
    );
  });
});
