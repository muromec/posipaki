// ── defineActor — high-level actor wrapper ───────────────────────────────────
//
// Compiles a declarative config into an AsyncProcessFn.  Built on top of
// the existing runDispatchAsync / spawnAsync primitives.
//
import {
  type AsyncProcess,
  runDispatchAsync,
  spawnAsync,
  AnyProcess,
  INTERNAL_ADVANCE,
} from "./process.async.js";
import type {
  WithSender,
  SenderInfo,
  AsyncProcessFn,
  Message,
  ExitMessage,
  ForkSite,
  FrameChannel,
} from "./types.js";
import type {
  ActorDefinition,
  ActorConfig,
  ActorContext,
  MethodOptions,
  ActorMessages,
  HandlerOptions,
  HandlerFn,
  ReflectionOptions,
  AnyConfig,
  HidePrivate,
} from "./actor-types.js";
import { STOP_SENTINEL, PROPAGATE_SENTINEL, isInheritable } from "./actor-types.js";
import { ActorDecorated, type ActorPlugin, ActorReflection, callHook } from "./hooks.js";

export function defineMessages<OutMsg extends Message = Message>(): ActorMessages<OutMsg> {
  return undefined as unknown as ActorMessages<OutMsg>;
}

function hidePrivate<T>(value: T): HidePrivate<T> {
  if (value && typeof value === "object" && "private" in value && "public" in value) {
    return value.public as HidePrivate<T>;
  }
  return value as HidePrivate<T>;
}

