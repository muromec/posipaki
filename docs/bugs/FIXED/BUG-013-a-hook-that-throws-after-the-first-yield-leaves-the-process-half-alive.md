# BUG-013: A hook that throws after the first yield leaves the process half alive

**Found:** 2026-12-04, from `registerProcess` — a name the registry refused, reported from `afterStart`.

**Symptom:** `afterStart` runs after the actor's first yield, so `ready()` has already resolved and
`spawn()` has returned as if all were well. When `afterStart` threw (the actor's own, or one a plugin
chain ran), the error reached nobody: it surfaced as an unhandled rejection, `pvtDead` stayed false,
the generator was already closed, and `exitWaiter` was never settled. So `wait()` never settled, and
`send` kept accepting messages into a buffer nothing would drain; under `bun test` the unhandled
rejection failed whichever case happened to be running. A process whose message handler threw with
`propagateError()` had the same shape one step later: `pvtFailed` settled the waiters, and left
`pvtDead` false, so it went on buffering messages.

**Root cause:** `pvtEatResult` attached only a fulfilment handler to the promise `next()` answers. The
advance that `start()` feeds the generator is eaten there, so its rejection was dropped. The cleanup
that makes a crashed process actually dead (`pvtDead`, the buffer, the subscriptions, the waiters)
lived only in `pvtStartFailed`, which runs on the first `next()` and nowhere else.

**Fix:** one path for a generator that threw, `pvtCrashed(e)`: dead, the generator abandoned, the
buffer dropped, the subscriptions closed and the waiters settled. `pvtStartFailed` rejects `ready()`
and calls it; `pvtEatResult`'s new rejection handler, `pvtSafeNext` and `pvtTick` call it too. A
process whose generator threw is over, whether it threw at start or after a hundred messages.

**Tests:** `src/plugins/plugins.test.ts` — *"afterStart that throws"*, both cases: a plugin's
`afterStart` and the actor's own. Each sends one message and races `wait()` against the next state
notification, so the two outcomes it accepts are the two a process may have: ended, or running. No
sleep, and no assertion on an absence. Proven to discriminate: with the rejection handler removed,
both cases fail.
