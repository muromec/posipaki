# posipaki: An Instance, and Named Processes

> **Status**: Slices 1 to 3 built 2026-12-04: the instance, made on the first spawn and carried into every fork;
> the registry it holds, with `whois` for a caller outside any process; and the two plugins that take a
> name. The cluster is not built.

## Summary

A **posipaki instance** is the container a tree of processes lives in: a registry of names, and later the cluster the
tree speaks to. One is made the first time anything is spawned, so an application that never thinks about instances has
one anyway.

The running process is handed its instance when it starts, and every fork it makes shares that one. A plugin takes a name
through the process it runs in, `this.instance.registry`, never through a lookup of what is active.

`createPosipaki` and `setActivePosipaki` exist for one caller: a test's global `beforeEach`, which builds a fresh instance
so that one case cannot see the names another left.

## The problem

A process is addressed by the handle somebody handed you, or by where it sits in the tree (`root:services:tickets`).
Both work while the caller and the process are wired together at construction. Neither helps a caller that arrives later
(a tool, a console, a test), which wants "the router" and has no parent to ask.

The tree's answer is a path, and a path is a position, not a purpose: renaming or moving a process rewrites every string
that named it. Consumers work around this with tables of their own, a map of running nodes keyed by name, or a
`root:<name>` module handle. That is the wart: one table, on the instance, with one owner.

## The shape

The registry is its own object and owns the verbs. The instance holds it.

```ts
// registry.ts
interface Registry {
  register(name: string, process: AnyProcess): void;
  whois(name: string): AnyProcess | null;
  registered(): string[];
  unregister(name: string): void;
}

// instance.ts
interface PosipakiInstance {
  readonly registry: Registry;
  // later: readonly cluster
}

createPosipaki(): PosipakiInstance;    // builds one; nothing is active
setActivePosipaki(instance): void;     // a test's global beforeEach: build, then set
activePosipaki(): PosipakiInstance;    // the current one, made on first call

whois(name: string): AnyProcess | null; // the active instance's registry, for a caller outside any process
```

A spawn resolves the instance once. If none is active it makes one and sets it, and the process it starts is handed that
instance in its context:

```ts
interface ProcessCtx<…> {
  readonly instance: PosipakiInstance;
}
```

The context is the inner surface, what the running process knows about itself. The handle another process holds
(`AsyncProcess`) keeps no instance, as it keeps no args.

A fork gives its child the forking process's instance, not whatever is active at that moment. One tree therefore lives in
one instance, and a test that swaps the instance between two spawns gets two trees in two instances, never one tree split
across two.

Two plugins put an actor into the registry, both through `this.instance`:

```ts
defineActor({ name: "router", plugins: [registerProcess] });          // as `router`
defineActor({ name: "router", plugins: [registerAs("the-router")] }); // as `the-router`
```

`registerProcess` takes the name the process is started with; `registerAs` takes the caller's. Both take the name in
`afterStart` and free it in `afterEnd`, on the inner surface, so the drop reaches the same instance the registration
went into. A name the registry refuses ends the actor: the plugin calls `exit` with the refusal, and the process does
not run unnamed. A name another process holds, and a colon, are both refusals of that kind.

## Decisions

1. **The container is the instance, not the module.** It is made on the first spawn, so having one costs an application
   nothing. `createPosipaki` and `setActivePosipaki` are the test lever, and a test that skips its `beforeEach` inherits
   the registry of whatever ran before it.
2. **The registry owns the verbs; the instance holds the registry.** A caller outside a process reaches it as
   `activePosipaki().registry`, or with `whois`; a plugin reaches it as `this.instance.registry`.
3. **The instance is fixed at spawn and shared at fork.** A process registers into the instance it was born in; a fork
   hands its child the same one.
4. **A process holds one name.** Registering it again under another name moves it: the old name goes, the new one stands.
   `register` on a name another process holds is refused with a sentence naming the holder, because the caller is at
   fault and silence would hide it.
5. **The name dies with the process**, dropped in `afterEnd`.
6. **A name containing a colon is refused.** A colon is the tree's separator, and a name that reads as a path would be
   read as one.

## What it does not do

- No distribution. A name is local to the instance; mirroring one to a node of another language is a subscriber in the
  package that speaks that protocol.
- No lifecycle. A name starts nothing and stops nothing; it is a lookup that answers a handle.
- No change to the tree. A path stays what it is; the registry sits beside it.
- No cross-instance lookup. `whois` answers from the active instance only.

## Slices

1. Built 2026-12-04: the instance itself. `createPosipaki`, `setActivePosipaki`, `activePosipaki`; `ctx.instance`,
   resolved at the first spawn and handed to every fork. The tests are three real actors: a first spawn making an
   instance that later spawns share, a test's instance standing until it is replaced, and a fork keeping its parent's
   instance while another is active.
2. Built 2026-12-04: the registry, `src/registry.ts`, held by the instance and reached from a process as
   `this.instance.registry`, plus `whois` for a caller that holds no instance. Seven cases over real actors: a name
   answers its process, refusal, the move, freeing, a colon refused, the registry reached from a running process, and
   `whois` against the active instance.
3. Built 2026-12-04: `src/plugins/register.ts`, `registerProcess` and `registerAs`, taking the name in `afterStart` and
   freeing it in `afterEnd`. Five cases over real actors: the name taken and freed, an actor without the plugin left
   out, a held name ending the actor, and a colon ending it. Proven to discriminate: without the drop both registration
   cases fail, and without the `exit` both refusals hang the actor instead of ending it.

## Open

- **What else the instance holds.** The cluster next, then the spawner defaults.
- **`whois` and a mirrored name.** Whether a registration mirrored to another node answers a handle, which is local, or
  something that names its node as well, which is a different type.
