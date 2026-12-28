// Split out of OCPPWebSocket (#877): reaches the socket only through `host`.
import { WS_READY_STATE } from "./readyState";
import { LogType } from "../../../shared/Logger";
import { realClock } from "../../../shared/clock";
import {
  OcppSecurityProfileConfigError,
  openOcppWebSocket,
  type OcppSocket,
} from "../wsUrlWithBasic";
import { type CloseCause } from "../network-sim";
import { type SocketClose } from "../../../domain/transport/ChargePointSocket";
import {
  classifyFailedAttempt,
  describeConnectError,
  GenerationTokenImpl,
  SUPERSEDED_CLOSE,
  type ConnectErrorDetail,
} from "./closeClassification";
import { checkSelectedSubprotocol } from "../profile/subprotocols";
import type { OcppWebSocketHost } from "./socketHost";
import { subprotocolOf } from "@open-ocpp-stack/ocpp-ts/wire";
import { encodeStationIdentity } from "@open-ocpp-stack/ocpp-ts/transports/websocket";
import { wireVersionOf } from "../codec/ocppWire";
import { openStationSession, type StationSession } from "./stationSession";

/** What the caller hears for a station id the SDK refuses (no socket). */
const INVALID_IDENTITY_CLOSE = Object.freeze({
  code: 1006,
  reason: "Invalid station identity",
});

export class ConnectionOpener {
  constructor(private readonly host: OcppWebSocketHost) {}

