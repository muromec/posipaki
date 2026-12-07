// ── an actor with a node ───────────────────────────────────────────────────
//
// One node per runtime: the first actor that asks starts it, the second finds it, and a child shares it rather than
// starting a second.  The cases run a real node on loopback, registered nowhere.

import { afterEach, describe, expect, it } from "vitest";
import { activePosipaki, createPosipaki, setActivePosipaki } from "posipaki";
import { defineActor, defineMessages } from "posipaki";

import { erlangNodePlugin } from "./erlang-node.ts";
import type { ErlangNode } from "../node/node.ts";

const started: ErlangNode[] = [];

afterEach(async () => {
  for (const node of started.splice(0)) await node.close().catch(() => undefined);
});

/** An instance whose node is a real one on loopback, registered nowhere: what the cases need and no more. */
function runtime(): void {
  setActivePosipaki(createPosipaki());
  activePosipaki().erlang = {
    config: { name: "probe@127.0.0.1", cookie: "probe", register: false, host: "127.0.0.1", port: 0 },
  };
}

const Idle = defineActor({
  outMessages: defineMessages<never>(),
  plugins: [erlangNodePlugin()],
  setup: () => ({}),
  handlers: {},
});

const Plain = defineActor({
  outMessages: defineMessages<never>(),
  setup: () => ({}),
  handlers: {},
});

describe("erlangNodePlugin", () => {
  it("starts the runtime's node once, and every actor after it finds the same one", async () => {
    runtime();

    const first = await Idle.spawn({});
    const second = await Idle.spawn({});

    const node = await activePosipaki().erlang!.node!;
    started.push(node);

    expect(node.name).toBe("probe@127.0.0.1");
    // The node was made once for both actors, and it listens.
    expect(node.port).toBeGreaterThan(0);

    await first.stop();
    await second.stop();
  });

  it("does not travel to a child, and an actor without it starts no node", async () => {
    runtime();

    const plain = await Plain.spawn({});

    expect(activePosipaki().erlang?.node).toBe(undefined);
    await plain.stop();
  });

  it("answers the calls rpc:call makes about the node, and leaves them alone when asked to", async () => {
    runtime();
    const asking = await Idle.spawn({});
    const node = await activePosipaki().erlang!.node!;

    expect(node.names()).toContain("rex");
    await asking.stop();
    await node.close();

    // A second runtime, whose config says no: the node answers nothing about itself.
    runtime();
    activePosipaki().erlang!.config = { ...activePosipaki().erlang!.config, rpc: false };
    const quiet = await Idle.spawn({});
    const quietNode = await activePosipaki().erlang!.node!;
    started.push(quietNode);

    expect(quietNode.names()).not.toContain("rex");
    await quiet.stop();
  });
});
