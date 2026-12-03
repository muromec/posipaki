// ── what another node may start, and what it may call ─────────────────────────────
// Two nodes of this side, a socket between them and nothing stubbed: one exports a factory and runs `rex`, the other
// asks. What the test measures is the round trip another node gets — a pid for the process it started, and the answer to a
// call in the shape `rpc:call` reads.

import { afterEach, describe, expect, it } from "vitest";
import { defineActor, defineMessages } from "posipaki";

import { makeCluster, nodeRef } from "../node/cluster.ts";
import { startNode, type ErlangNode } from "../node/node.ts";
import { atom, binary, integer, tuple } from "../etf/terms.ts";
import { processTerm, show, type VisibleTerm } from "../process/processes.ts";
import type { EtfTerm, EtfValue } from "../node/node.ts";
import { erlangFunctions, startRpc } from "./rex.ts";

const COOKIE = "test";
const running: Array<() => Promise<unknown>> = [];
let clusters = 0;

afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop().catch(() => undefined);
});

/** A node of this side that answers a greeting to the pid its args carry: what another node asks this node to start. */
const Greeter = defineActor({
  name: "greeter",
  inMessages: defineMessages<EtfTerm>(),
  outMessages: defineMessages<never>(),
  setup: (args: readonly VisibleTerm[]) => ({ args }),
  async afterStart() {
    const [to] = this.state.args;
    if (to?.kind === "remote") await to.process.send([Symbol.for("hello"), this.self]);
  },
  handlers: {
    async ETF_RAW(_asked: EtfTerm) {
      // A started process that is never spoken to again: what the test reads is the greeting it sent on its own.
    },
  },
});

/** Records what another node sent it, so the caller can look at the term. */
const Listener = defineActor({
  name: "listener",
  inMessages: defineMessages<EtfValue>(),
  outMessages: defineMessages<never>(),
  setup: () => ({ heard: [] as string[] }),
  handlers: {
    async ETF(asked: EtfValue) {
      this.state.heard.push(show(asked.raw));
    },
  },
});

/** Two nodes with a connection between them: `served` answers, `caller` asks. */
async function pair(): Promise<{ served: ErlangNode; caller: ErlangNode }> {
  clusters += 1;
  makeCluster({ name: `served-${clusters}` });
  const served = await startNode({
    clusterName: `served-${clusters}`,
    self: `served-${clusters}@127.0.0.1`,
    cookie: COOKIE,
    register: false,
    host: "127.0.0.1",
    port: 0,
  });
  makeCluster({ name: `caller-${clusters}`, locate: async () => served.port });
  const caller = await startNode({
    clusterName: `caller-${clusters}`,
    self: `caller-${clusters}@127.0.0.1`,
    cookie: COOKIE,
    register: false,
    host: "127.0.0.1",
    port: 0,
  });
  running.push(() => caller.close(), () => served.close());
  return { served, caller };
}

describe("a factory a node exports", () => {
  it("starts the definition for a peer, answers its pid, and the process writes to a pid of the caller", async () => {
    const { served, caller } = await pair();
    const heard = await Listener.spawn(undefined);
    served.exportSpawn("greeter:hello/1", Greeter, { raw: true });

    const started = await caller.spawn(nodeRef(`served-${clusters}`, "127.0.0.1"), {
      module: "greeter",
      function: "hello",
      args: [processTerm(heard)],
    });

    expect(started.pid.node).toBe(`served-${clusters}@127.0.0.1`);
    const listened = (): string[] => heard.state?.heard ?? [];
    const deadline = Date.now() + 5000;
    while (listened().length === 0 && Date.now() < deadline) await new Promise((call) => setTimeout(call, 20));
    expect(listened()).toHaveLength(1);
    expect(listened()[0]).toContain("hello");
    // The greeting names the process the far node started, which is the pid it answered the start with.
    expect(listened()[0]).toContain(started.pid.id.toString());
  });

  it("refuses a name nothing was exported under, and the caller is told why", async () => {
    const { served, caller } = await pair();
    served.exportSpawn("greeter:hello/1", Greeter, { raw: true });

    const refused = caller.spawn(nodeRef(`served-${clusters}`, "127.0.0.1"), {
      module: "greeter",
      function: "nobody",
      args: [integer(1)],
    });

    await expect(refused).rejects.toThrow(/undef/);
  });

  it("refuses an export whose name is not module:function/arity", async () => {
    const { served } = await pair();
    expect(() => served.exportSpawn("greeter", Greeter)).toThrow(/module:function\/arity/);
  });
});

  it("reads what a started process said as the reason it ended", async () => {
    const { served, caller } = await pair();
    const Ends = defineActor({
      name: "ends",
      inMessages: defineMessages<EtfTerm>(),
      outMessages: defineMessages<never>(),
      setup: (args: readonly VisibleTerm[]) => args,
      handlers: {
        async ETF_RAW(asked: EtfTerm) {
          // Ends with the term it was handed, which is what the caller's watch has to read.
          this.exit(asked.body);
        },
      },
    });
    served.exportSpawn("ends:now/0", Ends, { raw: true });
    const started = await caller.spawn(nodeRef(`served-${clusters}`, "127.0.0.1"), {
      module: "ends",
      function: "now",
      args: [],
    });

    const ended = (await caller.watch(started.pid)).ended;
    await caller.send(started.pid, tuple(atom("done"), binary(Buffer.from("as asked", "utf8"))));

    expect(show(await ended)).toBe("{done, as asked}");
  });

describe("the RPC server", () => {
  it("answers a call the way rpc:call reads it, and reports an unknown function as undefined", async () => {
    const { served, caller } = await pair();
    startRpc(served, {
      ...erlangFunctions(served),
      "math:add/2": (left, right) =>
        integer(Number(left?.kind === "int" ? left.value : 0) + Number(right?.kind === "int" ? right.value : 0)),
    });
    const ref = nodeRef(`served-${clusters}`, "127.0.0.1");

    const sum = await caller.rpc(ref, { module: "math", function: "add", args: [integer(2), integer(3)] });
    expect(show(sum)).toBe("5");

    const missing = await caller.rpc(ref, { module: "math", function: "nobodys", args: [integer(1)] });
    expect(show(missing)).toContain("undef");

    const named = await caller.rpc(ref, { module: "erlang", function: "whereis", args: [atom("rex")] });
    // A pid of the far node comes back as a handle this side may send to.
    expect(named.kind).toBe("remote");

    const processes = await caller.rpc(ref, { module: "erlang", function: "processes", args: [] });
    expect(processes.kind).toBe("list");
  });

  it("answers two calls at once: a slow one does not hold the next", async () => {
    const { served, caller } = await pair();
    startRpc(served, {
      "slow:wait/0": async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return binary(Buffer.from("slow", "utf8"));
      },
      "fast:now/0": () => binary(Buffer.from("fast", "utf8")),
    });
    const ref = nodeRef(`served-${clusters}`, "127.0.0.1");

    const order: string[] = [];
    const slow = caller.rpc(ref, { module: "slow", function: "wait", args: [] }).then(() => order.push("slow"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const fast = caller.rpc(ref, { module: "fast", function: "now", args: [] }).then(() => order.push("fast"));
    await Promise.all([slow, fast]);

    expect(order).toEqual(["fast", "slow"]);
  });
});
