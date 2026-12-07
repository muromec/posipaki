// ── An actor that stands for a process on the far side ──────────────────────
//
// The two halves of a remote actor, kept apart.  A finder reaches the process — it
// dials, or takes a handle it was handed — and answers the handle for it; this builds
// the actor around that handle: what the process holds is the actor's public state,
// what it says is what the actor emits, and its end is the actor's end.

import { defineActor } from "../define-actor.js";
import { stopPropagation } from "../hooks.js";
import type { HookResult } from "../hooks.js";
import type { ActorDefinition, HandlerOptions, ReflectionOptions } from "../actor-types.js";
import type { FrameChannel, Message } from "../types.js";
import type { ProcessHandle } from "./process-ref.js";
import type { RemoteExit } from "./remote-process.js";

/**
 * What a process on the far side offers the actor standing in for it.
 *
 * A handle names the process, sends to it, and reports what it holds, what it says and
 * that it ended.  The connection behind it, and the words it puts on the wire, are the
 * handle's own.
 */
export interface RemoteProcessRef<InMsg extends Message = Message, OutMsg extends Message = Message> {
  /** The name the far side knows the process by. */
  readonly pname: string;
  /** What the far side last said it holds, or null before the first word. */
  readonly state: Record<string, unknown> | null;
  /** One message to the process. */
  send(msg: InMsg): void;
  /** What the process says, once it has been asked to. */
  subscribe(channel: "message", cb: (msg: OutMsg, fromName: string) => void): () => void;
  /** A word that its state changed; `state` is what it holds now. */
  subscribe(channel: "state", cb: () => void): () => void;
  /** Settles with the end the far side reported, and rejects when the connection goes first. */
  wait(): Promise<RemoteExit>;
  /** Asks the far side to stop it; settles when its end has crossed back. */
  stop(): Promise<void>;
  /** Whether this handle can still reach the process. */
  isConnected(): boolean;
  /** Whether the far side has said it ended. */
  hasEnded(): boolean;
}

/** What a finder may do to the process it runs in. */
export interface RemoteHost {
  /** The name of this process in the tree, which is the name the far side serves it under. */
  readonly pname: string;
  readonly parentName: string | null;
  /** This side's own end of the connection, so the table can name it. */
  readonly self: ProcessHandle;
  /** The connection this process holds; set where the wire is made. */
  connection: FrameChannel | null;
  /** The surface the far side's methods are installed on. */
  readonly reflection: Record<string, unknown>;
  /** Tells this process's state subscribers that what it holds has changed. */
  notify(): void;
  /** Says something to this process's parent. */
  emit(msg: Message): void;
  /** Ends this process. */
  exit(reason?: unknown): void;
}

/** The handle for a process, and what closing the thing behind it takes. */
export interface RemoteOpening<InMsg extends Message, OutMsg extends Message> {
  readonly ref: RemoteProcessRef<InMsg, OutMsg>;
  /** Runs when the actor is over: the connection, and whatever else the finder opened. */
  close?(): void | Promise<void>;
}

/** What a remote actor is built from. */
export interface RemoteActorSpec<Args, InMsg extends Message, OutMsg extends Message> {
  /** The name the actor gets in the tree. */
  name: string;
  /** Reaches the process, once, from setup.  A throw fails the start with its sentence. */
  find(args: Args, host: RemoteHost): RemoteOpening<InMsg, OutMsg> | Promise<RemoteOpening<InMsg, OutMsg>>;
}

/** The state a remote actor holds: the far process's, and what it takes to let go of it. */
export interface RemoteState<State, InMsg extends Message, OutMsg extends Message> {
  public: State;
  private: {
    ref: RemoteProcessRef<InMsg, OutMsg>;
    exitPromise: Promise<{ code: number | null; state: State }>;
    close?: () => void | Promise<void>;
  };
}

/**
 * An actor that stands in for a process on the far side.
 *
 * A message it is given goes to that process, and `STOP` asks it to stop and ends this
 * actor when the far side says it went.
 */
export function remoteActor<
  Args,
  State,
  InMsg extends Message,
  OutMsg extends Message,
  Handlers extends HandlerOptions<InMsg> = HandlerOptions<InMsg>,
  R extends ReflectionOptions = ReflectionOptions,
>(
  spec: RemoteActorSpec<Args, InMsg, OutMsg>,
): ActorDefinition<Args, State, InMsg, OutMsg, R> {
  const def = defineActor<Args, RemoteState<State, InMsg, OutMsg>, InMsg, OutMsg, {}, Handlers, R>({
    name: spec.name,
    handlers: {} as Handlers,
    async setup(args: Args) {
      const where = this.ctx;
      const host: RemoteHost = {
        pname: where.pname,
        parentName: where.parentName,
        self: where,
        get connection() {
          return where.connection;
        },
        set connection(value: FrameChannel | null) {
          where.connection = value;
        },
        reflection: this.reflection as Record<string, unknown>,
        notify: () => {
          where.notify();
        },
        emit: (msg: Message) => {
          this.emit(msg as OutMsg);
        },
        exit: (reason?: unknown) => {
          this.exit(reason);
        },
      };
      const opening = await spec.find(args, host);
      const ref = opening.ref;
      const currentState: Record<string, unknown> = {};
      let started: (() => void) | null = null;
      const start = new Promise<void>((resolve) => {
        started = resolve;
      });
      ref.subscribe("state", () => {
        Object.assign(currentState, ref.state ?? {});
        host.notify();
        started?.();
        started = null;
      });
      ref.subscribe("message", (msg) => {
        host.emit(msg);
      });
      const exitPromise: Promise<{ code: number | null; state: State }> = ref.wait().then(
        (exit) => ({ code: exit.code, state: exit.state as State }),
        () => ({ code: null, state: currentState as State }),
      );
      await start;
      return { public: currentState as State, private: { ref, exitPromise, close: opening.close } };
    },
    async onMessage(msg: InMsg): Promise<HookResult> {
      const { ref } = this.state.private;
      if (ref.isConnected()) ref.send(msg);
      return stopPropagation();
    },
    async onStopRequested() {
      const { ref, exitPromise } = this.state.private;
      if (ref.isConnected() && !ref.hasEnded()) {
        void ref.stop().catch(() => undefined);
      }
      await exitPromise;
      this.agreeToStop();
    },
    async afterEnd() {
      const { close } = this.state.private;
      if (close === undefined) return;
      try {
        await close();
      } catch (error) {
        console.error("Error closing the connection", error);
      }
    },
  });
  // What a caller reads is the public half of the pair; the conditional that says so does not
  // reduce through a generic, so the definition is narrowed here.
  return def as ActorDefinition<Args, State, InMsg, OutMsg, R>;
}
