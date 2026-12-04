// ── named processes ──────────────────────────────────────────────────────
//
// The two plugins that put an actor into the registry of the instance it was started in: the name is
// taken when the actor starts and freed when it ends.

import { describe, it, expect } from "vitest";
import { defineActor, defineMessages } from "../define-actor.js";
import { activePosipaki, createPosipaki, setActivePosipaki } from "../instance.js";
import { registerAs, registerProcess } from "./register.js";

const Routed = defineActor({
  name: "router",
  outMessages: defineMessages<never>(),
  plugins: [registerProcess],
  setup: () => ({}),
  handlers: {},
});

const AsTheRouter = (name: string) =>
  defineActor({
    outMessages: defineMessages<never>(),
    plugins: [registerAs(name)],
    setup: () => ({}),
    handlers: {},
  });

const Plain = defineActor({
  outMessages: defineMessages<never>(),
  setup: () => ({}),
  handlers: {},
});

describe("registerProcess", () => {
  it("registers the actor under its name, and frees it when the actor ends", async () => {
    setActivePosipaki(createPosipaki());

    const router = await Routed.spawn({});

    expect(activePosipaki().registry.whereis("router")).toBe(router);
    await router.stop();
    expect(activePosipaki().registry.whereis("router")).toBe(null);
  });

  it("ends the actor when another process already holds the name", async () => {
    setActivePosipaki(createPosipaki());
    const first = await Routed.spawn({});

    const second = await Routed.spawn({});
    await second.wait();

    expect((second.exitReason as Error).message).toMatch(/'router' is held by router/);
    expect(activePosipaki().registry.whereis("router")).toBe(first);
    await first.stop();
  });
});

describe("registerAs", () => {
  it("registers the actor under the name the caller gives", async () => {
    setActivePosipaki(createPosipaki());

    const router = await AsTheRouter("the-router").spawn({});

    expect(activePosipaki().registry.whereis("the-router")).toBe(router);
    await router.stop();
    expect(activePosipaki().registry.whereis("the-router")).toBe(null);
  });

  it("ends the actor when the name reads as a tree path", async () => {
    setActivePosipaki(createPosipaki());

    const doomed = await AsTheRouter("root:router").spawn({});
    await doomed.wait();

    expect((doomed.exitReason as Error).message).toMatch(/reads as a tree path/);
    expect(activePosipaki().registry.registered()).toEqual([]);
  });

  it("leaves an actor without the plugin out of the registry", async () => {
    setActivePosipaki(createPosipaki());

    const plain = await Plain.spawn({ name: "plain" });

    expect(activePosipaki().registry.registered()).toEqual([]);
    await plain.stop();
  });
});
