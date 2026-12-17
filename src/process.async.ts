import { defer, makeWaiter, debugLog, withTimeout } from "./util.js";
import type { DeferredCall, Waiter } from "./util.js";
import type {
  Message,
  WithSender,
  SenderInfo,
  ExitMessage,
  StopMessage,
  FrameChannel,
  ProcessCtx,
  AsyncProcessFn,
  ProcessFn,
} from "./types.js";
import { asyncify } from "./adapters.js";
import { activePosipaki, type PosipakiInstance } from "./instance.js";

// ---- types ------------------------------------------------------------------

/** An async iterator over process state. Receives `WithSender<InMessage | StopMessage>`. */
type AsyncProcessGenerator<ProcessState, InMessage extends Message> = AsyncGenerator<
  ProcessState | null,
  void,
  WithSender<InMessage | StopMessage>
>;

type NotifyFn = () => void;

/**
 * Framework-internal traffic: a message no actor ever sees.  Used to resume the
 * generator without delivering anything — `start()` uses it to move past the
 * initial yield, and `wake()` to give a parked dispatch loop one chance to
 * notice that it is done.  Actors skip it before any hook or handler runs.
 */
export const INTERNAL_ADVANCE = "__ADVANCE__";

/** Sender stamp for the messages above. */
const internalSender = (): SenderInfo => ({
  fromName: "__internal__",
  fromId: Symbol("__internal__"),
});

// ---- runDispatchAsync -------------------------------------------------------

type AsyncReducer<M> = (msg: M) => Promise<void>;
type ReadyFn = () => boolean;

/**
 * Async equivalent of `runDispatch`. Loops, yielding `null` and feeding
 * each incoming message to an `async` reducer. Exits when `readyFn()`
 * returns true.
 */
export async function* runDispatchAsync<M>(
  name: string,
  fn: AsyncReducer<M>,
  readyFn: ReadyFn = () => false,
  debugLevel = false,
): AsyncGenerator<null, void, M> {
  let msg: M;
  while (!readyFn()) {
    msg = yield null;
    debugLog(debugLevel, "msg", name, " <- ", msg);
    await fn(msg);
  }
}

// ---- AsyncProcess -----------------------------------------------------------

/** A subscriber to this process's message channel: receives the message and
 *  its sender separately (not a `WithSender` tuple). */
type MessageCallback<M extends Message> = (msg: M, from: SenderInfo) => void;

/** How long a parent waits for a child to stop before continuing shutdown. */
const CHILD_STOP_TIMEOUT_MS = 1_000;

/** Who sent a message, as a `SenderInfo`: a process is stamped with its name and its symbol. */
function senderOf(from: SenderInfo | AnyProcess | undefined): SenderInfo | undefined {
  if (from === undefined || "fromName" in from) return from;
  return { fromName: from.pname, fromId: from.id };
}

/**
 * A process driven by an async generator. Functionally identical to
 * {@link Process} but supports `await` inside reducers.
 *
 * Messages are processed **one at a time** — if a tick is already
 * in-flight, new messages are buffered and processed when the current
 * tick completes.
 */
export class AsyncProcess<
  Args,
  State,
  InMessage extends Message,
  OutMessage extends Message,
  ReflectionMethods extends object,
