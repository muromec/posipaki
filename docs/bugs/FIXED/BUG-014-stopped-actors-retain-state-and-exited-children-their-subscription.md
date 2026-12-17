# BUG-014: Stopped actors retain state, and exited children keep their adopt subscription

**Found:** 2026-12-16, reported by mister Dudnik as issue #1 (`muromec/posipaki#1`) with a repro
against 0.47.0 and 0.54.1.

**Symptom:** two retainers outlive their processes.  After `proc.stop()`, the actor's state was
still reachable from its definition for as long as the definition lived (the repro checks a
`WeakRef` after a forced collection; dropping the definition was the control and freed it).
And after `parent.adopt(child)` followed by `child.stop()`, the child was gone from
`parent.children` but `parent.pvtAdoptUnsubs` still held its entry.

**Root cause:** the first is `actorCtxMap` in `defineActor`: a strong `Map` keyed by the
process id symbol (`ctx.id`), holding the actor context — which holds the state and the process
— and never cleared, so it was rooted by the definition until the definition itself went.
The map has one reader, `attachReflection`, which has the process at hand.  The second is
`pvtChildMessage`: on `EXIT` it removed the child from `children` and collected its orphans,
but never looked at the adopt subscription it had installed for that child.

**Fix:** `actorCtxMap` is a `WeakMap` keyed by the process itself (`ctx.self`, the same object
`attachReflection` is handed).  `pvtChildMessage` deletes the `pvtAdoptUnsubs` entry and calls
the unsub — one microtask later, because it runs inside the child's subscriber loop and
splicing that list there would skip the subscribers after this one.

**Tests:** `src/define-actor.test.ts` — *"lets a stopped actor's state be collected while its
definition is alive"* (WeakRef + a forced collection; skipped when the runtime has no forced
collection) — and `src/process.async.test.ts` — *"child exit releases the adopt subscription"*
(a wrapped `subscribe` counts the unsub; the entry is released on EXIT, one microtask after the
dispatch).  Both red before the fix; the retention case is red again with the `Map` restored.
