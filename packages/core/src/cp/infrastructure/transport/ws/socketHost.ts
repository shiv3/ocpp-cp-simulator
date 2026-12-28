/**
 * What the collaborators split out of `OCPPWebSocket` (#877) reach of it: its
 * state, as properties that read and write the facade's own fields, and the
 * methods they call back. The fields stay on `OCPPWebSocket` (tests read them
 * there); the collaborators hold this object, never the facade itself.
 */
import type { OcppFrame } from "@open-ocpp-stack/ocpp-ts/wire";
import type { StationSession } from "./stationSession";
import type { Logger } from "../../../shared/Logger";
import type { SimClock, TimerHandle } from "../../../shared/clock";
import type { WsClientOptions } from "../../../shared/WsClientOptions";
import type {
  ReconnectPolicy,
  RetryBackOffVariables,
} from "../../../shared/ReconnectPolicy";
import type {
  SocketClose,
  TransportObserverEvents,
} from "../../../domain/transport/ChargePointSocket";
import type { EventEmitter } from "../../../shared/EventEmitter";
import type {
  CloseCause,
  GenerationToken,
  NetworkSimController,
} from "../network-sim";
import type { ConnectionUrlPool } from "../../../domain/transport/ChargePointSocket";
import type {
  OcppSecurityProfile,
  OcppTlsOptions,
  OcppWebSocketConnectOptions,
  OcppSocket,
} from "../wsUrlWithBasic";
import type { ClientCertificateState } from "./clientCertificateState";
import type { GenerationTokenImpl } from "./closeClassification";
import type { UpgradeRefusalDiagnostic } from "./upgradeRefusalDiagnostic";
import type {
  IncomingFrameInterceptor,
  MessageHandler,
} from "../OCPPWebSocket";

/** The facade's fields, by name without the leading underscore. */
export interface OcppWebSocketFields {
  ws: OcppSocket | null;
  url: string;
  basicAuth: { username: string; password: string } | null;
  chargePointId: string;
  logger: Logger;
  messageHandler: MessageHandler | null;
  incomingInterceptor: IncomingFrameInterceptor | null;
  pingInterval: ReturnType<typeof setInterval> | null;
  pingIntervalSeconds: number;
  reconnectAttempts: number;
  reconnectPolicy: ReconnectPolicy;
  reconnectRandom: () => number;
  wsOptions: WsClientOptions;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  retryBackOff: RetryBackOffVariables | null;
  reconnectTimer: TimerHandle | null;
  /** The station's clock: the reconnect back-off and a simulated outage run
   *  on it. The platform clock when absent. The handshake timeout, the WebSocket
   *  ping and the TLS deadlines stay on the wall: they talk to a real peer. */
  clock?: SimClock;
  linkBlockedReason: string | null;
  resumeOnLinkRestore: boolean;
  onOpenCallback: (() => void) | null;
  onCloseCallback: ((ev: SocketClose, cause: CloseCause) => void) | null;
  isManualDisconnect: boolean;
  selfRequestedClose: boolean;
  lastConnectOptions: OcppWebSocketConnectOptions | null;
  refusal: UpgradeRefusalDiagnostic;
  extraHeaders: Record<string, string>;
  extraSubprotocols: ReadonlyArray<string>;
  ocppVersion: string;
  securityProfile?: OcppSecurityProfile;
  authorizationKey?: string;
  securityProfileFallback: (() => void) | null;
  credentialsChangedAtRuntime: boolean;
  cpoName?: string;
  tls?: OcppTlsOptions;
  clientCerts: ClientCertificateState;
  connectionClientCertificate: string | undefined;
  controller: NetworkSimController;
  /** The ocpp-ts session of the open socket (lot 5, step 1), or null. */
  session: StationSession | null;
  generationCounter: number;
  currentGeneration: GenerationTokenImpl;
  socketToken: GenerationTokenImpl | null;
  reconnectNotBefore: number | null;
  urlPool: ConnectionUrlPool | null;
  onCloseTransactionCallback: ((finalized: GenerationToken) => void) | null;
  observers: EventEmitter<TransportObserverEvents>;
  pendingReconnectNotice: { attempt: number; delayMs: number } | null;
  pendingGaveUp: { attempts: number } | null;
  disposed: boolean;
}

