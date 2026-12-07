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
import type { AnyProcess } from "../process.async.js";
import type { ProcessHandle } from "./process-ref.js";

/**
 * What a process on the far side offers the actor standing in for it.
 *
 * A handle sends to the process and reports what it holds, what it says and that it
 * ended.  The connection behind it, and the words it puts on the wire, are the handle's
 * own.
 */
export interface RemoteProcessRef<
  InMsg extends Message = Message,
  OutMsg extends Message = Message,
  Raw = never,
> {
  /** What the far side last said it holds.  A handle whose medium reports no state leaves it out. */
  readonly state?: Record<string, unknown> | null;
  /** One message to the process, in the words the application speaks. */
  send(msg: InMsg): void | Promise<void>;
  /** The same message after the protocol has made it: a term, a frame.  `send` writes one of these. */
  sendRaw(raw: Raw): void | Promise<void>;
  /** What the process says.  Left out by a handle whose medium reports nothing back. */
  subscribe?(channel: "message", cb: (msg: OutMsg, fromName: string) => void): () => void;
  /** A word that its state changed; `state` is what it holds now. */
  subscribe?(channel: "state", cb: () => void): () => void;
  /** Asks the far side to stop it; settles when there is nothing left to wait for. */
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
  /** This process, as a handle: what the table binds the near root to, and what a node mints a pid for. */
  readonly self: AnyProcess;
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

/** A handle for a process, and what closing the thing behind it takes. */
export interface RemoteOpening<InMsg extends Message, OutMsg extends Message, Raw = never> {
  readonly ref: RemoteProcessRef<InMsg, OutMsg, Raw>;
  /** Runs when the actor is over: the connection, and whatever else the finder opened. */
  close?(): void | Promise<void>;
}

/** What a remote actor is built from. */
export interface RemoteActorSpec<Args, InMsg extends Message, OutMsg extends Message, Raw = never> {
  /** The name the actor gets in the tree. */
  name: string;
  /** Reaches the process, once, from setup.  A throw fails the start with its sentence. */
  find(
    args: Args,
    host: RemoteHost,
  ): RemoteOpening<InMsg, OutMsg, Raw> | Promise<RemoteOpening<InMsg, OutMsg, Raw>>;
}

/** The state a remote actor holds: the far process's, and what it takes to let go of it. */
export interface RemoteState<State, InMsg extends Message, OutMsg extends Message, Raw = never> {
  public: State;
  private: {
    ref: RemoteProcessRef<InMsg, OutMsg, Raw>;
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
  Raw = never,
  Handlers extends HandlerOptions<InMsg> = HandlerOptions<InMsg>,
  R extends ReflectionOptions = ReflectionOptions,
>(
  spec: RemoteActorSpec<Args, InMsg, OutMsg, Raw>,
): ActorDefinition<Args, State, InMsg, OutMsg, R> {
  const def = defineActor<Args, RemoteState<State, InMsg, OutMsg, Raw>, InMsg, OutMsg, {}, Handlers, R>({
    name: spec.name,
    handlers: {} as Handlers,
    async setup(args: Args) {
      const where = this.ctx;
      const host: RemoteHost = {
        pname: where.pname,
        parentName: where.parentName,
        self: this.self,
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
      // What it holds is the actor's state from the first word, and a handle that had
      // something to say when it was made has already said it.
      const currentState: Record<string, unknown> = { ...(ref.state ?? {}) };
      let started: (() => void) | null = null;
      const start = new Promise<void>((resolve) => {
        started = resolve;
      });
      // A handle whose medium reports nothing back leaves the subscriptions out, and
      // there is nothing to wait for: it is what it is.
      if (ref.subscribe !== undefined) {
        ref.subscribe("state", () => {
          Object.assign(currentState, ref.state ?? {});
          host.notify();
          started?.();
          started = null;
        });
        ref.subscribe("message", (msg) => {
          host.emit(msg);
        });
        await start;
      }
      return { public: currentState as State, private: { ref, close: opening.close } };
    },
    async onMessage(msg: InMsg): Promise<HookResult> {
      const { ref } = this.state.private;
      if (ref.isConnected()) ref.send(msg);
      return stopPropagation();
    },
    async onStopRequested() {
      const { ref } = this.state.private;
      // Asking the process to stop is what a holder acts on; a handle whose medium
      // answers says when there is nothing left to wait for.
      if (ref.isConnected() && !ref.hasEnded()) {
        await ref.stop().catch(() => undefined);
      }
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
