import type { CellularOutageReason } from "../modem/cellularLink";
import type { OCPPStatus, OCPPAvailability } from "../types/OcppTypes";
import type { ActiveChargingProfile } from "../connector/Connector";
import type { IdTokenTypeName } from "../connector/Transaction";
import type {
  TariffCostChangeKind,
  TariffCostView,
  TariffMessage,
} from "@ocpp-cp-simulator/contracts/tariffCost";

/** The CSMS's answer to BootNotification.req, as every OCPP version words it. */
export type RegistrationStatus = "Accepted" | "Pending" | "Rejected";

export interface BootNotificationResult {
  status: RegistrationStatus;
  interval: number;
  currentTime: string;
}

/** How the simulator answered an incoming CSMS CALL (#396). `NoResponse`
 *  means the CALL is left unanswered (an inbound `ignore` policy). */
export type IncomingCallCompletion =
  | {
      action: string;
      messageId?: string;
      outcome: "CallResult" | "NoResponse";
    }
  | {
      action: string;
      messageId?: string;
      outcome: "CallError";
      errorCode: string;
    };

/** A network-sim rule forcing a disconnect (#448). */
export interface NetworkFaultInjected {
  ruleId: string;
  ruleType: "manual-disconnect" | "periodic-disconnect";
  reconnectDelayMs: number;
}

/** What installed a charging profile (#469). */
export type ChargingProfileSource =
  | "SetChargingProfile"
  /** The profile of a 1.6 RemoteStartTransaction.req (§5.11). */
  | "RemoteStartTransaction"
  /** The `chargingProfile` of a 2.x RequestStartTransaction (F01.FR.10). */
  | "RequestStartTransaction";

/** Why charging profiles were removed (#469). */
export type ChargingProfileClearReason =
  | "ClearChargingProfile"
  | "TransactionEnded"
  | "ConnectionClosed"
  | "ConnectorRemoved"
  | "StationReboot";

/** Profiles removed from one scope: a connector, or the station store
 *  (`connectorId` 0). */
export interface ClearedChargingProfiles {
  connectorId: number;
  profiles: ActiveChargingProfile[];
}

/**
 * ChargePoint event types
 */
/** The transaction-related message a `transactionMessage*` event is about
 *  (#490 for 2.x TransactionEvent, #527 for the 1.6 messages). */
export type TransactionMessageAction =
  "TransactionEvent" | "StartTransaction" | "StopTransaction" | "MeterValues";

/** Why a transmission of a transaction-related message failed: a CALLERROR
 *  answered it, or no answer came within the message timeout. */
export type TransactionMessageFailure = "callError" | "timeout";

export interface ChargePointEvents {
  // Status events
  statusChange: {
    status: OCPPStatus;
    previousStatus: OCPPStatus;
    message?: string;
  };
  error: { error: string };

  // Connection events
  connected: void;
  /** Emitted once per processed BootNotification.conf, whatever the OCPP
   *  version or transport, after the boot gate took the new status and before
   *  any status transition the answer causes (#395). `connected` only means
   *  the socket opened; this is what says the CSMS registered the station. */
  bootNotificationResult: BootNotificationResult;
  /** The station's firmwareVersion changed: a simulated firmware update
   *  ended in Installed with the `bumpVersion` param. The next
   *  BootNotification carries `firmwareVersion`. */
  firmwareVersionChanged: { firmwareVersion: string; previous?: string };
  /** #702: the socket reopened after a connection loss and the station went
   *  on without a BootNotification (OCPP-J 2.0.1 §5.4). `reportedAll` says
   *  whether the outage exceeded `OfflineThreshold` (B04.FR.01). */
  reconnectResumed: { offlineMs: number; reportedAll: boolean };
  disconnected: { code: number; reason: string };
  /** Emitted each time the transport schedules a reconnect after an
   *  unrequested close; `delayMs` is the wait before the next attempt. */
  reconnecting: { attempt: number; delayMs: number };
  /** #609: the charge point stopped retrying — the reconnect policy's
   *  `maxAttempts`, or its `bootRetryLimit` for BootNotification retries,
   *  was reached. `attempts` counts the attempts made. */
  gaveUp: { target: "reconnect" | "boot_notification"; attempts: number };
  /** Emitted when a network-sim disconnect rule fires, before the socket is
   *  closed, so the `disconnected` that follows can be attributed to it
   *  (#448). */
  networkFaultInjected: NetworkFaultInjected;
  /** #930: the cellular link of a station on a cellular path went down or
   *  came back, or its effective throughput caps changed. A modem change that
   *  leaves the link as it was emits nothing. */
  cellularLinkChanged: {
    available: boolean;
    previouslyAvailable: boolean;
    reasons: readonly CellularOutageReason[];
    upstreamBytesPerSecond: number | null;
    downstreamBytesPerSecond: number | null;
  };

