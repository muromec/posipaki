// ── remote module public surface (portable) ────────────────────────────────
//
// Everything here runs in a browser or service worker: no node: builtins, no
// Bun globals.  The node/bun-only pieces (FIFO transport + subprocess glue)
// live in ./node.js.

// the two ends: serve one actor over a connection, or hold a proxy for one
export { serveRemoteActor } from "./reactor.js";
export { makeSender } from "./sender.js";
export type { Init, Served, Spawner, ServedProcess } from "./server.js";
export { CHANNEL_LOST, remoteClient } from "./client.js";
export type { ClientContext, ClientSpawner, RemoteClientOptions } from "./client.js";

// the server reactor: one loop for every medium, with the medium in a Listener
export { oneConnection, reactor } from "./reactor.js";
export type {
  AnyActorDefinition,
  Connection,
  Listener,
  Reactor,
  ReactorOptions,
  ServedConnection,
  Session,
  SessionFactory,
} from "./reactor.js";

// an actor around a handle: the transport is the finder's
export { remoteActor } from "./actor.js";
export type {
  RemoteActorSpec,
  RemoteHost,
  RemoteOpening,
  RemoteProcessRef,
  RemoteState,
} from "./actor.js";

// what a process on the far side is, once it is not just a reference
export { RemoteProcess } from "./remote-process.js";
export type { FrameSink, RemoteMessage } from "./remote-process.js";
export { PROCESS_REF, rootIdFor, isRemoteProcess } from "./process-ref.js";
export type { ProcessRef } from "./process-ref.js";

// frame vocabulary (shared, pure)
export type { Channel, StringTransport } from "./channel.js";
export type { Frame } from "./channel.js";
export {
  isProto,
  isInit,
  isState,
  isMsg,
  isExit,
  isStop,
  isPause,
  isResume,
  isRelease,
} from "./channel.js";
// what a wire that could not be read says: unreadable frames never arrive as exceptions
export { BAD_PREFIX_LIMIT, badFrame, badReason, errorFrame, errorReason, isBad, isError } from "./channel.js";
export { pumpOutput, stderrSink } from "./output.js";
export type { OutputSink } from "./output.js";
export {
  RemoteBlob,
  RemoteStream,
  StreamStore,
  isBlobRef,
  isBytesRef,
  isStreamRef,
} from "./stream.js";
export type {
  Blob,
  BlobFacts,
  BlobRef,
  BlobSource,
  BytesFacts,
  BytesRef,
  RemoteArray,
  Stream,
  StreamRef,
  StreamStoreOptions,
  TypedArrayName,
} from "./stream.js";
export { VERSION, encode, decode, readFrame, json1Channel } from "./protocols/json1.js";

// the composition: a channel of parts as a channel of frames, and the agreement over it
export { json1, type BadFrame, type Delivered } from "./protocols/json1.js";
export {
  handshake,
  HandshakeError,
  HANDSHAKE_TIMEOUT_MS,
  PROTO_KEY,
  protoFrame,
  protoVersion,
} from "./handshake.js";
export type { HandshakeOptions } from "./handshake.js";

// the seam over a port, for a spawner that hands up a raw channel
export { frameChannel, jsonSeam, jsonSeamParts, seamAnnounced } from "./seam.js";
export type { JsonSeamOptions } from "./seam.js";

// transports
export { WebSocketTransport, WS_OPEN, type WebSocketLike } from "./transports/websocket.js";
export { WorkerTransport, WORKER_VERSION, type WorkerLike } from "./transports/worker.js";

// spawners
export {
  wsClientSpawner,
  type OpenedWebSocket,
  type WebSocketClientOptions,
  type WebSocketCtor,
  type WebSocketOpener,
} from "./spawners/ws-client.js";
export {
  wsServerSpawner,
  bunServerWebSocket,
  nodeServerWebSocket,
  type BunServerWebSocketLike,
  type NodeServerWebSocketLike,
} from "./spawners/ws-server.js";
export { workerClientSpawner, type WorkerCtor } from "./spawners/worker-client.js";
export { workerSelfSpawner } from "./spawners/worker-self.js";