  public connect(
    onopen: (() => void) | null = null,
    onclose: ((ev: SocketClose, cause: CloseCause) => void) | null = null,
  ): void {
    if (this.host.linkBlockedReason !== null) {
      // #930: the cellular link is down. Remember the request and any
      // callbacks, open nothing; restoring service connects.
      if (onopen) this.host.onOpenCallback = onopen;
      if (onclose) this.host.onCloseCallback = onclose;
      this.host.isManualDisconnect = false;
      this.host.resumeOnLinkRestore = !this.host.disposed;
      this.host.logger.info(
        `connect deferred: the cellular link is unavailable (${this.host.linkBlockedReason})`,
        LogType.WEBSOCKET,
      );
      return;
    }
    // #478: a socket the charge point closed (reset, disconnect) fires its
    // close event asynchronously, after this new generation exists. Report it
    // now, so its `disconnected` precedes the next `connected` and its
    // teardown cannot hit the replacement; the late event then only logs.
    const superseded = this.host.socketToken;
    if (this.host.ws === null && superseded && !superseded.closeReported) {
      this.host.reportClose(superseded, SUPERSEDED_CLOSE);
    }
    // A connect during the reconnect backoff supersedes it: left armed, the
    // timer would open another socket over this one and orphan it.
    if (this.host.reconnectTimer) {
      (this.host.clock ?? realClock).clearTimeout(this.host.reconnectTimer);
      this.host.reconnectTimer = null;
    }

    // Increment generation on new connection
    this.host.generationCounter++;
    this.host.currentGeneration = new GenerationTokenImpl(
      this.host.generationCounter,
    );

    // Store callbacks for reconnection
    if (onopen) this.host.onOpenCallback = onopen;
    if (onclose) this.host.onCloseCallback = onclose;

    this.host.isManualDisconnect = false;
    this.host.selfRequestedClose = false;

    // open-ocpp-stack/ocpp-ts#485: the SDK's verdict on the station id, the
    // one its session would give at the open (OCPP 2.x: no ':', at most 48
    // characters), asked before any socket. Every attempt would be refused
    // alike, so none is made and none is retried.
    const version = wireVersionOf(this.host.ocppVersion);
    if (!encodeStationIdentity(this.host.chargePointId, [version]).ok) {
      this.host.isManualDisconnect = true;
      this.host.logger.error(
        `The station id "${this.host.chargePointId}" is not valid on OCPP ${version} (no ':', at most 48 characters); no connection is opened`,
        LogType.WEBSOCKET,
      );
      // The caller learns of it as of any attempt that failed, a turn later,
      // instead of waiting for an open or a close that never comes. Not if
      // the attempt ended meanwhile: another one started, a disconnect
      // latched its close cause, or the transport was disposed.
      const generation = this.host.currentGeneration;
      (this.host.clock ?? realClock).setTimeout(() => {
        if (
          this.host.currentGeneration !== generation ||
          generation.closeCause !== null ||
          this.host.disposed
        ) {
          return;
        }
        this.host.onCloseCallback?.(INVALID_IDENTITY_CLOSE, "internal");
      }, 0);
      return;
    }

    const attempt = this.host.clientCerts.nextTlsOptions();
    this.host.connectionClientCertificate = attempt.tls?.cert;
    let opened = false;
    // Per attempt, so a late open cannot be judged by a newer attempt's state.
    let offeredProtocols: ReadonlyArray<string> = [];
    let attemptSocket: OcppSocket | null = null;
    let attemptSession: StationSession | null = null;
    const onopenHandler = () => {
      // #1061: the CSMS must have picked one of the versions offered. If it
      // did not, the connection has no agreed OCPP version: close it (1002,
      // protocol error) and report it as a failed attempt, not an open one.
      // A socket that does not expose `protocol` (a test double) cannot be
      // checked; every real client answers a string, "" for none.
      const selected = attemptSocket?.protocol;
      const check = checkSelectedSubprotocol(
        selected === undefined ? [] : offeredProtocols,
        selected ?? "",
      );
      if (check.kind === "missing" || check.kind === "mismatch") {
        this.host.logger.error(
          `${check.message}; closing the connection`,
          LogType.WEBSOCKET,
        );
        attemptSocket?.close(1002, "No matching WebSocket subprotocol");
        return;
      }
      const socket = attemptSocket;
      if (socket === null) return;
      // Lots 5 and 6: an ocpp-ts session takes the socket. It claims the
      // frames the station still correlates itself. The opener checked the
      // subprotocol; a test double that tells none speaks the version offered.
      const session = openStationSession({
        ws: socket,
        protocol: selected || subprotocolOf(version),
        version,
        url: this.host.url,
        identity: this.host.chargePointId,
        clock: this.host.clock ?? realClock,
        hooks: {
          onText: (raw) => this.host.dispatchClaimed(raw),
          onCall: (raw, messageId) =>
            this.host.answerCall(raw, messageId, session),
          onFault: (message) =>
            this.host.logger.error(message, LogType.WEBSOCKET),
          onReply: (raw, frame) => this.host.observeReply(raw, frame),
          write: (raw, onSettled) =>
            this.host.controller.sendUpstream(raw, onSettled),
        },
        onRefused: (reason) => {
          // OCPP 2.x: no ':' and at most 48 characters. Another attempt
          // would be refused alike, so none is made.
          const identity = reason === "identity";
          if (identity) this.host.isManualDisconnect = true;
          this.host.logger.error(
            identity
              ? `The station id "${this.host.chargePointId}" is not valid on OCPP ${version} (no ':', at most 48 characters); closing the connection, no reconnect`
              : `The ocpp-ts session refused the connection: ${reason}; closing it`,
            LogType.WEBSOCKET,
          );
          socket.close(1002, "Session refused");
        },
      });
      attemptSession = session;
      this.host.session = session;
      opened = true;
      this.host.securityProfileFallback = null;
      this.clearHandshakeTimer();
      this.host.clientCerts.onOpened(attempt.renewed);
      this.host.refusal.clearBudget();
      this.host.urlPool?.onSuccess();
      this.host.handleOpen();
      if (this.host.onOpenCallback) {
        this.host.onOpenCallback();
      }
    };
    const onmessageHandler = (ev: MessageEvent) => {
      const raw = ev.data.toString();
      this.host.controller.receiveDownstream(raw);
    };
    // #1034: the first error of this attempt, before it opened. Bun 1.4.4
    // puts the cause there and closes with a blank 1006. Closure-local, so a
    // superseded socket's late error cannot speak for this attempt, nor
    // silence its refusal probe by reporting a status of its own (#1033).
    let firstError: ConnectErrorDetail | undefined;
    let statusReported = false;
    const onerrorHandler = (ev: Event) => {
      if (!opened) firstError ??= describeConnectError(ev);
      if (this.host.refusal.reportError(ev)) statusReported = true;
    };

    // Capture the current generation for this socket connection
    const socketGeneration = this.host.generationCounter;
    // Kept per socket: a reset's close lands after the next generation is
    // already open, and must still report its own cause (#474).
    const socketToken = this.host.currentGeneration;
    const oncloseHandler = (ev: CloseEvent) => {
      this.clearHandshakeTimer();
      if (attemptSession) {
        attemptSession.closed(ev.code, ev.wasClean);
        attemptSession.dispose();
        // Only this attempt's CALLs: a later one may hold its own already.
        this.host.endCalls(attemptSession);
        if (this.host.session === attemptSession) this.host.session = null;
        attemptSession = null;
      }
      const closeCause = this.host.closeCauseOf(socketToken);
      // Logged for every socket, stale ones included: it is the only line
      // carrying the real close code of a socket a reset superseded, and the
      // CP logs no error for it.
      this.host.logger.info(
        `WebSocket closed: code=${ev.code}, reason=${ev.reason || "none"}, wasClean=${ev.wasClean}, cause=${closeCause}`,
        LogType.WEBSOCKET,
      );
      // Generation guard: only process close if this socket belongs to the current generation
      if (socketGeneration === this.host.generationCounter) {
        if (!opened && !this.host.isManualDisconnect) {
          const fallback = this.host.securityProfileFallback;
          this.host.securityProfileFallback = null;
          fallback?.();
        }
        // Only a failed connection attempt counts, not one the station
        // closed itself before it opened, nor one no CSMS ever saw.
        const kind = opened ? null : classifyFailedAttempt(ev, firstError);
        if (kind && closeCause === "network" && kind !== "unreached") {
          this.host.clientCerts.onFailed(attempt.renewed);
        }
        // #288: ask the CSMS why it refused, unless the client said so.
        const probe = kind === "upgrade-refused" && !statusReported;
        this.host.handleClose(closeCause, probe);
      }
      this.host.reportClose(socketToken, ev);
      // #448: announced once the charge point has handled the close, so an
      // observer sees the disconnect before the reconnect it causes.
      const notice = this.host.pendingReconnectNotice;
      this.host.pendingReconnectNotice = null;
      if (notice) this.host.observers.emit("reconnectScheduled", notice);
      const gaveUp = this.host.pendingGaveUp;
      this.host.pendingGaveUp = null;
      if (gaveUp) this.host.observers.emit("reconnectGaveUp", gaveUp);
    };

    // Resolving here, per attempt, is what keeps the URL list out of
    // everything downstream: the snapshot, the persisted `ws_url` and the log
    // lines all still see one string.
    if (this.host.urlPool) {
      this.host.url = this.host.urlPool.next();
    }

    try {
      this.host.ws = openOcppWebSocket({
        baseUrl: this.host.url,
        chargePointId: this.host.chargePointId,
        basicAuth: this.host.basicAuth,
        extraHeaders: this.host.extraHeaders,
        extraSubprotocols: this.host.extraSubprotocols,
        ocppVersion: this.host.ocppVersion,
        securityProfile: this.host.securityProfile,
        authorizationKey: this.host.authorizationKey,
        cpoName: this.host.cpoName,
        tls: attempt.tls,
        ...(Object.keys(this.host.wsOptions).length > 0
          ? { ws: this.host.wsOptions }
          : {}),
        warn: (message) => this.host.logger.warn(message, LogType.WEBSOCKET),
        onConnectOptions: (options) => {
          this.host.lastConnectOptions = options;
          offeredProtocols = options.protocols;
        },
        onopen: onopenHandler,
        onmessage: onmessageHandler,
        onerror: onerrorHandler,
        onclose: oncloseHandler,
      });
    } catch (error) {
      // A credential a ChangeConfiguration left unusable (#724) must not end
      // the reconnect loop: report it, undo a pending security-profile switch
      // and try again. A misconfiguration at start-up still throws.
      if (
        !(error instanceof OcppSecurityProfileConfigError) ||
        !this.host.credentialsChangedAtRuntime
      ) {
        throw error;
      }
      this.host.logger.error(
        `Cannot open the connection: ${error.message}`,
        LogType.WEBSOCKET,
      );
      const fallback = this.host.securityProfileFallback;
      this.host.securityProfileFallback = null;
      fallback?.();
      this.host.ws = null;
      if (!this.host.isManualDisconnect && !this.host.disposed)
        this.host.attemptReconnect();
      return;
    }
    attemptSocket = this.host.ws;
    this.host.socketToken = socketToken;
    this.armHandshakeTimer(this.host.ws);
  }

  /** #611: no runtime times the handshake out natively (Bun never does), so
   *  an attempt that has not opened in time is closed here; it then fails
   *  like any other connection failure and the reconnect policy takes over. */
  private armHandshakeTimer(socket: OcppSocket): void {
    this.clearHandshakeTimer();
    const timeoutMs = this.host.wsOptions.handshakeTimeoutMs;
    if (timeoutMs === undefined) return;
    this.host.handshakeTimer = setTimeout(() => {
      this.host.handshakeTimer = null;
      if (
        this.host.ws !== socket ||
        socket.readyState !== WS_READY_STATE.CONNECTING
      ) {
        return;
      }
      this.host.logger.warn(
        `WebSocket handshake timed out after ${timeoutMs} ms (ws.handshakeTimeoutMs)`,
        LogType.WEBSOCKET,
      );
      socket.close();
    }, timeoutMs);
  }

  public clearHandshakeTimer(): void {
    if (this.host.handshakeTimer) {
      clearTimeout(this.host.handshakeTimer);
      this.host.handshakeTimer = null;
    }
  }
}
