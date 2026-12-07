// ── registry tests ───────────────────────────────────────────────────────
//
// The names an instance answers to.  Every case runs a real actor, so a registration is a real handle.

import { describe, it, expect } from "vitest";
import { defineActor, defineMessages } from "./define-actor.js";
import { activePosipaki, createPosipaki, setActivePosipaki, whois } from "./instance.js";
import type { Message } from "./types.js";
import { nextState } from "./testing/";

interface Ping extends Message {
  type: "PING";
}
const Pinged = defineMessages<Ping>();

const Idle = defineActor({
  outMessages: defineMessages<never>(),
  inMessages: Pinged,
  setup: () => ({ pings: 0 }),
  handlers: {
    PING() {
      this.state.pings++;
    },
  },
});

describe("a registry", () => {
  it("answers the process a name holds, and null for a name nobody took", async () => {
    const registry = createPosipaki().registry;
    const router = await Idle.spawn({}, { name: "router" });

    registry.register("router", router);

    expect(registry.whereis("router")).toBe(router);
    expect(registry.whereis("nobody")).toBe(null);
    await router.stop();
  });

  it("refuses a name another process holds, and names the holder", async () => {
    const registry = createPosipaki().registry;
    const first = await Idle.spawn({}, { name: "first" });
    const second = await Idle.spawn({}, { name: "second" });

    registry.register("router", first);

    expect(() => registry.register("router", second)).toThrow(/'router' is held by first/);
    expect(registry.whereis("router")).toBe(first);
    await first.stop();
    await second.stop();
  });

  it("moves a process to its new name and frees the old one", async () => {
    const registry = createPosipaki().registry;
    const router = await Idle.spawn({}, { name: "router" });

    registry.register("router", router);
    registry.register("the-router", router);

    expect(registry.whereis("router")).toBe(null);
    expect(registry.whereis("the-router")).toBe(router);
    expect(registry.registered()).toEqual(["the-router"]);
    await router.stop();
  });

  it("frees a name and leaves the process running", async () => {
    const registry = createPosipaki().registry;
    const router = await Idle.spawn({}, { name: "router" });
    registry.register("router", router);

    registry.unregister("router");

    expect(registry.whereis("router")).toBe(null);
    expect(registry.registered()).toEqual([]);
    const answered = nextState(router);
    router.send({ type: "PING" });
    expect((await answered)!.pings).toBe(1);
    await router.stop();
  });

  it("takes a name that reads as a tree path, which is the name a fork already has", async () => {
    const registry = createPosipaki().registry;
    const router = await Idle.spawn({}, { name: "router" });

    registry.register("root:router", router);
    expect(registry.whereis("root:router")).toBe(router);
    await router.stop();
  });

  it("is reached from a running process as this.instance.registry", async () => {
    setActivePosipaki(createPosipaki());
    const Named = defineActor({
      setup() {
        this.instance.registry.register("router", this.self);
        return {};
      },
      handlers: {},
    });

    const router = await Named.spawn({});

    expect(activePosipaki().registry.whereis("router")).toBe(router);
    await router.stop();
  });

  it("answers a name without an instance in hand, through whois", async () => {
    setActivePosipaki(createPosipaki());
    const router = await Idle.spawn({}, { name: "router" });

    activePosipaki().registry.register("router", router);

    expect(whois("router")).toBe(router);
    expect(whois("nobody")).toBe(null);
    await router.stop();
  });
});