function resolvePlugins(
  raw: ActorPlugin[] | ((parents: ActorPlugin[]) => ActorPlugin[]) | undefined,
  parentPlugins?: ActorPlugin[],
  addPlugins?: ActorPlugin[],
): ActorPlugin[] {
  // A plugin may say it does not travel to children: what a plugin does to the process it runs in is not a
  // fact about that process's children.  A child that names it itself, or gets it through `addPlugins`, still
  // has it — then somebody said so.
  const inherited = (parentPlugins ?? []).filter(isInheritable);
  const resolved = !raw ? [...inherited] : Array.isArray(raw) ? [...raw] : raw(inherited);

  // A plugin added for someone else's subtree is not a fact about one process: it travels to every
  // child.  One that says children must not inherit it therefore cannot be added this way — the two
  // statements contradict each other, and there is no reading of that which is not a surprise.
  for (const plugin of addPlugins ?? []) {
    if (!isInheritable(plugin)) {
      throw new Error(`'${plugin.name}' says children do not inherit it, so it cannot be added with addPlugins`);
    }
  }

  const combined = addPlugins ? [...resolved, ...addPlugins] : resolved;

  // Deduplicate by function name
  const seen = new Set<string>();
  return combined.filter((p) => {
    const name = p.name;
    if (!name) {
      console.warn("posipaki: plugin has no name, dedup won't work");
      return true;
    }
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

async function assembleActor<C>(
  config: C,
  plugins: ActorPlugin[],
  addPlugins?: ActorPlugin[],
): Promise<C> {
  // Work with the default ActorPlugin type internally, cast back on return
  let cur = config as AnyConfig;
  for (const p of plugins) {
    try {
      cur = await p(cur);
    } catch (e: unknown) {
      console.error(`[assembleActor] plugin "${p.name || "?"}" failed:`, e);
    }
  }
  cur.resolvedPlugins = plugins;
  if (addPlugins) cur.addPlugins = addPlugins;
  return cur as C;
}

export function defineActor<
  Args,
  InternalState,
  InMsg extends Message,
  OutMsg extends Message,
  Methods extends MethodOptions,
  Handlers extends HandlerOptions<InMsg>,
  ReflectionMethods extends ReflectionOptions,
>(
  config: ActorConfig<Args, InternalState, InMsg, OutMsg, Methods, Handlers, ReflectionMethods>,
): ActorDefinition<Args, InternalState, InMsg, OutMsg, ReflectionMethods> {
  // Weakly keyed by the process itself: a stopped process must not keep its context (and state) alive.
  const actorCtxMap = new WeakMap<
    object,
    ActorContext<Args, InternalState, InMsg, OutMsg, Methods, Handlers, ReflectionMethods>
  >();

  function makeRuntime(
    assembly: ActorConfig<Args, InternalState, InMsg, OutMsg, Methods, Handlers, ReflectionMethods>,
  ): AsyncProcessFn<Args, HidePrivate<InternalState>, InMsg, OutMsg> {
    return async function* (
      ctx,
      args,
    ): AsyncGenerator<HidePrivate<InternalState | null>, void, WithSender<InMsg>> {
      let done = false;
      let exitReason: unknown;
      let rawState: InternalState = undefined as unknown as InternalState;

      /**
       * End this actor, and write the reason down twice: the hooks (`beforeEnd`, `afterEnd`) read
       * the local copy, and the EXIT the parent receives carries it as well.  An exit that says
       * only *that* something ended leaves the parent to guess — and a stop that was agreed to, a
       * wire that closed (`CHANNEL_LOST`) and a child that finished are three different things to
       * whoever has to react.
       */
      const endWith = (reason: unknown, wake = false): void => {
        exitReason = reason;
        ctx.exitReason = reason;
        done = true;
        // The loop only re-reads `done` when it is resumed: an idle actor is
        // parked at its dispatch yield and would sit there forever.
        if (wake) ctx.wake();
      };

      const decorated = new Map();
      const actorCtx: ActorContext<
        Args,
        InternalState,
        InMsg,
        OutMsg,
        Methods,
        Handlers,
        ReflectionMethods & ActorReflection
      > = {
        ctx,
        instance: ctx.instance,
        // The process itself, as the ctx knows it: the same object this actor is being
        // run as, handed out by an actor that wants to be reached rather than named.
        self: ctx.self as unknown as ActorContext<
          Args,
          InternalState,
          InMsg,
          OutMsg,
          Methods,
          Handlers,
          ReflectionMethods & ActorReflection
        >['self'],
        ...((assembly.methods || {}) as Methods),
        ...((assembly.$decorate || {}) as ActorDecorated),
        reflection: {} as ReflectionMethods & ActorReflection,
        state: rawState,
        name: ctx.pname,
        id: ctx.id,
        async emit(msg: OutMsg) {
          await callHook(assembly.onEmit, undefined, actorCtx, msg, {
            fromName: ctx.pname,
            fromId: ctx.id,
          });
          ctx.toParent(msg);
        },
        agreeToStop() {
          endWith("stopped");
        },
        exit(reason: unknown) {
          endWith(reason, true);
        },
        $child: {} as Record<string, AnyProcess>,
        decorators: {},
        fork: async <A, S, IM extends Message, OM extends InMsg, R extends ReflectionOptions>(
          childActor: ActorDefinition<A, S, IM, OM, R>,
          childArgs?: A,
          forkOpts?: { name?: string; addPlugins?: ActorPlugin[] },
        ): Promise<AsyncProcess<A, HidePrivate<S>, IM, OM, R & ActorReflection>> => {
          let child: AsyncProcess<A, HidePrivate<S>, IM, OM, R & ActorReflection>;
          const childName =
            forkOpts?.name ?? childActor?.name ?? `child-${Object.keys(actorCtx.$child).length}`;
          const treeName = `${ctx.pname}:${childName}`;
          const childAddPlugins = [...(assembly.addPlugins || []), ...(forkOpts?.addPlugins || [])];
          child = await childActor.spawnAsChild(ctx, childArgs!, {
            name: treeName,
            parentPlugins: assembly.resolvedPlugins || [],
            ...(childAddPlugins.length ? { addPlugins: childAddPlugins } : {}),
          });
          actorCtx.$child[child.pname] = child as unknown as AnyProcess;
          return child;
        },
      };
      actorCtxMap.set(ctx.self, actorCtx);
      /**
       * Lifecycle hooks are the actor's own control flow: if one throws, the
       * state machine is half-applied, so the error is fatal — `onError` still
       * observes it (a logger logs it), but it cannot absorb it.  The actor goes
       * down and its parent still gets the EXIT, instead of staying up with
       * nothing left to do.
       *
       * Message hooks and handlers are not forced either way: they are called
       * with `onError` itself, and its *return value* decides — nothing means
       * "handled, carry on" (the default, and what an observing logger
       * returns), `propagateError()` means "not handled", and the actor goes
       * down with the same EXIT.
       */
      const hookErrorHandler = async (e: unknown): Promise<unknown> => {
        try {
          await assembly.onError?.call(actorCtx, e);
        } catch {
          // An error in the error handler must not mask the original one.
        }
        return PROPAGATE_SENTINEL;
      };
      ctx.afterExit = async () => {
        await callHook(assembly.afterEnd, hookErrorHandler, actorCtx, exitReason);
      };

      for (const [k, v] of decorated) {
        (actorCtx as Record<string, unknown>)[k] = v;
      }

      await callHook(
        assembly.beforeStart,
        hookErrorHandler,
        actorCtx as ActorContext<
          Args,
          never, // state not set yet
          InMsg,
          OutMsg,
          Methods,
          Handlers,
          ReflectionMethods & ActorReflection
        >,
      );

      if (assembly.setup) {
        rawState = await assembly.setup.call(
          actorCtx as ActorContext<
            Args,
            never, // break inference cycle here
            InMsg,
            OutMsg,
            Methods,
            Handlers,
            ReflectionMethods & ActorReflection
          >,
          args,
        );
      } else {
        rawState = null as InternalState;
      }
      actorCtx.state = rawState;
      yield hidePrivate(rawState);
      await callHook(assembly.afterStart, hookErrorHandler, actorCtx);

      yield* runDispatchAsync<WithSender<InMsg | ExitMessage>>(
        ctx.pname,
        async (stamped) => {
          const [msg, sender] = stamped;
          if (msg.type === INTERNAL_ADVANCE) return; // framework traffic, not a message
          if (msg.type === "STOP") {
            if (assembly.onStopRequested) {
              await callHook(assembly.onStopRequested, hookErrorHandler, actorCtx);
              // Hook may call agreeToStop(). If not, actor keeps running.
            } else {
              endWith("stopped");
            }
            return;
          }
          if (msg.type === "EXIT") {
            // FIXME: process name are user-specified
            // and should not be used for indexing so
            // we don't get into name conflicts
            const childName = sender.fromName;
            if (childName && actorCtx.$child[childName]) {
              delete actorCtx.$child[childName];
            }
            await callHook(
              assembly.onChildExit,
              hookErrorHandler,
              actorCtx,
              childName,
              msg as ExitMessage,
              (msg as ExitMessage).reason,
            );
            // Orphan policy: a child that exits may leave still-running
            // grandchildren behind (see ctx-orphans / orphan-policy).
            const orphans = (msg as ExitMessage).orphans;
            if (orphans && orphans.length > 0) {
              for (const orphan of orphans) {
                // Default when no hook is defined: hard-kill the orphan.
                const decision = assembly.onOrphan
                  ? await callHook(assembly.onOrphan, hookErrorHandler, actorCtx, orphan)
                  : "force-stop";
                if (decision === "adopt") {
                  ctx.adopt(orphan);
                  const idx = ctx.orphans.indexOf(orphan);
                  if (idx >= 0) ctx.orphans.splice(idx, 1);
                  actorCtx.$child[orphan.pname] = orphan;
                } else if (decision === "force-stop") {
                  orphan.forceStop({ cascade: true });
                  const idx = ctx.orphans.indexOf(orphan);
                  if (idx >= 0) ctx.orphans.splice(idx, 1);
                } else if (decision === "unparent") {
                  orphan.unparent();
                }
                // 'leave' (or undefined) → do nothing; it propagates on exit.
              }
            }
          }
          let hookStopped = false;
          if (msg.type !== "STOP" && msg.type !== "EXIT" && assembly.onMessage) {
            const result = await callHook(
              assembly.onMessage,
              assembly.onError,
              actorCtx,
              msg as InMsg,
              sender,
            );
            if (result === STOP_SENTINEL) hookStopped = true;
          }
          if (msg.type !== "STOP" && !hookStopped) {
            const handler =
              ((assembly.handlers || ({} as Handlers))[
                msg.type as keyof Handlers
              ] as HandlerFn<InMsg>) || assembly.onUnhandled;

            await callHook(handler, assembly.onError, actorCtx, msg as InMsg, sender);
          }
        },
        () => done,
      );

      await callHook(assembly.beforeEnd, hookErrorHandler, actorCtx, exitReason);
    };
  }

  type ReflectableProcess = {
    id: symbol;
    $reflection: Record<string, Function>;
  };
  function attachReflection(
    proc: ReflectableProcess,
    reflectionMethods: ReflectionMethods | undefined,
  ): void {
    const actorCtx = actorCtxMap.get(proc);
    if (actorCtx) {
      // One object under two names: the surface the handle exposes as
      // `$reflection` and the one the actor's own hooks see as `reflection`.
      // Handing the same object to both is what lets a method be added after
      // assembly — the first caller that needs that is a remote peer saying
      // which methods it can answer.
      proc.$reflection = actorCtx.reflection as unknown as Record<string, Function>;
    }
    if (!reflectionMethods) return;
    const refl = proc.$reflection as Record<string, Function>;
    // The declared contract is `ReflectionMethod`, whose parameters are `never`
    // because nothing is called through it; this is the one place that calls
    // what it describes.
    const written = Object.entries(reflectionMethods) as Array<
      [string, (...args: unknown[]) => unknown]
    >;
    for (const [k, m] of written) {
      // A promise whatever the method was written as, so a caller reads the same
      // call the same way whether the actor is here or behind a wire.
      refl[k] = async (...args: unknown[]) => await m.apply(actorCtx, args);
    }
  }

  return {
    fn: makeRuntime(config),
    name: config.name,
    pvtPluginsRaw: config.plugins,
    inMessages: config.inMessages,
    outMessages: config.outMessages,
    async spawn(
      args: Args,
      opts?: {
        name?: string;
        toParent?: (msg: OutMsg, from: SenderInfo) => void;
        addPlugins?: ActorPlugin[];
        parentName?: string | null;
        parentId?: symbol | null;
        /** The connection this process holds: what `ctx.connection` reads.  Stated where the
         *  connection is made, so the process has it from `setup` on. */
        connection?: FrameChannel | null;
        /**
         * Resolve only once the initial state is available.  Default `true`:
         * a spawned process is safe to send to when `spawn()` returns.  Pass
         * `false` for the raw handle — the caller then has to `await
         * proc.ready()` itself before sending anything it wants handled.
         */
        awaitReady?: boolean;
      },
    ): Promise<
      AsyncProcess<
        Args,
        HidePrivate<InternalState>,
        InMsg,
        OutMsg,
        ReflectionMethods & ActorReflection
      >
    > {
      const plugs = resolvePlugins(config.plugins, undefined, opts?.addPlugins);
      const assembly = await assembleActor(config, plugs, opts?.addPlugins);
      const runtime = makeRuntime(assembly);
      const proc = spawnAsync(
        runtime,
        opts?.name ?? assembly.name ?? "actor",
        opts?.toParent,
        opts?.parentName,
        opts?.parentId,
        opts?.connection,
      )(args);
      attachReflection(proc, assembly.$reflectionMethods as ReflectionMethods);
      if (opts?.awaitReady !== false) await proc.ready();
      return proc as AsyncProcess<
        Args,
        HidePrivate<InternalState>,
        InMsg,
        OutMsg,
        ReflectionMethods & ActorReflection
      >;
    },
    async spawnAsChild(
      ctx: ForkSite,
      args: Args,
      opts?: {
        name?: string;
        parentPlugins?: ActorPlugin[];
        addPlugins?: ActorPlugin[];
      },
    ) {
      const plugs = resolvePlugins(config.plugins, opts?.parentPlugins, opts?.addPlugins);
      const assembly = await assembleActor(config, plugs, opts?.addPlugins);
      const runtime = makeRuntime(assembly);
      const proc = ctx.fork(runtime, opts?.name ?? assembly.name ?? "child")(args);
      attachReflection(proc, assembly.$reflectionMethods as ReflectionMethods);
      return proc as AsyncProcess<
        Args,
        HidePrivate<InternalState>,
        InMsg,
        OutMsg,
        ReflectionMethods & ActorReflection
      >;
    },
  };
}