  // Connector events
  connectorStatusChange: {
    connectorId: number;
    status: OCPPStatus;
    previousStatus: OCPPStatus;
  };
  /**
   * #618: a connector status change the OCPP 1.6 §4.9 table does not list
   * was applied locally, but its StatusNotification was not sent, because the
   * capability profile sets `statusTransitions: "enforce"`.
   * `connectorStatusChange` is still emitted for the same change.
   */
  statusNotificationSuppressed: {
    connectorId: number;
    from: OCPPStatus;
    to: OCPPStatus;
    reason: "invalidTransition";
  };
  connectorAvailabilityChange: {
    connectorId: number;
    availability: OCPPAvailability;
  };
  connectorTransactionChange: {
    connectorId: number;
    transactionId: number | null;
  };
  connectorMeterValueChange: {
    connectorId: number;
    meterValue: number;
  };
  connectorSocChange: {
    connectorId: number;
    soc: number | null;
  };
  connectorRemoved: {
    connectorId: number;
  };

  // Smart-charging events (#469)
  /** A profile was installed on a connector or, with `connectorId` 0, on the
   *  station store. `replaced` is true when it updated a profile with the
   *  same id in that scope; `replacedIds` lists the ids of other profiles in
   *  that scope it displaced because they had the same stackLevel and purpose
   *  (1.6 SetChargingProfile, #594). */
  chargingProfileApplied: {
    connectorId: number;
    profile: ActiveChargingProfile;
    replaced: boolean;
    replacedIds: number[];
    source: ChargingProfileSource;
  };
  /** At least one profile was removed from one scope. Never emitted for a
   *  clear that matched nothing, nor for a persistence restore. */
  chargingProfilesCleared: ClearedChargingProfiles & {
    reason: ChargingProfileClearReason;
  };

