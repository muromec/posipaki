// ── a durable actor and its log, as the verbs a caller uses ──────────────────
//
// The process owns the log; a caller wants to write a request and hear whether it was taken, read the fold, vacuum
// and stop.  This wraps one authority with those verbs and leaves the channel the log lives on visible.

import type { Channel } from 'posipaki/port';

import { answered } from './ask';
import type { RecordSpec } from './interface';
import { makeDurableActor, type AuthoritativeArgs, type AuthoritativeProc } from './record';
import { Refused } from './upstream';
import { sameState, vacuumProcess } from './vacuum';

/** How a durable log starts: the root spawn unless the caller has a tree to fork in. */
export interface DurableLogOptions<S, R, Q, E = string> {
  name?: string;
  /** Start the actor: `this.fork` inside an actor, or the default spawn when there is none. */
  spawn?: (args: AuthoritativeArgs<R>, name?: string) => Promise<AuthoritativeProc<S, R, Q, E>>;
}

/** One authority and the log it owns, with the verbs a caller uses. */
export interface DurableLog<S, R, Q, E = string> {
  readonly proc: AuthoritativeProc<S, R, Q, E>;
  readonly log: Channel<R, string>;
  /** The fold as it stands, or null before the first record. */
  readonly state: S | null;
  /** Write a request and wait until the record came back; rejects with the spec's refusal. */
  add(request: Q): Promise<void>;
  /** Rewrite the log as the records that rebuild the state. */
  vacuum(): Promise<void>;
  /** Watch the fold: called when it changed, not for a tick that changed nothing. */
  subscribe(handler: (state: S | null) => void): () => void;
  /** Stop the process and wait for it to end. */
  stop(): Promise<void>;
}

let next = 1;

export async function openDurableLog<S, R, Q, E = string>(
  spec: RecordSpec<S, R, Q, E>,
  log: Channel<R, string>,
  options: DurableLogOptions<S, R, Q, E> = {},
): Promise<DurableLog<S, R, Q, E>> {
  const definition = makeDurableActor(spec);
  const proc = options.spawn
    ? await options.spawn({ log }, options.name)
    : await definition.spawn({ log }, options.name === undefined ? undefined : { name: options.name });
  await proc.ready();
  return {
    proc,
    log,
    get state() {
      return proc.state?.state ?? null;
    },
    async add(request) {
      const requestId = `add-${next++}`;
      const answer = await answered(proc, requestId, { type: 'ADD_RECORD', requestId, request });
      if (answer.type === 'RECORD_REJECTED') throw new Refused(answer.reason);
    },
    vacuum: () => vacuumProcess(proc),
    subscribe(handler) {
      let known = proc.state?.state ?? null;
      return proc.subscribe('state', () => {
        const now = proc.state?.state ?? null;
        if (sameState(known, now)) return;
        known = now;
        handler(now);
      });
    },
    async stop() {
      proc.send({ type: 'STOP' });
      await proc.wait();
    },
  };
}