> {
  /** Reflection methods.  Empty by default — defineActor fills in configured
   *  methods, each wrapped so calling one answers with a promise whatever the
   *  method was written as. */
  $reflection: ReflectionMethods = {} as ReflectionMethods;
  /** The generator this process runs, with its arguments open.
   *
   *  A process is given its args once, at `start`, and never again, so they are not part of what a handle promises:
   *  the field names none, which is also what lets every process fit `AnyProcess`. */
  pgenerator: AsyncProcessFn<unknown, State, InMessage, OutMessage>;
  pname: string;
  /**
   * The connection this process holds, or null.  Its own fact, like `pname`: read through
   * `ctx.connection` and set where the connection is made — at spawn (`{ connection }`),
   * or by the process itself when it opens one.
   */
  connection: FrameChannel | null = null;
  /** The subscriber list is stored with the out-message type erased: a process declaring no out-messages holds
   *  `MessageCallback<never>` callbacks, and a list typed by `OutMessage` would make such a process unassignable to
   *  `AnyProcess`. What is stored is what it is — callbacks the process calls with its own messages. */
  private messageSubscribers: Array<MessageCallback<any>> = [];
  id: symbol;
  /** The instance this process was started in.  A fork hands its own down, so it never re-reads the
   *  active pointer: a tree lives in one instance however the current one moves. */
  private pvtInstance!: PosipakiInstance;
  state: State | null;
  /**
   * Why it ended, when it said: what `exit(reason)` was given, or `"stopped"` for a stop it agreed to.  `undefined` for a
   * process that ran to its end on its own.  A supervisor reads it to know what a child said about its own end.
   */
  exitReason: unknown;

  private current: AsyncProcessGenerator<State, InMessage> | null = null;
  /** Every buffered message carries sender provenance. */
  private buffer: Array<WithSender<InMessage | StopMessage>> = [];
  private nextTick: DeferredCall | null = null;
  /** Child processes forked from this one (any fork method). */
  children: Array<AsyncProcess<unknown, unknown, Message, Message, {}>> = [];
  /** Children inherited from a child that exited (see ctx-orphans proposal). */
  orphans: Array<AsyncProcess<unknown, unknown, Message, Message, {}>> = [];
  private stateSubscribers: Array<NotifyFn> = [];
  /** Unsubscribe handles for outgoing message subscriptions (monitor only). */
  private pvtOutgoingSubscriptions: Array<() => void> = [];
  /** Unsubscribe handles for adopt (ownership) subscriptions, keyed by child id. */
  private pvtAdoptUnsubs: Map<symbol, () => void> = new Map();
  /** Live buffer while this process is an unowned orphan mid-handoff. */
  private pvtPending: Array<WithSender<Message>> | null = null;
  /** Unsubscribe for the collector currently buffering into pvtPending. */
  private pvtCollectorUnsub: (() => void) | null = null;
  private exitWaiter: Waiter;
  private pvtIsPaused: boolean = false;
  private pvtDead: boolean = false;
  /**
   * Set once the initial state exists.  An actor whose start failed never got
   * one: it is dead on arrival, and its end-of-life hooks must not run against
   * a state that never arrived (see `pvtStartFailed`).
   */
  private pvtStarted: boolean = false;
  private pvtTickInProgress: boolean = false;
  /** True once the initial state has been delivered and `start()` has advanced
   *  the generator into its dispatch loop.  Until then no tick may run: the
   *  generator is still suspended at the initial yield, which belongs to
   *  `start()` and would swallow a message handed to it (see `start()`). */
  private pvtDispatchLive: boolean = false;
  private pvtWaiters: number = 0;
  private pvtReady!: Waiter;
  private pvtResolveReady!: () => void;

  constructor(
    fn: AsyncProcessFn<Args, State, InMessage, OutMessage>,
    pname: string,
    toParent?: MessageCallback<OutMessage>,
  ) {
    // The argument of the stored function pointer is erased on purpose.
    // Nothing ever reassigns the pointer.
    // This is what lets a process whose args are wider than `Args` be assigned to `AsyncProcess<Args>`.
    this.pgenerator = fn as unknown as AsyncProcessFn<unknown, State, InMessage, OutMessage>;
    this.pname = pname;
    if (toParent) this.messageSubscribers.push(toParent);
    this.id = Symbol(pname);
    this.state = null;
    this.exitWaiter = makeWaiter();
    this.pvtReady = makeWaiter();
    this.pvtResolveReady = this.pvtReady.resolve;
    // `ready()` carries a failed start to whoever awaited it.  A caller that
    // never awaited it must not turn that into an unhandled rejection.
    void this.pvtReady.promise.catch(() => {});
  }

  /** Compact handle for `util.inspect` — actor state often holds process
   *  references, and dumping the internals would be unreadable. */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `AsyncProcess<${this.pname}>`;
  }

  /** Promise that resolves once the initial state is available. */
  ready(): Promise<void> {
    return this.pvtReady.promise;
  }

  // ---- lifecycle ------------------------------------------------------------

  /**
   * Kick off the async generator. The first `yield` sets the initial
   * state; for async generators this happens in a microtask.
   */
  start(
    arg0: Args,
    parentName?: string | null,
    parentId?: symbol | null,
    instance?: PosipakiInstance,
  ) {
    // The instance is a birth fact: a fork passes its own, so only a process started from outside
    // reads the active one.
    this.pvtInstance = instance ?? activePosipaki();
    const selfCtx: SenderInfo = { fromName: this.pname, fromId: this.id };

    const proc = this;
    const ctx: ProcessCtx<Args, State, InMessage, OutMessage> = {
      pname: this.pname,
      id: this.id,
      instance: this.pvtInstance,
      self: this,
      parentName: parentName ?? null,
      parentId: parentId ?? null,
      get connection() {
        return proc.connection;
      },
      set connection(value: FrameChannel | null) {
        proc.connection = value;
      },
      fork: this.fork.bind(this),
      forkSync: this.forkSync.bind(this),
      children: this.children,
      orphans: this.orphans,
      adopt: this.adopt.bind(this),
      monitor: this.monitor.bind(this),
      sendSelf: (msg) => {
        this.send([msg, selfCtx]);
      },
      wake: () => {
        this.pvtWake();
      },
      toParent: (msg) => {
        this.messageSubscribers.forEach((cb) => cb(msg as OutMessage, selfCtx));
      },
      notify: () => {
        this.notify();
      },
    };

    this.current = this.pvtWatchExit(ctx, arg0);
    void this.current.next().then(
      (ret: IteratorResult<State | null, void>) => {
      this.state = ret.value ?? null;
      this.pvtStarted = true;
      this.pvtResolveReady();
      if (ret.done) {
        this.exitWaiter.resolve();
        return;
      }
      // Advance past the initial yield so the pvtWatchExit generator
      // runs its finally block (EXIT/STOP) and the inner generator
      // enters its dispatch loop.
      const advance: WithSender<InMessage | StopMessage> = [
        { type: INTERNAL_ADVANCE } as InMessage,
        internalSender(),
      ];
      // Only now may a tick feed the generator.  Anything that arrived while
      // we were still setting up waited in the buffer: no tick is pending for
      // it (they were all held back), so schedule one.
      this.pvtDispatchLive = true;
      this.pvtEatResult(this.current!.next(advance));
      if (this.buffer.length > 0) this.pvtScheduleTick();
      },
      // The generator threw before its first yield: setup() — or a hook that
      // runs before it — failed, so there is no state and nothing to dispatch.
      (e: unknown) => this.pvtStartFailed(e),
    );
    return this;
  }

  /**
   * The process never started: its first `next()` rejected before any state existed.  The failure is
   * the outcome, so `ready()` carries it — `spawn()` waits on `ready()`, which is what turns a spawner
   * that fails into a spawn that fails, with its own error intact.
   */
  private pvtStartFailed(e: unknown): void {
    this.pvtReady.reject(e);
    this.pvtCrashed(e);
  }

  /**
   * The process's generator threw.  Two paths arrive here: a start that failed before its first yield,
   * and a process that was running and then threw (`afterStart`, or a message nothing handled).  The
   * process is over either way, so its waiters settle and a message sent afterwards is dropped rather
   * than buffered for a loop that no longer exists.
   */
  private pvtCrashed(e: unknown): void {
    if (this.pvtDead) return;
    this.pvtDead = true;
    // Abandon the generator: it is already finished (it threw), but nothing may tick it again.
    this.current = null;
    this.buffer.length = 0;
    this.nextTick?.cancel();
    this.nextTick = null;
    this.pvtUnsubscribeAll();
    this.pvtFailed(e);
  }

  /** Wrap the user's generator so EXIT/STOP logic fires on completion. */
  private async *pvtWatchExit(
    ctx: ProcessCtx<Args, State, InMessage, OutMessage>,
    arg0: Args,
  ): AsyncProcessGenerator<State, InMessage> {
    try {
      yield* this.pgenerator(ctx, arg0);
    } finally {
      // Cascade: stop every child (nice) and collect the refusers as orphans.
      const orphans: Array<AnyProcess> = [...this.orphans];
      const parentSender: SenderInfo = { fromName: this.pname, fromId: this.id };
      const stopPromises = this.children.map(async (child) => {
        const stopped = await child.stop({ from: parentSender });
        if (!stopped) {
          orphans.push(child);
          console.warn(
            `posipaki: child "${child.pname}" did not stop within ${CHILD_STOP_TIMEOUT_MS}ms; continuing shutdown`,
          );
        }
      });

      await Promise.all(stopPromises);
      // Hand surviving children and inherited orphans up to the parent for adoption (see ctx-orphans proposal).
      // In-process only.
      this.pvtPrepareHandoff(orphans);
      // Why it ended, when it said: a stop that was agreed to is not the news a wire that went
      // away is (`CHANNEL_LOST`), and neither is a child that finished what it was for.
      this.exitReason = ctx.exitReason;
      ctx.toParent({
        type: "EXIT",
        ...(ctx.exitReason === undefined ? {} : { reason: ctx.exitReason }),
        orphans,
      });
      // Unsubscribe from children/monitored processes so a dead parent
      // doesn't keep receiving their messages (handoff collectors stay on the orphans).
      this.pvtUnsubscribeAll();
      // An actor that never got a state never started, and `afterEnd` is handed
      // a context whose state is typed as present: running it there means every
      // implementation that reads `this.state` trips over an undefined one —
      // and swaps the caller's error for its own TypeError.
      if (ctx.afterExit && this.pvtStarted) await ctx.afterExit();
    }
  }

  // ---- fork -----------------------------------------------------------------

  fork<ChildArgs, ChildState, ChildIM extends Message, ChildOM extends Message>(
    fn: AsyncProcessFn<ChildArgs, ChildState, ChildIM, ChildOM>,
    pname: string,
  ): (args: ChildArgs) => AsyncProcess<ChildArgs, ChildState, ChildIM, ChildOM, {}> {
    return (args: ChildArgs) => {
      const child = new AsyncProcess<ChildArgs, ChildState, ChildIM, ChildOM, {}>(fn, pname);
      this.adopt(child);
      child.start(args, this.pname, this.id, this.pvtInstance);
      return child;
    };
  }

  forkSync<ChildArgs, ChildState, ChildIM extends Message, ChildOM extends InMessage>(
    fn: ProcessFn<ChildArgs, ChildState, ChildIM, ChildOM>,
    pname: string,
  ): (args: ChildArgs) => AsyncProcess<ChildArgs, ChildState, ChildIM, ChildOM, {}> {
    return this.fork(asyncify(fn), pname);
  }

  // ---- message processing ---------------------------------------------------

  /**
   * Give a parked dispatch loop one chance to notice a flag that was set from
   * outside it.  Clearing `done` is not enough on its own: an idle process is
   * suspended at its dispatch yield, and nothing re-reads the flag until
   * something resumes it.  A stop that arrives as a message (STOP) resumes the
   * loop by itself; this is for the paths that do not.
   */
  pvtWake(): void {
    if (this.pvtDead || !this.pvtDispatchLive) return;
    // The loop is running right now: it re-checks the flag as soon as the
    // reducer returns, so a wake-up message would only sit in the buffer.
    if (this.pvtTickInProgress) return;
    this.send([{ type: INTERNAL_ADVANCE } as InMessage, internalSender()]);
  }

  protected async pvtTick(): Promise<void> {
    // A message that arrives before the initial state is delivered is kept in
    // the buffer, not fed to the generator: the generator is still suspended at
    // its initial yield, and the value sent to that yield is discarded — the
    // message would be lost and `start()`'s advance would take its place.
    if (!this.current || !this.pvtDispatchLive || this.pvtTickInProgress) return;

    this.pvtTickInProgress = true;
    try {
      let msgAndSender: WithSender<InMessage | StopMessage> | undefined;
      let ret: IteratorResult<State | null, void> | null = null;
      while ((msgAndSender = this.buffer.shift()) !== undefined) {
        ret = await this.pvtSafeNext(msgAndSender);
        if (!ret || ret.done) break;
      }
      this.notify();
      this.pvtEatResult(ret);
    } catch (e) {
      this.pvtCrashed(e);
    } finally {
      this.pvtTickInProgress = false;
    }
  }

  /** Call `.next()` and redirect unhandled rejections. */
  private async pvtSafeNext(
    msgAndSender: WithSender<InMessage | StopMessage>,
  ): Promise<IteratorResult<State | null, void> | null> {
    try {
      return await this.current!.next(msgAndSender);
    } catch (e) {
      this.pvtCrashed(e);
      return { done: true, value: undefined };
    }
  }

  private pvtEatResult(
    ret: IteratorResult<State | null, void> | Promise<IteratorResult<State | null, void>> | null,
  ): void {
    if (!ret) return;
    Promise.resolve(ret).then(
      (r) => {
        if (r.done) {
          this.exitWaiter.resolve();
        }
      },
      // A generator that threw after its first yield: `afterStart` and everything the dispatch loop
      // runs.  Nothing else hears that rejection, so the process is ended here.
      (e) => this.pvtCrashed(e),
    );
  }

  /** Broadcast a message to all children. */
  toAllChildren(msg: Message): void {
    const stamp: SenderInfo = { fromName: this.pname, fromId: this.id };
    this.children.forEach((p) => p.send([msg, stamp] as WithSender<Message>));
  }

  /** Stamp and enqueue a message from a named sender, or from a process: a shallow ref has only a pid to offer. */
  send(msg: InMessage | StopMessage, from?: SenderInfo | AnyProcess): void;
  /** Enqueue a pre-stamped message (internal: fromChild, toAllChildren). */
  send(msgAndSender: WithSender<InMessage | StopMessage>): void;
  send(
    msgOrTuple: InMessage | StopMessage | WithSender<InMessage | StopMessage>,
    from?: SenderInfo | AnyProcess,
  ): void {
    if (this.pvtDead) return;
    if ("type" in msgOrTuple) {
      this.buffer.push([msgOrTuple as InMessage | StopMessage, senderOf(from) as SenderInfo]);
    } else {
      this.buffer.push(msgOrTuple as WithSender<InMessage | StopMessage>);
    }
    this.pvtScheduleTick();
  }

  /**
   * Synchronously flush the buffer. For sync processes use {@link Process.tick};
   * for async processes this is **not guaranteed** to process everything
   * immediately if reducers contain `await`. Prefer `send()` + `await proc.wait()`.
   */
  tick(): void {
    this.nextTick?.flush();
    this.nextTick = null;
  }

  private pvtScheduleTick(): void {
    if (this.pvtIsPaused || this.pvtDead) return;

    this.nextTick?.cancel();
    this.nextTick = defer(() => {
      this.nextTick = null;
      void this.pvtTick();
    });
  }

  // ---- subscribers ----------------------------------------------------------

  notify(): void {
    this.stateSubscribers.forEach((f) => f());
  }

  get isListenedTo(): boolean {
    return this.stateSubscribers.length > 0;
  }

  subscribe(channel: "message", cb: MessageCallback<OutMessage>): () => void;
  subscribe(channel: "state", cb: NotifyFn): () => void;
  /** @deprecated Use `subscribe("state", cb)`. */
  subscribe(cb: NotifyFn): () => void;
  subscribe(
    channelOrCb: "message" | "state" | NotifyFn,
    cb?: MessageCallback<OutMessage> | NotifyFn,
  ): () => void {
    if (typeof channelOrCb === "function") {
      return this.subscribe("state", channelOrCb);
    }
    if (channelOrCb === "message") {
      const fn = cb as MessageCallback<OutMessage>;
      this.messageSubscribers.push(fn);
      return () => this.pvtUnsubscribe(this.messageSubscribers, fn);
    }
    const fn = cb as NotifyFn;
    this.stateSubscribers.push(fn);
    return () => this.pvtUnsubscribe(this.stateSubscribers, fn);
  }

  private pvtUnsubscribe<T>(list: Array<T>, fn: T): void {
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  // ---- pause / resume -------------------------------------------------------

  /**
   * Freeze dispatch: no further ticks are scheduled, so the process stops
   * *processing* incoming messages.  This is half-working as a "quiesce"
   * primitive — it does not stop the process from *emitting* via async
   * callbacks (timers, fetch) that bypass the dispatch loop.
   */
  pause(): void {
    this.nextTick?.cancel();
    this.nextTick = null;
    this.pvtIsPaused = true;
  }

  resume(): void {
    this.pvtIsPaused = false;
    this.pvtScheduleTick();
  }

  /**
   * Hard-kill this process: abandon the generator without running its
   * `finally` (no EXIT, no STOP cascade), drop the inbox and observers,
   * unsubscribe from children/monitors, and settle `wait()`/`ready()`.
   *
   * There is nothing to observe afterward — callers remove the process from
   * their `children`/`orphans` lists imperatively.  Does not cascade to this
   * process's own children; they are abandoned (force-stop them separately if
   * owned).
   *
   * Best-effort: an idle generator (suspended at `yield`) is abandoned
   * cleanly; a generator mid-`await` completes its `finally` when that await
   * settles, because JS offers no way to cancel a pending promise.
   */
  forceStop(opts?: { cascade?: boolean }): void {
    if (this.pvtDead) return;
    this.pvtDead = true;

    // Abandon the generator so its finally block never runs.
    this.current = null;

    // Drop the inbox and stop scheduling.
    this.buffer.length = 0;
    this.nextTick?.cancel();
    this.nextTick = null;

    // Release incoming observers and outgoing subscriptions.
    this.messageSubscribers.length = 0;
    this.stateSubscribers.length = 0;
    this.pvtUnsubscribeAll();
    // Drop any handoff state this process carried as an unowned orphan.
    this.unparent();

    // Settle waiters.
    this.pvtResolveReady();
    this.exitWaiter.resolve();

    if (opts?.cascade) {
      // Stop the children too, starting with the nice stop (fire-and-forget:
      // the hard kill itself does not block on their graceful exit).
      const selfSender: SenderInfo = { fromName: this.pname, fromId: this.id };
      for (const child of this.children) {
        void child.stop({ force: true, from: selfSender }).catch(() => {});
      }
    }
  }

  /**
   * Stop this process.  Sends STOP (the nice way — the generator cooperates
   * and its `finally` runs) and awaits on a best-effort basis.
   *
   * With `{ force: true }`, when the process refuses (does not exit within the
   * timeout) it escalates: fires `generator.return()` *without awaiting* (throw
   * the generator away for GC to find), cascades to children with the same
   * ladder, then hard-kills itself.
   *
   * Resolves `true` if the process stopped (gracefully or forced), `false` if
   * it refused and `force` was not requested.
   */
  async stop(opts?: { force?: boolean; from?: SenderInfo }): Promise<boolean> {
    if (this.pvtDead) return true;

    this.send({ type: "STOP" } as StopMessage, opts?.from);

    try {
      await withTimeout(this.wait(), CHILD_STOP_TIMEOUT_MS, "stop");
      return true;
    } catch (e) {
      if ((e as Error)?.message !== "Timeout:stop") throw e;
      // refused to stop within the timeout
    }

    if (!opts?.force) return false;

    // Escalate: give the finally a chance to run (fire-and-forget), but do not
    // block on it — the process may be stuck awaiting a dead promise.
    void this.current?.return(undefined);

    // Cascade to children with the same ladder, stamped from this process.
    const selfSender: SenderInfo = { fromName: this.pname, fromId: this.id };
    await Promise.all(
      [...this.children].map((child) => child.stop({ force: true, from: selfSender })),
    );

    this.forceStop();
    return true;
  }

  // ---- waiting --------------------------------------------------------------

  /**
   * A promise that resolves when the generator completes, and rejects if an unhandled error occurs during message
   * processing.
   *
   * One promise for the process, not one per caller: a failure belongs to the process, and a second watcher must not
   * take it from the first.
   */
  wait(): Promise<void> {
    this.pvtWaiters += 1;
    return this.exitWaiter.promise;
  }

  /**
   * The end this process did not survive. Every watcher hears it; a process nobody waits on does not reject into the
   * void, which is why the count is kept.
   */
  private pvtFailed(e: unknown): void {
    if (this.pvtWaiters === 0) {
      this.exitWaiter.resolve();
      return;
    }
    this.exitWaiter.reject(e);
  }

  // ---- child messages -------------------------------------------------------

  /**
   * Tap another process's message channel: every message it emits is fed
   * into this process's incoming queue.  No ownership — the sender's EXIT
   * does not touch `children`/`orphans`.
   */
  monitor<ChildArgs, ChildState, ChildIM extends Message, ChildOM extends Message>(
    child: AsyncProcess<ChildArgs, ChildState, ChildIM, ChildOM, {}>,
  ): () => void {
    const unsub = child.subscribe("message", (msg, from) => {
      this.send([msg, from] as WithSender<InMessage | StopMessage>);
    });
    this.pvtOutgoingSubscriptions.push(unsub);
    return unsub;
  }

  /**
   * Claim another process as a child: its messages are routed here and its
   * EXIT removes it from `children` (collecting its orphans).  Generalizes
   * what `fork` does — used for both spawning and orphan adoption.
   */
  adopt<ChildArgs, ChildState, ChildIM extends Message, ChildOM extends Message>(
    child: AsyncProcess<ChildArgs, ChildState, ChildIM, ChildOM, {}>,
  ): () => void {
    this.children.push(child as unknown as AnyProcess);
    const unsub = child.subscribe("message", (msg, from) => {
      this.pvtChildMessage(msg, from);
    });
    this.pvtAdoptUnsubs.set(child.id, unsub);
    // Lossless handoff: drain a pending buffer left by the previous parent.
    this.pvtDrainPending(child as unknown as AnyProcess);
    return unsub;
  }

  /** Handles a child's emitted message: EXIT cleanup + forward to the queue. */
  private pvtChildMessage(msg: Message, sender: SenderInfo): void {
    if (msg.type === "EXIT") {
      // sender.fromId === child's id (stamped by the child's ctx.toParent)
      // Mutate in place so ctx.children (a live reference) stays consistent.
      const idx = this.children.findIndex((p) => p.id === sender.fromId);
      if (idx >= 0) this.children.splice(idx, 1);
      const unsub = this.pvtAdoptUnsubs.get(sender.fromId);
      if (unsub) {
        this.pvtAdoptUnsubs.delete(sender.fromId);
        // Deferred: this runs inside the child's subscriber loop, and splicing that list would skip
        // the subscribers after this one.
        queueMicrotask(unsub);
      }
      const orphans = (msg as ExitMessage).orphans;
      if (orphans && orphans.length > 0) {
        this.orphans.push(...orphans);
      }
    }
    this.send([msg, sender] as WithSender<InMessage | StopMessage>);
  }

  // ---- orphan handoff -------------------------------------------------------

  /** Unsubscribe from all outgoing subscriptions (monitors + adopt). */
  private pvtUnsubscribeAll(): void {
    for (const unsub of this.pvtOutgoingSubscriptions) unsub();
    this.pvtOutgoingSubscriptions = [];
    for (const unsub of this.pvtAdoptUnsubs.values()) unsub();
    this.pvtAdoptUnsubs.clear();
  }

  /** Prepare surviving children and inherited orphans for a lossless handoff:
   *  recover undrained messages and install a collector on each orphan. */
  private pvtPrepareHandoff(orphans: Array<AnyProcess>): void {
    for (const orphan of orphans) {
      this.pvtBackFeed(orphan);
      if (!orphan.pvtCollectorUnsub) {
        this.pvtSwapToCollector(orphan);
      }
    }
  }

  /** Recover messages the orphan emitted into my inbox that I never drained. */
  private pvtBackFeed(orphan: AnyProcess): void {
    const fromOrphan: Array<WithSender<Message>> = [];
    this.buffer = this.buffer.filter((entry) => {
      if (entry[1].fromId === orphan.id) {
        fromOrphan.push(entry);
        return false;
      }
      return true;
    });
    if (fromOrphan.length === 0) return;
    if (!orphan.pvtPending) orphan.pvtPending = [];
    orphan.pvtPending.unshift(...fromOrphan);
  }

  /** Replace my ownership subscription to `orphan` with a handoff collector. */
  private pvtSwapToCollector(orphan: AnyProcess): void {
    const mine = this.pvtAdoptUnsubs.get(orphan.id);
    if (mine) {
      mine();
      this.pvtAdoptUnsubs.delete(orphan.id);
    }
    if (!orphan.pvtPending) orphan.pvtPending = [];
    const pending = orphan.pvtPending;
    orphan.pvtCollectorUnsub = orphan.subscribe("message", (msg, from) => {
      pending.push([msg, from]);
    });
  }

  /** Drain a handed-off orphan's pending buffer into my inbox (lossless adopt). */
  private pvtDrainPending(orphan: AnyProcess): void {
    if (orphan.pvtCollectorUnsub) {
      orphan.pvtCollectorUnsub();
      orphan.pvtCollectorUnsub = null;
    }
    const pending = orphan.pvtPending;
    if (!pending) return;
    orphan.pvtPending = null;
    for (const [msg, from] of pending) {
      this.pvtChildMessage(msg, from);
    }
  }

  /**
   * Drop this process's handoff state (collector + pending buffer) without
   * stopping it.  Used by `onOrphan`'s "unparent" decision: the orphan keeps
   * running and stays in the orphans list, but its in-flight buffer is gone.
   */
  unparent(): void {
    if (this.pvtCollectorUnsub) {
      this.pvtCollectorUnsub();
      this.pvtCollectorUnsub = null;
    }
    this.pvtPending = null;
  }
}
export type AnyProcess = AsyncProcess<unknown, unknown, Message, Message, {}>;

