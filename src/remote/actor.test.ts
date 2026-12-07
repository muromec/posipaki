// ── an actor that stands in for a process on the far side ───────────────────
//
// The wrapper knows no connection: it is handed a handle and asks that handle what it
// holds, what it says and whether it ended.  A handle of this test's own drives it,
// which is the point of the split — the transport lives in the finder.

import { describe, it, expect } from "vitest";
import type { Message } from "../types.js";
import { nextMessage, nextState } from "../testing/tick-utils.js";
import { remoteActor, type RemoteProcessRef } from "./actor.js";
import type { RemoteExit } from "./remote-process.js";

type Ping = { type: "PING"; n: number } & Message;
type Pong = { type: "PONG"; n: number } & Message;
type Held = { at: number };

/** A process on the far side, as a handle: the two streams, its end, and what it was sent. */
class FarProcess implements RemoteProcessRef<Ping, Pong, Record<string, unknown>> {
  readonly pname = "remote:far";
  state: Record<string, unknown> | null = null;
  readonly sent: Ping[] = [];
  readonly frames: Array<Record<string, unknown>> = [];
  stops = 0;
  ended = false;

  private readonly said: Array<(msg: Pong, fromName: string) => void> = [];
  private readonly held: Array<() => void> = [];
  private settle: (exit: RemoteExit) => void = () => undefined;

  /** The far side says what it holds now. */
  holds(state: Held): void {
    this.state = { ...state };
    for (const told of this.held) told();
  }

  /** The far side says something. */
  says(msg: Pong): void {
    for (const told of this.said) told(msg, this.pname);
  }

  /** The far side went, with this reason. */
  goes(exit: RemoteExit): void {
    this.ended = true;
    this.settle(exit);
  }

  send(msg: Ping): void {
    this.sent.push(msg);
  }

  sendRaw(frame: Record<string, unknown>): void {
    this.frames.push(frame);
  }

  subscribe(channel: "message", cb: (msg: Pong, fromName: string) => void): () => void;
  subscribe(channel: "state", cb: () => void): () => void;
  subscribe(
    channel: "message" | "state",
    cb: ((msg: Pong, fromName: string) => void) | (() => void),
  ): () => void {
    if (channel === "message") {
      const told = cb as (msg: Pong, fromName: string) => void;
      this.said.push(told);
      return () => {
        const at = this.said.indexOf(told);
        if (at >= 0) this.said.splice(at, 1);
      };
    }
    const told = cb as () => void;
    this.held.push(told);
    return () => {
      const at = this.held.indexOf(told);
      if (at >= 0) this.held.splice(at, 1);
    };
  }

  wait(): Promise<RemoteExit> {
    return new Promise<RemoteExit>((resolve) => {
      this.settle = resolve;
    });
  }

  async stop(): Promise<void> {
    this.stops += 1;
  }

  isConnected(): boolean {
    return !this.ended;
  }

  hasEnded(): boolean {
    return this.ended;
  }
}

