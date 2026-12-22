# BUG-015: A bundled plugin's children inherit a plugin marked non-inheritable

**Found:** 2026-12-22, live in the harness: the dashboard's ticket list stopped updating while a task
subscription stayed live.  The `SubscribeListTasks` connection actor exited in the same second it
subscribed, and every change after the first list was lost.

**Symptom:** the a2a plugin ships as its own bundle with its own copy of posipaki.  The connection actors
it defines are forked by the router (the host's posipaki), inherit the router's plugins, and their
`afterStart` registers the name `router` — the registry refuses (`'router' is held by router; unregister
it first`) and the hook calls `this.exit(error)`.  The actor serves its first turn (the initial list
frame goes out), then ends: no `beforeEnd` (no unsubscribe, so the ticket server leaked a list reader per
connect), and the Error as its exit reason, which nothing logs.  The same actor defined in the host's own
copy worked, so a same-copy test could not see it.

**Root cause:** `markInheritable(plugin, false)` marks the plugin under `INHERITABLE`, a module-local
`Symbol("posipaki:inheritable")`, and `isInheritable` looks for the same local symbol.  Two copies of the
module have two different symbols, so the bundled copy never sees the host's mark and inherits the
plugin.  `STOP_SENTINEL` and `PROPAGATE_SENTINEL` were local `Symbol()`s too and had the same mismatch
across copies (a sentinel returned by one copy's plugin never matched in another).

**Fix:** the three symbols are registered, `Symbol.for("posipaki:inheritable")` and its two siblings
(`477ceea`).

**Tests:** `src/inheritable.test.ts` — the mark is a registered symbol and both sentinels are the
registered ones; red in `21e3d0e`.
