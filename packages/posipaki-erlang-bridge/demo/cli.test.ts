// ── the command line, as an actor ───────────────────────────────────────────
//
// The CLI over a real node: it forks the actor that stands for the name it was told, that child sends the term to it, and
// a term the CLI is given ends it with the text printed. The node is real and only `sendReg` is spied on, because what a
// case measures is that the term went out to the right name with the CLI's own pid inside it.

import { afterEach, describe, expect, it, vi } from "vitest";

import { nodeRef, type NodeRef, type PidTerm } from "../src/node/refs.ts";
import { type EtfValue, type ErlangNode } from "../src/node/node.ts";
import { activePosipaki, createPosipaki, setActivePosipaki } from "posipaki";
import { erlangNode } from "../src/config/index.ts";
import { binary, tuple, type Term } from "../src/etf/terms.ts";
import { Cli } from "./cli.ts";

const REF = nodeRef("robot", "192.168.88.20");

const opened: ErlangNode[] = [];
const spawned: Array<{ stop(): Promise<unknown> }> = [];

afterEach(async () => {
  // The spies stay in place until the actors have stopped: a restored verb is a real connection, and a closing actor
  // may ask for one.
  for (const proc of spawned.splice(0)) await proc.stop().catch(() => undefined);
  for (const erlang of opened.splice(0)) await erlang.close().catch(() => undefined);
  vi.restoreAllMocks();
});

/** A node of this side, with the one verb a case watches recorded — and a promise that settles when it is first called. */
async function serving(): Promise<{ erlang: ErlangNode; sent: Array<{ name: string; body: Term }>; arrived: Promise<void> }> {
  const sent: Array<{ name: string; body: Term }> = [];
  let seen: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => {
    seen = resolve;
  });
  // The actor's node is the runtime's own: stated on an instance, started through it, and spied on after that.
  setActivePosipaki(createPosipaki());
  activePosipaki().erlang = {
    config: { name: "probe@192.168.88.27", cookie: "probe", register: false, host: "127.0.0.1", port: 0 },
  };
  const erlang = await erlangNode();
  vi.spyOn(erlang, "sendReg").mockImplementation(async (name: string, _ref: NodeRef, body: Term) => {
    sent.push({ name, body });
    seen();
  });
  // The actor watches what it stands for and waits for that watch to be set; no peer answers here, so the end it waits
  // for never comes, which is what the case needs.
  vi.spyOn(erlang, "watchName").mockImplementation(() =>
    Promise.resolve({ ended: new Promise(() => undefined), cancel: () => undefined }),
  );
  opened.push(erlang);
  return { erlang, sent, arrived };
}

describe("Cli", () => {
  it("forks the actor, sends it the term, and ends with the answer printed", async () => {
    const { erlang, sent, arrived } = await serving();
    const printed = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const cli = await Cli.spawn({ node: REF, processName: "echo" });
    spawned.push(cli);

    await arrived;
    // The child sent what the CLI was told to say, to the name it was told to say it to — and the pid in the term is the
    // CLI's own, which is where the answer is expected.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("echo");
    const term = sent[0]?.body;
    expect(term?.kind).toBe("tuple");
    if (term?.kind !== "tuple") return;
    expect(term.items[0]).toEqual(erlang.pidOf(cli));
    // The text crosses as what the caller wrote: a string goes as an Erlang string, and `hello_echo` answers either shape.
    expect(term.items[1]).toEqual({ kind: "string", value: "hi" });

    // A term the node would deliver to the CLI is its in-message, and it ends the actor.
    const answered: EtfValue = {
      type: "ETF",
      value: Buffer.from("echo: hi", "utf8"),
      raw: binary(Buffer.from("echo: hi", "utf8")),
    };
    await cli.send(answered);
    await cli.wait();

    expect(printed.mock.calls.map((call) => String(call[0]))).toContain("echo: hi");
  });
});