/** Wait until something is true, or fail with what was there instead. */
async function until(what: () => boolean, why: string, boundMs = 1000): Promise<void> {
  const giveUp = Date.now() + boundMs;
  while (!what()) {
    if (Date.now() > giveUp) throw new Error(`still waiting: ${why}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * An actor over a handle, and what its finder was given.
 *
/**
 * An actor over a handle, and what its finder was given.
 *
 * The far side answers what it holds once it has been asked, which is a turn after the
 * finder returns: the timer is that turn, and the finder waits for it, as a finder whose
 * medium reports state does.
 */
function actorOver(far: FarProcess) {
  const closed: number[] = [];
  const seen: Array<{ pname: string; self: string }> = [];
  const handed: number[] = [];
  const def = remoteActor<undefined, Held, Ping, Pong>({
    name: "proxy",
    find: (_args, host) => {
      seen.push({ pname: host.pname, self: host.self.pname });
      const firstWord = new Promise<void>((resolve) => {
        const stop = far.subscribe("state", () => {
          stop();
          resolve();
        });
      });
      setTimeout(() => {
        far.holds({ at: 0 });
        handed.push(1);
      }, 0);
      return {
        ref: far,
        ready: firstWord,
        close: () => {
          closed.push(1);
        },
      };
    },
  });
  return { def, closed, seen, handed };
}

describe("an actor over a handle", () => {
  it("publishes what the far side says it holds", async () => {
    const far = new FarProcess();
    const { def } = actorOver(far);
    const proc = await def.spawn(undefined);

    expect(proc.state).toEqual({ at: 0 });

    const changed = nextState(proc);
    far.holds({ at: 7 });
    await changed;

    expect(proc.state).toEqual({ at: 7 });
    far.goes({ code: 0, state: { at: 0 } });
    await proc.stop();

  });
  it("is not ready before the word its finder is waiting for", async () => {
    const far = new FarProcess();
    let word: () => void = () => undefined;
    const def = remoteActor<undefined, Held, Ping, Pong>({
      name: "slow",
      find: () => ({
        ref: far,
        ready: new Promise<void>((resolve) => {
          word = resolve;
        }),
      }),
    });

    let ready = false;
    const spawning = def.spawn(undefined).then((proc) => {
      ready = true;
      return proc;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ready).toBe(false);

    word();
    const proc = await spawning;
    expect(ready).toBe(true);
    far.goes({ code: 0, state: { at: 0 } });
    await proc.stop();
  });
  it("says what the far side says", async () => {
    const far = new FarProcess();
    const { def } = actorOver(far);
    const proc = await def.spawn(undefined);

    const heard = nextMessage(proc);
    far.says({ type: "PONG", n: 4 });

    expect(await heard).toEqual({ type: "PONG", n: 4 });
    far.goes({ code: 0, state: { at: 0 } });
    await proc.stop();
  });

  it("gives the far process what it is given", async () => {
    const far = new FarProcess();
    const { def } = actorOver(far);
    const proc = await def.spawn(undefined);

    proc.send({ type: "PING", n: 2 });
    await until(() => far.sent.length === 1, "the message reaches the far process");

    expect(far.sent).toEqual([{ type: "PING", n: 2 }]);
    far.goes({ code: 0, state: { at: 0 } });
    await proc.stop();
  });

  it("runs in the process the finder was handed", async () => {
    const far = new FarProcess();
    const { def, seen } = actorOver(far);
    const proc = await def.spawn(undefined);

    expect(seen).toHaveLength(1);
    expect(seen[0].pname).toBe(proc.pname);
    expect(seen[0].self).toBe(proc.pname);
    far.goes({ code: 0, state: { at: 0 } });
    await proc.stop();
  });

  it("asks the far process to stop, and ends when it says it went", async () => {
    const far = new FarProcess();
    const { def, closed } = actorOver(far);
    const proc = await def.spawn(undefined);

    const stopping = proc.stop();
    await until(() => far.stops === 1, "the far process is asked to stop");
    far.goes({ code: 0, state: { at: 0 } });
    await stopping;

    expect(far.stops).toBe(1);
    expect(closed).toEqual([1]);
  });
  it("stands for a handle that reports nothing back", async () => {
    // The erlang process is this shape: it sends, it holds nothing, and nothing it says
    // comes back through the handle.
    const said: Ping[] = [];
    const far: RemoteProcessRef<Ping, Pong> = {
      state: null,
      send: (msg) => {
        said.push(msg);
      },
      sendRaw: () => undefined,
      subscribe: () => () => undefined,
      stop: async () => undefined,
      isConnected: () => true,
      hasEnded: () => false,
    };
    const def = remoteActor<undefined, Held, Ping, Pong>({ name: "quiet", find: () => ({ ref: far }) });
    const proc = await def.spawn(undefined);

    expect(proc.state).toEqual({});

    proc.send({ type: "PING", n: 9 });
    await until(() => said.length === 1, "the message reaches the quiet process");
    await proc.stop();
  });
});
