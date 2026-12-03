# posipaki: An Instance, and Named Processes

> **Status**: In design. Decisions taken below; nothing implemented.

## Summary

A **posipaki instance** is the container an application's processes live in: a process registry, and the defaults a
plugin reads. `setActivePosipaki` makes one current, the way `setActivePinia` does, so a plugin needs no argument.
Named processes are a registry on the instance, and two plugins put an actor into it.

```ts
const posipaki = createPosipaki();
posipaki.register("router", router);     // refused when another process holds the name
posipaki.whereis("router");              // the handle, or null
posipaki.registered();                   // ["router"]
posipaki.unregister("router");           // the name is free; the process lives on

setActivePosipaki(posipaki);             // an application's shortcut; a test builds its own and never calls this
```

```ts
defineActor({ name: "router", plugins: [registerProcess] });          // as `router`
defineActor({ name: "router", plugins: [registerAs("the-router")] }); // as `the-router`
```

## The problem

A process is addressed by the handle somebody handed you, or by where it sits in the tree (`root:services:tickets`).
Both work while the caller and the process are wired together at construction; neither helps a caller that arrives
later — a tool, a console, a test — which wants "the router" and has no parent to ask.

The tree's answer is a path, and a path is a *position*, not a purpose: renaming or moving a process rewrites every
string that named it. Consumers work around this with module-level tables of their own — a map of running nodes keyed by
name, a `root:<name>` module handle — and that is the wart this proposal removes: one table, on the instance, with one
owner.

## The shape

`createPosipaki(options?)` answers a `PosipakiInstance`:

```ts
interface PosipakiInstance {
  register(name: string, process: AnyProcess): void;
  whereis(name: string): AnyProcess | null;
  registered(): string[];
  unregister(name: string): void;
}
```

`setActivePosipaki(instance)` and `getActivePosipaki()` are the pointer a plugin reads. An instance exists whether or
not it is active; being active is a convenience for an application that has one.

Both plugins are config transforms, as every plugin is:

- `registerProcess` — registers the actor under its `name`, in `setup`.
- `registerAs(name)` — the same, under a name of the caller's choosing.

Both drop the name in `afterEnd`. A name lives exactly as long as the process that holds it, which is what Erlang's
`register` means and what a reader will expect.

## Decisions

1. **The container is the instance, not the module.** Pinia's model: an instance is built by whoever needs one,
   `setActive` is the application's shortcut, and a test constructs its own and never sets it. That is what keeps a
   global from leaking between test cases.
2. **A process holds one name.** Registering it again under another name moves it: the old name goes, the new one
   stands. `register` on a name another process holds is refused with a sentence, because the caller is at fault and
   silence would hide it.
3. **The name dies with the process**, dropped in `afterEnd`. Nothing watches processes for this: the hook is already
   there, and the same hook serves both plugins.
4. **`registerProcess` registers under `spec.name`**, the name the definition already carries. A name containing a
   colon is refused, because a colon is the tree's separator and a name that looks like a path would be read as one.
5. **The registry is per instance.** Two instances are two namespaces; a process in one is not reachable by name in the
   other. Nothing is shared between them and nothing is module-level.

## What it does not do

- No distribution. A name is local to the instance; mirroring one to a node of another language is a subscriber in the
  package that speaks that protocol, not a feature here.
- No lifecycle. A name starts nothing and stops nothing; it is a lookup that answers a handle.
- No change to the tree. A path stays what it is; the registry sits beside it.
- No cross-instance lookup. `whereis` answers from its own instance only.

## Slices

1. `createPosipaki`, the registry and its four verbs, with tests: registration, refusal, the move, the drop on end.
2. `registerProcess` and `registerAs`, and a case for a plugin with no active instance: it must fail the start with a
   sentence rather than register nowhere.
3. The consumer that motivated this: the Erlang package forwards the instance's registrations to its node, so
   `registerAs("x")` is the only name syntax either side knows.

## Open

- **One registry per instance, or one per tree?** A tree is a scope already; an instance holding two trees would have
  either one flat namespace or two.
- **What else the instance holds.** The registry first, then the cluster and the spawner defaults a plugin reads — the
  two that would let the Erlang plugin stop taking a node argument.
- **`whereis` and a mirrored name.** Whether a mirrored registration answers a handle, which is local, or something
  that names its node as well, which is a different type.
