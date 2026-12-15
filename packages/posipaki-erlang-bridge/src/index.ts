// ── posipaki-erlang-bridge ──────────────────────────────────────────────────
//
// Talk to an Erlang node over its own distribution protocol. Five folders — `etf`, `connection`, `epmd`, `node` and
// `process` — read bottom up: `frame` cuts packets by the length they announce, `terms` reads and writes BEAM terms,
// `control` names the control message a distribution message carries, `messages` says what a frame is, `handshake`
// proves the cookie from either side, `epmd` is the port mapper at both ends, `connection` and `listen` are the two roles
// of a connection, `cluster` is the configuration a node runs from and the grammar of a node's name, and `node` is this
// side as a node: a listener, a registration, the processes it serves and the nodes it connects to.
//
// `process/actor` stands for a process on another node, and a served process is handed a term as `ETF_RAW` and answers
// with one.
//
// The demos are in `demo/`: they are the only things here that decide anything about a command line.

export { wrapEpmdFrame, type EpmdFrame, type Framed, type Prefix } from "./connection/frame.ts";

export {
  atom,
  binary,
  integer,
  list,
  map,
  pid,
  render,
  isTerm,
  TermReader,
  tuple,
  write,
  type Term,
} from "./etf/terms.ts";

export { readControl, writeControl, type Control } from "./connection/control.ts";

export { decode, encode, inbox, withMeaning, type Side, type WireMessage } from "./connection/messages.ts";

export {
  accept,
  DEFAULT_TIMEOUT_MS,
  digest,
  initiate,
  MANDATORY_FLAGS,
  type HandshakeOptions,
  type HandshakePorts,
  type Peer,
} from "./connection/handshake.ts";

export {
  epmdPort,
  epmdRegister,
  mapperAnswers,
  MapperPortTaken,
  serveEpmd,
  type Lookup,
  type Mapper,
  type Registration,
} from "./epmd/epmd.ts";

export { connect, open, type Connection, type ConnectionOptions } from "./connection/connection.ts";
export { type ErlangTlsOptions, type TlsVerify } from "./connection/tls.ts";

export { listen, type Listener, type ListenerHandlers, type ListenOptions } from "./connection/listen.ts";

export {
  nodeName,
  nodeRef,
  refFromName,
  refOf,
  type NodeRef,
  type PidTerm,
  type ProcessHandle,
  type Watch,
} from "./node/refs.ts";

export {
  fromWire,
  forWire,
  processTerm,
  remoteTerm,
  show,
  isErlangProcess,
  isNamedProcess,
  type LocalProcess,
  type RemoteInTerm,
  type ErlangProcess,
  type ErlangNamedProcess,
  type VisibleTerm,
} from "./process/processes.ts";

export {
  erlangActor,
  makeErlangConnect,
  makeErlangFactory,
  makeErlangRef,
  type ErlangAddress,
  type ErlangFactory,
  type ErlangFound,
  type ErlangSpec,
} from "./process/actor.ts";

export {
  startNode,
  type ErlangNode,
  isEtfTerm,
  isEtfValue,
  type EtfTerm,
  type EtfValue,
  type NodeOptions,
  type SpawnExport,
} from "./node/node.ts";

export { withTimeout } from "./timeout.ts";

export { erlangFunctions, Rex, RPC_NAME, startRpc, type RpcCall, type RpcTable } from "./rpc/rex.ts";

export { ErlangList, toTerm, toValue, type Value } from "./etf/values.ts";
export type { ErlangSend, ErlangValue } from "./process/processes.ts";
export { erlangNodePlugin } from "./plugins/erlang-node.ts";
export { erlangNamed } from "./plugins/erlang-named.ts";
