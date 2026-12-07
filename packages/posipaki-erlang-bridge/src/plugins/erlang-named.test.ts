// ── an actor with a name on the node ──────────────────────────────────────
//
// The name is in the node's table while the actor runs and gone when it ends: that is the whole contract, and the cases
// measure it against a real node on loopback.

import { afterEach, describe, expect, it } from "vitest";
import { activePosipaki, createPosipaki, defineActor, defineMessages, setActivePosipaki } from "posipaki";

import { erlangNamed } from "./erlang-named.ts";
import { setErlangConfig } from "../config/index.ts";
import type { ErlangNode } from "../node/node.ts";

afterEach(async () => {
  const node = await activePosipaki().erlang?.node?.catch(() => undefined);
  await node?.close().catch(() => undefined);
});

/** An instance whose node is a real one on loopback, registered nowhere. */
function runtime(): void {
  setActivePosipaki(createPosipaki());
  setErlangConfig({ name: "probe@127.0.0.1", cookie: "probe", register: false, host: "127.0.0.1", port: 0 });
}

const served = (name?: string) =>
  defineActor({
    outMessages: defineMessages<never>(),
    plugins: [erlangNamed(name)],
    setup: () => ({}),
    handlers: {},
  });

describe("erlangNamed", () => {
  it("serves the actor under the name it was given, and the node forgets it when the actor ends", async () => {
    runtime();

    const answerer = await served("answer").spawn({});
    const node: ErlangNode = await activePosipaki().erlang!.node!;

    expect(node.pidOfName("answer")?.id).toBe(node.pidOf(answerer).id);

    await answerer.stop();

    expect(node.pidOfName("answer")).toBe(null);
  });

  it("takes the actor's own name when it is given none", async () => {
    runtime();

    const worker = await served().spawn({}, { name: "worker" });
    const node: ErlangNode = await activePosipaki().erlang!.node!;

    expect(node.pidOfName("worker")?.id).toBe(node.pidOf(worker).id);
    await worker.stop();
  });

  it("refuses a name the wire cannot spell, when the plugin is built", () => {
    expect(() => erlangNamed("root:worker")).toThrow(/is not a name the wire can spell/);
  });
});