  // Transaction events
  remoteStartReceived: {
    connectorId: number;
    tagId: string;
    remoteStartId?: number;
    /** 2.x: the `idToken.type` the CSMS sent (#599). */
    idTokenType?: IdTokenTypeName;
    /** 2.x: the request's `groupIdToken.idToken` (F01.FR.21/22, #839). */
    groupIdToken?: string;
  };
  /** Emitted when CSMS sends RemoteStopTransaction.req while a scenario
   *  has registered as the stop-side handler for this connector. The
   *  default handler delegates instead of calling stopTransaction itself,
   *  so it's up to the scenario's next node (typically Transaction Stop)
   *  to actually emit StopTransaction.req. */
  remoteStopReceived: {
    connectorId: number;
    transactionId: number;
  };
  /** Emitted for every CSMS-initiated CALL as it enters the dispatch
   *  layer, before (and regardless of) handler execution or a response
   *  override. Lets scenario csmsCallTrigger nodes park on arbitrary
   *  incoming actions without per-action wiring (issue #110). `messageId`
   *  is the CALL's UniqueId (#396) — the WS-Addressing MessageID on SOAP,
   *  which the envelope parser requires. Every transport sets it; it is
   *  optional only for callers outside the transports (tests). */
  incomingCallReceived: {
    action: string;
    payload: unknown;
    messageId?: string;
  };
  /** Emitted once the answer to an incoming CSMS CALL is decided, just
   *  before it is handed to the transport (#396): after the handler's
   *  synchronous work, before any post-response effect. It reports the
   *  answer chosen, not its delivery. */
  incomingCallCompleted: IncomingCallCompletion;
  transactionStarted: {
    connectorId: number;
    transactionId: number;
    tagId: string;
  };
  transactionStopped: {
    connectorId: number;
    transactionId: number;
    reason?: string;
  };
  /** OCPP 2.x block I: the tariff text or cost the CSMS sent for a
   *  transaction changed what the station shows (`TariffCostDisplay`).
   *  An Authorize answer comes before the transaction: `connectorId`,
   *  `transactionId` and `view` are null and `idToken` / `tariff` say what
   *  arrived. `unknownTransaction`: a CostUpdated named a transaction the
   *  station does not know (`totalCost` set, `view` null). */
  tariffCostChange: {
    connectorId: number | null;
    transactionId: string | null;
    change: TariffCostChangeKind;
    view: TariffCostView | null;
    idToken?: string;
    tariff?: TariffMessage;
    totalCost?: number;
  };
  /** The station lost power (#455): the socket is gone and nothing is sent
   *  until power is restored. `transactions` is how many were running. */
  powerLost: { transactions: number };
  /** Power came back (#455) after `outageMs`; the station boots again.
   *  `recovery` is what it decided for the interrupted transactions. */
  powerRestored: {
    outageMs: number;
    recovery: "resume" | "end" | "none";
    transactions: number;
  };
  /** Emitted by AuthorizeResultHandler whenever an Authorize.conf arrives,
   *  tagId-correlated via the original Authorize.req payload (issue #181).
   *  `ChargePoint.authorizeAndWait` listens for this to resolve the
   *  local-start authorize gate; scenarios/tests may also observe it. */
  authorizeResult: {
    tagId: string;
    status: string;
  };
  /** Emitted when a LOCAL transaction start is refused because
   *  Authorize.conf came back Invalid/Expired/Blocked (issue #181). The
   *  connector status is left untouched and no StartTransaction.req is
   *  sent. */
  authorizeDenied: {
    connectorId: number;
    tagId: string;
    status: string;
  };
  /** Emitted by StartTransactionResultHandler when StartTransaction.conf
   *  carries a non-Accepted idTagInfo.status (issue #181). `stopped`
   *  reflects whether `StopTransactionOnInvalidId` caused an automatic
   *  DeAuthorized stop (`true`) or the transaction was left running
   *  (`false`). */
  startTransactionNotAccepted: {
    connectorId: number;
    status: string;
    stopped: boolean;
    /** OCPP 2.x: the refusal answered a TransactionEvent after `Started`
     *  (an `Updated` carrying the idToken), not the start. Absent
     *  otherwise (#603). */
    midSession?: true;
  };
  /** A transmission of a transaction-related message failed. OCPP 2.0.1 /
   *  2.1 TransactionEvent (E13.FR.02): the CSMS answered it with a CALLERROR
   *  (`reason: "callError"`, #490, `errorCode` set) or left it unanswered for
   *  `MessageTimeout` (`reason: "timeout"`, #529, no `errorCode`); `eventType`
   *  is set. OCPP 1.6 StartTransaction / StopTransaction / MeterValues of a
   *  transaction (#527, Part 2 §3.7.1) report the same two, `timeout` after
   *  the station's 30 s CALL timeout (#1692).
   *  `attempt` is the 1-based transmission that failed. The transaction stays
   *  as it is, running or ended; the station resends the message unless this
   *  was its last attempt. A 1.6 StartTransaction has no CSMS id yet: its
   *  `transactionId` is the `"0"` placeholder. */
  transactionMessageRejected: {
    connectorId: number;
    transactionId: string;
    action: TransactionMessageAction;
    eventType?: string;
    reason: TransactionMessageFailure;
    errorCode?: string;
    attempt: number;
  };
  /** The last of the allowed transmissions failed too, so the message is
   *  dropped: `MessageAttempts[TransactionEvent]` on 2.x (E13.FR.04), the
   *  1.6 `TransactionMessageAttempts` (#527, §3.7.1). `reason` and
   *  `errorCode` describe that last failure. On 1.6 a resend that already
   *  met a lowered limit is dropped with no last attempt failing, and a replay has no `errorCode`:
   *  the offline queue does not store it. The transaction stays as it is,
   *  running or ended. */
  transactionMessageDiscarded: {
    connectorId: number;
    transactionId: string;
    action: TransactionMessageAction;
    eventType?: string;
    reason: TransactionMessageFailure;
    errorCode?: string;
    attempts: number;
  };

  // Message events
  messageSent: {
    messageId: string;
    action: string;
    payload: unknown;
  };
  messageReceived: {
    messageId: string;
    action: string;
    payload: unknown;
  };

  // Heartbeat events
  heartbeatSent: void;
  heartbeatReceived: { currentTime: string };

  // Log events
  log: {
    timestamp: Date;
    level: number;
    type: string;
    message: string;
  };
}
