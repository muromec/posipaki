// ── named processes ──────────────────────────────────────────────────────
//
// The two plugins that put an actor into the registry of the instance it was started in: the name is
// taken when the actor starts and freed when it ends.

import { describe, it, expect } from "vitest";
import { defineActor, defineMessages } from "../define-actor.js";
import { activePosipaki, createPosipaki, setActivePosipaki } from "../instance.js";
import type { Message } from "../types.js";
import { nextState } from "../testing/";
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

// ── a name does not travel to children ───────────────────────────────────

interface Poke extends Message {
  type: "POKE";
}
const Poked = defineMessages<Poke>();

/** A child that stays up and answers: the case waits for its next state. */
const Worker = defineActor({
  inMessages: Poked,
  outMessages: defineMessages<never>(),
  setup: () => ({ pokes: 0 }),
  handlers: {
    POKE() {
      this.state.pokes++;
    },
  },
});

type WorkerHandle = Awaited<ReturnType<typeof Worker.spawn>>;

interface ForkArgs {
  /** Handed the child once it is up: the case's wait for the fork, with no timer in it. */
  readonly forked: (child: WorkerHandle) => void;
}

/** A registered actor that forks one child, so the child is what the parent's plugins would reach. */
const Forking = defineActor({
  name: "router",
  outMessages: defineMessages<never>(),
  plugins: [registerProcess],
  setup: (args: ForkArgs) => ({ forked: args.forked }),
  async afterStart() {
    const child = await this.fork(Worker, {});
    await child.ready();
    this.state.forked(child);
  },
  handlers: {},
});

/** What `hand` holds before the case hands in its own: a resolver nothing calls. */
const noHand: (child: WorkerHandle) => void = () => undefined;

describe("a name as a plugin", () => {
  it("does not reach the child of a registered actor", async () => {
    setActivePosipaki(createPosipaki());
    let hand = noHand;
    const forked = new Promise<WorkerHandle>((done) => {
      hand = done;
    });

    const parent = await Forking.spawn({ forked: hand });
    const child = await forked;

    expect(activePosipaki().registry.registered()).toEqual(["router"]);

    // Either the child runs or it is over, and each writes: a child that died taking a name writes ended.
    const ran = nextState(child).then(() => "ran" as const);
    child.send({ type: "POKE" });
    const ended = child.wait().then(
      () => "ended" as const,
      () => "ended" as const,
    );
    expect(await Promise.race([ran, ended])).toBe("ran");

    await parent.stop();
  });
});
