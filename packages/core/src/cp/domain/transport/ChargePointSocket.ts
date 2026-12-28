import type { OcppSecurityProfile } from "@ocpp-cp-simulator/contracts/securityProfile";
import type { EventEmitter } from "../../shared/EventEmitter";
import type { WsClientOptions } from "../../shared/WsClientOptions";
import type {
  ReconnectPolicy,
  RetryBackOffVariables,
} from "../../shared/ReconnectPolicy";
import type { NetworkFaultInjected } from "../charge-point/ChargePointEvents";
import type { TlsClientIdentity } from "../security/CertificateStore";
import type {
  CloseCause,
  GenerationToken,
  ResolvedNetworkSimConfig,
} from "./networkSim";

/** Chooses the URL of each connection attempt; the transport reports how
 *  the attempt went. `SupervisionUrlPool` and the network profile failover
 *  both are one. */
export interface ConnectionUrlPool {
  next(): string;
  current(): string;
  onSuccess(): void;
  onFailure(): void;
}

/** What the charge point is told about a socket's close. */
export type SocketClose = Pick<CloseEvent, "code" | "reason">;

/** #448: what the transport reports to observers (the charge point). A
 *  throwing listener is caught by the emitter, never by the transport. */
export interface TransportObserverEvents {
  /** A network-sim disconnect rule fired; emitted before the close. */
  simulatedDisconnect: NetworkFaultInjected;
  /** A reconnect was scheduled; emitted once the close that caused it has
   *  been handed to the `onclose` callback. */
  reconnectScheduled: { attempt: number; delayMs: number };
  /** #609: the reconnect policy's `maxAttempts` was reached; no further
   *  reconnect is scheduled until the next explicit `connect()`. */
  reconnectGaveUp: { attempts: number };
  /** #393: the current generation ended, whatever the cause (a close, a
   *  disconnect, a reset, a simulated drop), or the transport was disposed.
   *  Emitted once per generation, before any replacement socket opens. */
  closed: { cause: CloseCause | "disposed" };
  /** #537 A02.FR.10: a connection opened with the previous client
   *  certificate while the renewed one was unconfirmed; the renewed one is
   *  discarded (A02.FR.29 reports it). */
  renewedClientCertificateDiscarded: Record<string, never>;
  /** A text frame is about to be written to the socket. */
  frameLeaving: Record<string, never>;
  /** A text frame left the socket (after the network simulation released it
   *  and the physical write succeeded). `raw` is the frame as written: the
   *  wire as it is, not redacted (the log lines and the trace are). */
  frameSent: { raw: string };
  /** A text frame arrived and is about to be parsed (after any simulated
   *  delay). `raw` is the frame as received, not redacted. */
  frameReceived: { raw: string };
}

/** The automatic reconnects of a socket, as a snapshot takes and goes on with
 *  them. */
export interface ReconnectControl {
  /** Connect in `delayMs`, as the automatic reconnect after `attempts`
   *  attempts does; the callbacks are those of `connect`. */
  reconnectIn(
    attempts: number,
    delayMs: number,
    onopen: () => void,
    onclose: (ev: SocketClose, cause: CloseCause) => void,
  ): void;
  /** What there is of a connection. `waiting`: the next attempt comes at
   *  `dueAt` (epoch milliseconds), or one is under way. */
  linkState(): {
    readonly link: "open" | "waiting" | "off";
    readonly attempts: number;
    readonly dueAt: number;
  };
}

/**
 * The OCPP-J socket as the charge point drives it (#575). The OCPP-J
 * transport (`infrastructure/transport/OCPPWebSocket`) implements it; a SOAP
 * charge point has none (`null`).
 */
export interface ChargePointSocket {
  /** The URL the next connection attempt uses. */
  readonly url: string;
  readonly observers: EventEmitter<TransportObserverEvents>;
  /** Whether the runtime's socket can send WebSocket pings. */
  readonly supportsPing: boolean;
  setReconnectPolicy(policy: ReconnectPolicy, random?: () => number): void;
  setWsClientOptions(options: WsClientOptions): void;
  setRetryBackOff(variables: RetryBackOffVariables | null): void;
  connectionTrustAnchorsPem(): string | undefined;
  setSecurityCredentials(credentials: {
    securityProfile?: OcppSecurityProfile;
    authorizationKey?: string;
  }): void;
  armSecurityProfileFallback(fallback: () => void): void;
  /**
   * #1155: choose the URL of each connection attempt from `pool` (a
   * network profile failover) instead of the configured one; `null` goes
   * back to the configured URL (or the supervision URL pool).
   */
  setNetworkProfilePool(pool: ConnectionUrlPool | null): void;
  hasConfiguredTrustAnchors(): boolean;
  hasClientCertificate(): boolean;
  usesClientCertificate(): boolean;
  useRenewedClientCertificate(identity: TlsClientIdentity): void;
  presentsClientCertificate(cert: string): boolean;
  clearRenewedClientCertificate(): void;
  connect(
    onopen?: (() => void) | null,
    onclose?: ((ev: SocketClose, cause: CloseCause) => void) | null,
  ): void;
  /** The automatic reconnects, for a snapshot. */
  readonly reconnects: ReconnectControl;
  disconnect(): void;
  disconnectInternal(): void;
  dispose(): void;
  isConnected(): boolean;
  /** Whether the socket is open OR mid-handshake. Used by
   *  LocalChargePointService.restoreConnections to avoid issuing a second
   *  connect() against a CP whose first socket is still in its async
   *  handshake — without the CONNECTING check we'd race and end up with two
   *  sockets fighting for the same cpId. */
  isOpenOrConnecting(): boolean;
  currentGeneration(): GenerationToken;
  setNetworkSimConfig(resolved: ResolvedNetworkSimConfig): void;
  triggerNetworkSimDisconnect(
    ruleId: string,
  ): { ok: true } | { ok: false; error: "sim_disabled" | "rule_not_manual" };
  setPingInterval(seconds: number): void;
  /** Rewrite (a string) or swallow (`null`) each frame before it is sent;
   *  `null` removes the hook (`chargerCapabilities.faults`). */
  setFrameFault(fault: ((raw: string) => string | null) | null): void;
  /** Handle a text frame as if the CSMS had sent it. */
  injectDownstream(raw: string): void;
  /** Write a text frame as given (the raw-frame path). */
  sendRaw(raw: string, gen: GenerationToken): void;
  /** Close the connection as a network fault would and hold the reconnect back. */
  simulateConnectionLoss(reconnectDelayMs: number): void;
  /** #930: take the link administratively down (`reason`) or up (`null`). */
  setLinkBlocked(reason: string | null): void;
  /** #930: sustained payload caps in bytes per second, `null` = uncapped. */
  setBandwidthLimits(limits: {
    upstreamBytesPerSecond: number | null;
    downstreamBytesPerSecond: number | null;
  }): void;
}
