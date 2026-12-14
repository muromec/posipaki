// ── vacuum: the records a log needs, and the rewrite ────────────────────────
//
// An append-only log keeps every change, including the ones a later record made pointless.  A vacuum replaces the
// log with the records that rebuild the present state from nothing: `diff(null, state)`.
//
// The rewrite goes through the log channel: `{ op: 'rewrite' }` stages a replacement, sends write the records into
// it, and `{ op: 'commit' }` swaps it in for the log in one step.  The records are read back through the same
// channel so the fold is rebuilt from them.  A channel that does not understand `rewrite` and `commit` has no vacuum.

import type { Channel } from 'posipaki/port';

import type { RecordSpec } from './interface';
import type { AuthoritativeProc } from './record';
import { answered } from './ask';

/** Whether two folds are the same state: the comparison a vacuum checks itself with. */
export function sameState(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The records that rebuild `state` from nothing: what a vacuumed log holds.
 *
 * A state of `null` is already empty and needs nothing.  A sequence that does not fold back into `state` is
 * refused before anything is rewritten, so a spec that cannot say its own state is caught here rather than after
 * the log is gone.
 */
export function vacuum<S, R, Q, E = string>(spec: RecordSpec<S, R, Q, E>, state: S | null): R[] {
  if (state === null) return [];
  const records = spec.diff(null, state);
  let rebuilt: S | null = null;
  for (const record of records) rebuilt = spec.reduce(rebuilt, record);
  if (!sameState(rebuilt, state)) {
    throw new Error(`vacuum: diff(null, state) did not rebuild the state: ${JSON.stringify(rebuilt)}`);
  }
  return records;
}

/**
 * Rewrite a log channel as these records: stage them behind `{ op: 'rewrite' }`, then `{ op: 'commit' }` swaps them
 * in for the log.  A medium that swaps in one step (a rename for a file) leaves the old log intact until then.
 */
export async function rewriteLog<R>(log: Channel<R, string>, records: R[]): Promise<void> {
  if (records.length === 0) return;
  log.control({ op: 'rewrite' });
  for (const record of records) await log.send(record);
  log.control({ op: 'commit' });
}

let next = 1;

/**
 * Ask an authority to vacuum: it stages the log rewrite, writes the records that rebuild its state, and answers when the
 * fold has them again.
 *
 * The process must be the one that owns the log; a follower has no log to rewrite.
 */
export async function vacuumProcess<S, R, Q, E = string>(
  proc: AuthoritativeProc<S, R, Q, E>,
): Promise<void> {
  const requestId = `vacuum-${next++}`;
  const answer = await answered(proc, requestId, { type: 'VACUUM', requestId });
  if (answer.type !== 'VACUUMED') throw new Error(`vacuum was not taken: ${JSON.stringify(answer)}`);
}
