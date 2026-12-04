// ── instance tests ───────────────────────────────────────────────────────
//
// The container a tree of processes lives in: one is made by the first spawn, a test can put another
// in its place, and a fork keeps the instance its parent was born in.  Every case runs real actors.

import { describe, it, expect } from "vitest";
import { defineActor, defineMessages } from "./define-actor.js";
import type { Message } from "./types.js";
import { activePosipaki, createPosipaki, setActivePosipaki } from "./instance.js";
import type { PosipakiInstance } from "./instance.js";

/** The instance each process was started in, in the order the processes started. */
const seen: PosipakiInstance[] = [];

const Idle = defineActor({
  outMessages: defineMessages<never>(),
  setup() {
    seen.push(this.instance);
    return {};
  },
  handlers: {},
});

interface ForkOne extends Message {
  type: "FORK";
}
const Forked = defineMessages<ForkOne>();

const Parent = defineActor({
  inMessages: Forked,
  setup() {
    seen.push(this.instance);
    return {};
  },
  handlers: {
    async FORK() {
      await this.fork(Idle, {});
    },
  },
});

/** Waits for a fact the mechanism writes, never for a pause. */
async function until(what: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !what(); i++) {
    await new Promise((done) => setTimeout(done, 5));
  }
  expect(what()).toBe(true);
}

describe("the instance a process is born in", () => {
  it("is made by the first spawn, and every later spawn shares it", async () => {
    setActivePosipaki(null);
    seen.length = 0;

    const first = await Idle.spawn({});
    const second = await Idle.spawn({});

    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    expect(activePosipaki()).toBe(seen[0]);
    await first.stop();
    await second.stop();
  });

  it("is the one a test put in place, so a case does not inherit the last one", async () => {
    setActivePosipaki(createPosipaki());
    seen.length = 0;
    const before = await Idle.spawn({});

    setActivePosipaki(createPosipaki());
    const after = await Idle.spawn({});

    expect(seen[0]).not.toBe(seen[1]);
    await before.stop();
    await after.stop();
  });

  it("is the parent's at a fork, whatever is active by then", async () => {
    setActivePosipaki(createPosipaki());
    seen.length = 0;
    const parent = await Parent.spawn({});
    const parentsInstance = seen[0];

    setActivePosipaki(createPosipaki());
    parent.send({ type: "FORK" });
    await until(() => seen.length === 2);

    expect(seen[1]).toBe(parentsInstance);
    expect(seen[1]).not.toBe(activePosipaki());
    await parent.stop();
  });
});
