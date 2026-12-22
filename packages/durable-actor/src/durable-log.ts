// ── starting a durable log ───────────────────────────────────────────────────
//
// The authority is the process that owns the log; a caller uses its process handle for the fold, watching and
// stopping.  This starts that process over a log channel and waits until the log is folded.

import type { Channel } from 'posipaki/port';

import { answered } from './ask';
import type { RecordSpec } from './interface';
import { makeDurableActor, type AuthoritativeArgs, type AuthoritativeProc } from './record';
import { Refused } from './upstream';

/** How a durable log starts: the root spawn unless the caller has a tree to fork in. */
export interface DurableLogOptions<S, R, Q, E = string> {
  name?: string;
  /** Start the actor: `this.fork` inside an actor, or the default spawn when there is none. */
  spawn?: (args: AuthoritativeArgs<R>, name?: string) => Promise<AuthoritativeProc<S, R, Q, E>>;
}

let next = 1;

/** Start an authority over its log and wait until the log is folded. */
export async function openDurableLog<S, R, Q, E = string>(
  spec: RecordSpec<S, R, Q, E>,
  log: Channel<R, string>,
  options: DurableLogOptions<S, R, Q, E> = {},
): Promise<AuthoritativeProc<S, R, Q, E>> {
  const definition = makeDurableActor(spec);
  const proc = options.spawn
    ? await options.spawn({ log }, options.name)
    : await definition.spawn({ log }, options.name === undefined ? undefined : { name: options.name });
  await proc.ready();
  return proc;
}

/** Write a request and wait until the record came back; rejects with the spec's refusal. */
export async function addRecord<S, R, Q, E = string>(
  proc: AuthoritativeProc<S, R, Q, E>,
  request: Q,
): Promise<void> {
  const requestId = `add-${next++}`;
  const answer = await answered(proc, requestId, { type: 'ADD_RECORD', requestId, request });
  if (answer.type === 'RECORD_REJECTED') throw new Refused(answer.reason);
}
