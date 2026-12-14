// ── asking an authority and waiting for its answer ──────────────────────────
//
// A message carries an id and the answer carries the same id back.  Minting the id, subscribing and settling on the
// answer — or on the process ending first — is the same for every verb, so it lives here once.

import type { AuthoritativeInMessage, RecordOutMessage } from './interface';
import type { AuthoritativeProc } from './record';

/**
 * Send one message under a request id and resolve with the answer carrying that id.
 *
 * Rejects when the process ends without answering: a caller waiting on a dead process hears that it ended.
 */
export function answered<S, R, Q, E = string>(
  proc: AuthoritativeProc<S, R, Q, E>,
  requestId: string,
  message: AuthoritativeInMessage<Q>,
): Promise<RecordOutMessage<E>> {
  return new Promise<RecordOutMessage<E>>((resolve, reject) => {
    let stop: () => void = () => {};
    let settled = false;
    const finish = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      stop();
      outcome();
    };
    stop = proc.subscribe('message', (answer) => {
      if (answer.requestId !== requestId) return;
      finish(() => resolve(answer));
    });
    void proc
      .wait()
      .then(() => finish(() => reject(new Error('the durable actor ended before it answered'))));
    proc.send(message);
  });
}