/**
 * Whether a value is a process, judged by what it holds rather than by which
 * class built it.  `instanceof` would answer about the bundle, not the value: a
 * build that inlines its own copy of this class per entry point (one dist file
 * importing the core, another doing the same) has two constructors for one kind
 * of thing, and a process from one is not an instance of the other.
 */
export function isProcess(value: unknown): value is AnyProcess {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<AnyProcess>;
  return (
    typeof candidate.pname === "string" &&
    typeof candidate.id === "symbol" &&
    typeof candidate.send === "function" &&
    typeof candidate.fork === "function"
  );
}
// ---- spawnAsync -------------------------------------------------------------

/**
 * Spawn a new async process. Accepts both sync and async process
 * functions — sync ones are automatically wrapped with {@link asyncify}.
 */
export function spawnAsync<
  Args,
  State,
  InMessage extends Message = Message,
  OutMessage extends Message = ExitMessage,
>(
  fn: AsyncProcessFn<Args, State, InMessage, OutMessage>,
  pname: string,
  toParent?: MessageCallback<OutMessage>,
  parentName?: string | null,
  parentId?: symbol | null,
  connection?: FrameChannel | null,
): (args: Args) => AsyncProcess<Args, State, InMessage, OutMessage, {}> {
  return (args: Args) => {
    const proc = new AsyncProcess<Args, State, InMessage, OutMessage, {}>(fn, pname, toParent);
    proc.start(args, parentName, parentId);
    proc.connection = connection ?? null;
    return proc;
  };
}
