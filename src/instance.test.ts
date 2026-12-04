// ── instance tests ───────────────────────────────────────────────────────
//
// The container a tree of processes lives in: one is made by the first spawn, a test can put another
// in its place, and a fork keeps the instance its parent was born in.  Every case runs real actors.

import { describe, it, expect } from "vitest";
import { defineActor, defineMessages } from "./define-actor.js";
import { activePosipaki, createPosipaki, setActivePosipaki } from "./instance.js";

/** An actor that says which instance it was started in, and nothing else. */
const Where = defineActor({
  outMessages: defineMessages<never>(),
  setup() {
    return { instance: this.instance };
  },
  handlers: {},
});

describe("the instance a process is born in", () => {
  it("is made by the first spawn, and every later spawn shares it", async () => {
    setActivePosipaki(null);

    const first = await Where.spawn({});
    const second = await Where.spawn({});

    expect(first.state!.instance).toBe(second.state!.instance);
    expect(activePosipaki()).toBe(first.state!.instance);
    await first.stop();
    await second.stop();
  });

  it("is the one a test put in place, so a case does not inherit the last one", async () => {
    setActivePosipaki(createPosipaki());
    const before = await Where.spawn({});

    setActivePosipaki(createPosipaki());
    const after = await Where.spawn({});

    expect(before.state!.instance).not.toBe(after.state!.instance);
    expect(after.state!.instance).toBe(activePosipaki());
    await before.stop();
    await after.stop();
  });

  it("is the parent's at a fork, whatever is active by then", async () => {
    setActivePosipaki(createPosipaki());
    const parent = await Where.spawn({});
    const parentsInstance = parent.state!.instance;

    setActivePosipaki(createPosipaki());
    const child = await Where.spawnAsChild(parent, {});
    await child.ready();

    expect(child.state!.instance).toBe(parentsInstance);
    expect(child.state!.instance).not.toBe(activePosipaki());
    await parent.stop();
  });
});
