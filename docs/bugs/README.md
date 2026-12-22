# Known Bugs

> One file per bug.  Active bugs live in this directory, fixed ones in `FIXED/`.
> The table below is the index; keep it current when a bug is filed or fixed.

**Next free id: BUG-016.**

## Index

| ID | Title | Severity | Status |
|----|-------|----------|--------|
| BUG-001 | [Child process hangs on early exit (CPU spin)](BUG-001-child-process-hangs-on-early-exit-cpu-spin.md) | 🟡 MEDIUM | **open** |
| BUG-002 | [An observing `onError` absorbs lifecycle hook errors](FIXED/BUG-002-an-observing-onerror-absorbs-lifecycle-hook-errors.md) | — | fixed 0.31.0, `7547bd4` |
| BUG-003 | [A spawner that fails leaves the spawn unsettled](FIXED/BUG-003-a-spawner-that-fails-leaves-the-spawn-unsettled.md) | — | fixed 0.32.1, `51404e8` |
| BUG-004 | [A message sent before the process is ready is swallowed](FIXED/BUG-004-a-message-sent-before-the-process-is-ready-is-swallowed.md) | — | fixed 0.32.0, `3cb5bd5` |
| BUG-005 | [A fifo reader can be closed before its first byte](FIXED/BUG-005-a-fifo-reader-can-be-closed-before-its-first-byte.md) | — | fixed 0.33.1, `f5ac3e9` |
| BUG-006 | [A hook's `this:` annotation erases the methods surface](FIXED/BUG-006-a-hook-s-this-annotation-erases-the-methods-surface.md) | — | fixed 0.35.2, `d31a585` |
| BUG-007 | [A remote child is shown under the far side's own name](FIXED/BUG-007-a-remote-child-is-shown-under-the-far-side-s-own-name.md) | 🟡 MEDIUM | fixed 0.37.1, `838f8d7` |
| BUG-008 | [A process on the far side cannot be looked up by name](FIXED/BUG-008-a-process-on-the-far-side-cannot-be-looked-up-by-name.md) | 🟡 MEDIUM | fixed 0.38.0, `73a26d9` |
| BUG-009 | [A frame that cannot be read takes the host process down](FIXED/BUG-009-a-frame-that-cannot-be-read-takes-the-host-down.md) | 🔴 HIGH | fixed 0.41.0, `5b23160` |
| BUG-010 | [A failed websocket open drops its cause](BUG-010-a-failed-websocket-open-drops-its-cause.md) | 🟡 MEDIUM | fixed in tree, unreleased |
| BUG-011 | [A wire closed by its own side tells no one](BUG-011-a-wire-closed-by-its-own-side-tells-no-one.md) | 🔴 HIGH | fixed in tree, unreleased |
| BUG-012 | [A durable actor with an empty log refuses its first request](FIXED/BUG-012-a-durable-actor-with-an-empty-log-refuses-its-first-request.md) | 🔴 HIGH | fixed in tree, unreleased |
| BUG-013 | [A hook that throws after the first yield leaves the process half alive](FIXED/BUG-013-a-hook-that-throws-after-the-first-yield-leaves-the-process-half-alive.md) | 🟡 MEDIUM | fixed in tree, unreleased |
| BUG-014 | [Stopped actors retain state, and exited children keep their adopt subscription](FIXED/BUG-014-stopped-actors-retain-state-and-exited-children-their-subscription.md) | 🟡 MEDIUM | fixed in tree, unreleased |
| BUG-015 | [A bundled plugin's children inherit a plugin marked non-inheritable](FIXED/BUG-015-a-bundled-plugins-children-inherit-a-non-inheritable-plugin.md) | 🔴 HIGH | fixed in tree, unreleased |

## Filing one

- take the next free id from the line above, then bump that line
- one file per bug: `BUG-0NN-short-slug.md`, starting `# BUG-0NN: <title>`
- add the rows as they become known: `**Found:**`, `**Symptom:**`, `**Root cause:**`,
  `**Fix:**`, `**Tests:**` — the detail is the point, it is why anyone reads this
- when it is fixed: move the file into `FIXED/` and say how in the Status column
  (release and, where there is one, the commit)
