/**
 * Posipaki — Erlang-inspired lightweight actor processes built on
 * generator functions. Processes communicate via message-passing,
 * can fork children, and expose their state reactively.
 *
 * @module
 */

import "./copies.js";
import { Process, spawn } from "./process.js";
import { runDispatch } from "./util.js";
import { AsyncProcess, spawnAsync, runDispatchAsync, isProcess } from "./process.async.js";
import { asyncify } from "./adapters.js";

export { Process, spawn, runDispatch };
export { AsyncProcess, spawnAsync, runDispatchAsync, asyncify, isProcess };
export type { AnyProcess } from "./process.async.js";

export type {
  Message,
  WithSender,
  WithoutSender,
  ExitMessage,
  StopMessage,
  ProcessFn,
  ProcessCtx,
  AsyncProcessFn,
  SenderOrigin,
  SenderInfo,
} from "./types.js";

export { defineActor, defineMessages } from "./define-actor.js";
export type {
  ActorDefinition,
  SpawnedFrom,
  ActorConfig,
  ActorContext,
  MethodOptions,
  HandlerOptions,
  HandlerFn,
} from "./actor-types.js";

// ── instance ──────────────────────────────────────────────────────────────

export { createPosipaki, setActivePosipaki, activePosipaki, whois } from "./instance.js";
export type { PosipakiInstance } from "./instance.js";
export type { Registry } from "./registry.js";

// ── hooks ─────────────────────────────────────────────────────────────────

export { stopPropagation, propagateError, mergeConfigs, chainHook, callHook } from "./hooks.js";
export { markInheritable } from "./actor-types.js";
export type {
  HookResult,
  ActorPlugin,
  ActorDecorated,
  ActorReflection,
  PluginTransform,
} from "./hooks.js";
export { LIB_VERSION } from "./version.js";
