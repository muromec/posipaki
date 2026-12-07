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
  /** The name the far side knows the process by, where its runtime has names. */
  readonly name?: string;
  /** The address the far side knows it by, in that runtime's own shape: a pid, or the id a connection handed out. */
  readonly pid?: unknown;
  /** What the far side last said it holds; null for a handle whose medium reports no state. */
  readonly state: Record<string, unknown> | null;
  /** One message to the process, in the words the application speaks. */
  send(msg: InMsg): void | Promise<void>;
  /** The same message after the protocol has made it: a term, a frame.  `send` writes one of these. */
  sendRaw(raw: Raw): void | Promise<void>;
  /** What the process says.  A handle whose medium reports nothing back answers an unsubscribe that does nothing. */
  subscribe(channel: "message", cb: (msg: OutMsg, fromName: string) => void): () => void;
  /** A word that its state changed; `state` is what it holds now. */
  subscribe(channel: "state", cb: () => void): () => void;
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
  /**
   * Resolves when the actor may be called ready: what the finder still owes, such as the
   * far side's first word about what it holds.  Left out when there is nothing to wait for.
   */
  ready?: Promise<void>;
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
      // What the finder still owes, the far side's first word included, is waited for here:
      // a caller that holds this actor reads its state and its methods off it.
      if (opening.ready !== undefined) await opening.ready;
      const ref = opening.ref;
      const currentState: Record<string, unknown> = { ...ref.state };
      // What it says is passed on, and every word about what it holds is written where a
      // caller reads it and then announced.  A handle whose medium reports nothing back
      // calls neither, and then there was nothing to wait for.
      ref.subscribe("state", () => {
        Object.assign(currentState, ref.state ?? {});
        host.notify();
      });
      ref.subscribe("message", (msg) => {
        host.emit(msg);
      });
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