/** The facade's methods the collaborators call. Each goes through the facade
 *  (or the collaborator that owns it), so a spy on the facade still sees it. */
export interface OcppWebSocketCallbacks {
  isConnected(): boolean;
  connect(
    onopen?: (() => void) | null,
    onclose?: ((ev: SocketClose, cause: CloseCause) => void) | null,
  ): void;
  attemptReconnect(): void;
  startPingInterval(): void;
  stopPingInterval(): void;
  runCloseTransaction(closeCause: CloseCause): void;
  handleOpen(): void;
  handleClose(closeCause: CloseCause, probeRefusal: boolean): void;
  closeCauseOf(token: GenerationToken): CloseCause;
  reportClose(token: GenerationTokenImpl, ev: SocketClose): void;
  clearHandshakeTimer(): void;
  /** A frame the CSMS sent that the session claimed, to the station's own handling. */
  dispatchClaimed(raw: string): void;
  /** A CALL the session admitted (lot 8): see `StationSessionHooks.onCall`. */
  answerCall(raw: string, messageId: string, session: object): Promise<void>;
  /** The session ended: it holds none of those CALLs any longer. */
  endCalls(session: object): void;
  /**
   * The reply to a CALL of the session, observed before the session reads
   * it: `true` when the interceptor took it.
   */
  observeReply(raw: string, frame: OcppFrame): boolean;
}

export type OcppWebSocketHost = OcppWebSocketFields & OcppWebSocketCallbacks;

/** Every key of {@link OcppWebSocketFields}, space separated. */
const FIELD_NAMES =
  "ws url basicAuth chargePointId logger messageHandler incomingInterceptor pingInterval pingIntervalSeconds reconnectAttempts reconnectPolicy reconnectRandom wsOptions handshakeTimer retryBackOff reconnectTimer clock linkBlockedReason resumeOnLinkRestore onOpenCallback onCloseCallback isManualDisconnect selfRequestedClose lastConnectOptions refusal extraHeaders extraSubprotocols ocppVersion securityProfile authorizationKey securityProfileFallback credentialsChangedAtRuntime cpoName tls clientCerts connectionClientCertificate controller session generationCounter currentGeneration socketToken reconnectNotBefore urlPool onCloseTransactionCallback observers pendingReconnectNotice pendingGaveUp disposed".split(
    " ",
  ) as ReadonlyArray<keyof OcppWebSocketFields>;

const OWNER = Symbol("owner");
interface Owned {
  [OWNER]: Record<string, unknown>;
}

/**
 * The accessors of the fields, once for all hosts: a host only knows its
 * owner. `observers` is the one public field; the others are `_name`.
 */
const FIELD_ACCESSORS = Object.create(null) as object;
for (const name of FIELD_NAMES) {
  const key = name === "observers" ? name : `_${name}`;
  Object.defineProperty(FIELD_ACCESSORS, name, {
    enumerable: true,
    get(this: Owned) {
      return this[OWNER][key];
    },
    set(this: Owned, value: unknown) {
      this[OWNER][key] = value;
    },
  });
}

/**
 * Builds the host over `owner`'s fields: reading or writing
 * `host.reconnectAttempts` is reading or writing `owner._reconnectAttempts`,
 * so a moved body keeps its statements (`host.reconnectAttempts++`).
 */
export function createHost(
  owner: object,
  callbacks: OcppWebSocketCallbacks,
): OcppWebSocketHost {
  const host = Object.create(FIELD_ACCESSORS) as Owned & OcppWebSocketHost;
  host[OWNER] = owner as Record<string, unknown>;
  return Object.assign(host, callbacks);
}
