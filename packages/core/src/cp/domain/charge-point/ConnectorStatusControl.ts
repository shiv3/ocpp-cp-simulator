import type { StationTimers } from "../services/StationTimers";
import { LogType, type Logger } from "../../shared/Logger";
import type { EventEmitter } from "../../shared/EventEmitter";
import type { Connector } from "../connector/Connector";
import type {
  ConnectorChange,
  ConnectorWrite,
} from "../connector/ConnectorRecord";
import type { ChargePointEngine } from "../engine/ChargePointEngine";
import type {
  Reservation,
  ReservationManager,
} from "../reservation/Reservation";
import {
  releaseReserved,
  syncUnspecifiedReservations,
} from "../reservation/reservationModel";
import type { ChargePointStateManager } from "../services/ChargePointStateManager";
import {
  connectorsHeldWith,
  connectorsOfEvse,
} from "../topology/evseConnectors";
import { evseTakenBy } from "../topology/evseExclusion";
import type { Outbox } from "../transport/Outbox";
import type { ConnectorStatusReported } from "../transport/StationEvent";
import {
  isChargePointStatus,
  OCPPStatus,
  type ChargePointErrorCode,
  type ChargePointStatus,
  type StatusNotificationOptions,
} from "../types/OcppTypes";
import { isOcpp2Version } from "../types/OcppVersion";
import { AcknowledgedStatuses } from "./AcknowledgedStatuses";
import type { ChargePoint } from "./ChargePoint";
import type { ChargePointEvents } from "./ChargePointEvents";
import type { ConnectionTimeouts } from "./ConnectionTimeouts";
import { cancelPendingStarts } from "./pendingStarts";
import { ReportedStatuses } from "./ReportedStatuses";
import { toV2ConnectorStatus } from "./runtimeValueKeys";

/** The statuses that say the connector, and so its EVSE, is in use. */
const IN_USE: ReadonlySet<OCPPStatus> = new Set([
  OCPPStatus.Preparing,
  OCPPStatus.Charging,
  OCPPStatus.SuspendedEV,
  OCPPStatus.SuspendedEVSE,
  OCPPStatus.Finishing,
]);

export interface ConnectorStatusOptions {
  /** Send the StatusNotification even when the station enforces the OCPP 1.6
   *  §4.9 transition table and the change is not in it (#618). */
  readonly allowInvalidTransition?: boolean;
  /** What happened at the connector together with the status, in one step. */
  readonly with?: readonly ConnectorChange[];
}

/** What the connector status control needs from its charge point. */
export interface ConnectorStatusHost {
  /** The charge point itself: its public members are called through it so
   *  spies on it still see them, and `syncUnspecifiedReservations` takes it. */
  readonly chargePoint: ChargePoint;
  readonly connectionTimeouts: () => ConnectionTimeouts;
  readonly connectors: () => Map<number, Connector>;
  readonly engine: () => ChargePointEngine;
  readonly events: () => EventEmitter<ChargePointEvents>;
  readonly logger: () => Logger;
  readonly nowDate: () => Date;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
  readonly reservationManager: () => ReservationManager;
  readonly stateManager: () => ChargePointStateManager;
  readonly timers: () => StationTimers;
  /** A write to a connector's engine record. */
  readonly writeConnector: (connectorId: number, write: ConnectorWrite) => void;
}

/**
 * Connector and station status: the writes that report a status, the
 * StatusNotifications the CSMS asks for, and the reservations a status ends or
 * a lapse releases (1.6 §5.13, 2.x H01/H04). The charge point keeps the public
 * methods as thin delegates.
 */
export class ConnectorStatusControl {
  /** An EVSE reset is writing its connectors Unavailable and back. */
  private resetting = false;
  // §7.7: connectorId=0 status MUST be Available / Unavailable / Faulted.
  // The narrower type stops the rest of the code from accidentally setting
  // Charging / Preparing / Reserved etc. on the CP main controller.
  private _stationStatus: ChargePointStatus = OCPPStatus.Unavailable;
  private _stationError = "";
  /** What the CSMS has confirmed. */
  readonly acknowledged = new AcknowledgedStatuses();

  /** What the CSMS has been told: a status may change without being
   *  reported. */
  readonly reported: ReportedStatuses;

  constructor(private readonly host: ConnectorStatusHost) {
    this.reported = new ReportedStatuses(host.timers, () =>
      isOcpp2Version(host.ocppVersion())
        ? 0
        : (host.chargePoint.configuration.getInteger("MinimumStatusDuration") ??
          0),
    );
  }

  /** The charge point's own status (connector 0). Assigning it changes the
   *  field only; {@link setStationStatus} is the write that reports. */
  get stationStatus(): ChargePointStatus {
    return this._stationStatus;
  }

  set stationStatus(status: ChargePointStatus) {
    this._stationStatus = status;
  }

  /** The charge point's error text, "" when it has none. */
  get stationError(): string {
    return this._stationError;
  }

  set stationError(value: string) {
    // Only emit on a real transition. boot() clears the error to "" on every
    // connect, which otherwise emitted a spurious {"event":"error",
    // "data":{"error":""}} on the JSON/event stream before "connected".
    if (this._stationError === value) return;
    this._stationError = value;
    this.host.events().emit("error", { error: value });
  }

  /**
   * A reservation lapsed (its expiry timer, or the ReservationManager sweep)
   * without an explicit CancelReservation. It mirrors the cancel path
   * (H04.FR.03, OCPP 1.6 §5.13): drive the connector back to Available
   * through updateConnectorStatus so the CSMS sees the transition on the wire,
   * but only when it's still Reserved: a connector that moved to
   * Charging/Preparing/etc. in the meantime must not be clobbered. OCPP 2.x
   * then reports the reservation (H04.FR.01, ReservationStatusUpdate
   * `Expired`), after the status as 2.0.1 H04 steps 4-6 / Figure 84 and 2.1
   * Figure 98 show it (one CALL in flight, so send order is wire order).
   */
  onReservationExpired(connectorId: number, reservation: Reservation): void {
    releaseReserved(this.host.chargePoint, connectorId);
    if (isOcpp2Version(this.host.ocppVersion())) {
      this.host.outbox().publish({
        kind: "reservationEnded",
        reservationId: reservation.reservationId,
        status: "Expired",
      });
    }
    syncUnspecifiedReservations(this.host.chargePoint);
  }

  /**
   * OCPP 1.6 §5.13 ("a reservation SHALL be terminated ... when the Charge
   * Point or connector are set to Faulted or Unavailable") and 2.0.1
   * H01.FR.16/17: a connector (or, for connector 0, the whole station) that
   * became Faulted or Unavailable ends the reservations it held. OCPP 2.x
   * reports each as ReservationStatusUpdate `Removed`. The connector keeps
   * the status it just took. An EVSE is reserved as long as one of its connectors
   * is neither.
   */
  private terminateReservationsOf(connectorId: number): void {
    if (this.resetting) return;
    const usable = (c: Connector) =>
      c.id !== connectorId &&
      c.status !== OCPPStatus.Faulted &&
      c.status !== OCPPStatus.Unavailable;
    if (
      connectorId !== 0 &&
      connectorsHeldWith(this.host.chargePoint, connectorId).some(usable)
    ) {
      return;
    }
    const terminated = this.host
      .reservationManager()
      .terminateReservations(connectorId === 0 ? "all" : { connectorId });
    if (!isOcpp2Version(this.host.ocppVersion())) return;
    for (const reservation of terminated) {
      this.host.outbox().publish({
        kind: "reservationEnded",
        reservationId: reservation.reservationId,
        status: "Removed",
      });
    }
  }

  /**
   * Send a StatusNotification.req with explicit errorCode/info/vendorErrorCode
   * — used by scenarios to drive Faulted-with-context paths without mutating
   * the connector's runtime status field (cf. `updateConnectorStatus`).
   *
   * For connectorId === 0, `status` must be Available / Unavailable /
   * Faulted (§7.7); other values are dropped with a warning.
   */
  sendStatusNotificationRaw(
    connectorId: number,
    status: OCPPStatus,
    opts: StatusNotificationOptions,
  ): void {
    if (connectorId === 0 && !isChargePointStatus(status)) {
      this.host
        .logger()
        .warn(
          `Refusing CP-level StatusNotification with status='${status}': only Available/Unavailable/Faulted are valid (§7.7)`,
          LogType.OCPP,
        );
      return;
    }
    this.host.outbox().publish({
      kind: "connectorStatus",
      connectorId,
      status,
      details: {
        errorCode:
          (opts.errorCode as ChargePointErrorCode | undefined) ?? undefined,
        info: opts.info,
        vendorErrorCode: opts.vendorErrorCode,
        vendorId: opts.vendorId,
        timestamp: opts.timestamp,
      },
    });
    if (opts.suppressChargingStateTransactionEvent === false) {
      this.host.outbox().publish({
        kind: "chargingState",
        connectorId: connectorId,
        stated: status,
      });
    }
  }

  /** A change that keeps the 2.x status, on a station that does not report
   *  those (`ocpp2StatusCadence`). */
  private repeatsOcpp2Status(from: OCPPStatus, to: OCPPStatus): boolean {
    return (
      this.host.chargePoint.ocpp2StatusCadence === "newValueOnly" &&
      isOcpp2Version(this.host.ocppVersion()) &&
      from !== to &&
      toV2ConnectorStatus(from) === toV2ConnectorStatus(to)
    );
  }

  /** The StatusNotification of a connector and, on 2.x, what its energy does:
   *  1.6 folds both into the status. */
  private sendStatus(
    connectorId: number,
    status: OCPPStatus,
    opts?: ConnectorStatusReported["details"],
  ): void {
    this.host.outbox().publish({
      kind: "connectorStatus",
      connectorId,
      status,
      details: opts,
    });
    this.host
      .outbox()
      .publish({ kind: "chargingState", connectorId: connectorId });
  }

  setStationStatus(newStatus: ChargePointStatus): void {
    const previousStatus = this._stationStatus;
    this._stationStatus = newStatus;
    if (newStatus === OCPPStatus.Unavailable) {
      // §4.9 note says CP-level (connectorId=0) and individual connector
      // statuses are formally independent. Cascading Unavailable here is a
      // UI-integrity choice: when the CP goes Unavailable (disconnect,
      // ChangeAvailability(0,Inoperative), etc.) the per-connector cards
      // should stop showing stale Operative state.
      this.host.connectors().forEach((connector) => {
        const previousStatus = connector.status;
        if (previousStatus === OCPPStatus.Unavailable) return;
        // Don't clobber a connector mid-transaction. The most common
        // caller is `teardownAfterClose` (WebSocket close), and writing
        // Unavailable here would race with the connector_runtime
        // persistence hook — the last snapshot before shutdown would
        // record Unavailable, and on the next daemon restart the
        // restore would resurrect the transaction inside an Unavailable
        // shell, divergent from the CSMS view that still thinks
        // Charging. Leave the per-connector status alone; the eventual
        // StopTransaction (CSMS-issued or scenario-driven) will move
        // it through Finishing → Available normally.
        if (connector.transaction !== null) return;
        this.host.writeConnector(connector.id, {
          kind: "withdraw",
          report: false,
        });
      });
    }
    this.host
      .events()
      .emit("statusChange", { status: newStatus, previousStatus });
    this.host.stateManager().transitionChargePointStatus(newStatus, {
      source: "boundary-setter",
      timestamp: this.host.nowDate(),
    });
  }

  /**
   * Writes the statuses of a boot, then ends the reservations the result
   * leaves without a usable connector (H01.FR.16/17). Judged one connector at
   * a time, an EVSE of two connectors whose first is Inoperative would lose
   * its reservation while the second still waits for its own status.
   */
  writeBootStatuses(write: () => void): void {
    const held = this.resetting;
    this.resetting = true;
    try {
      write();
    } finally {
      this.resetting = held;
    }
    for (const connector of this.host.connectors().values()) {
      if (
        connector.status === OCPPStatus.Faulted ||
        connector.status === OCPPStatus.Unavailable
      ) {
        this.terminateReservationsOf(connector.id);
      }
    }
  }

  /**
   * Reset one EVSE (2.x B11.FR.08, B12.FR.12/14): its connectors are reported
   * Unavailable and each returns to the state it had, which stays Unavailable for an
   * Inoperative EVSE (B11.FR.02) and Reserved for a reserved one (B11.FR.05).
   * No BootNotification: that belongs to a reset of the whole station
   * (B11.FR.03/04). The caller has already ended the EVSE's transaction.
   */
  resetEvse(evseId: number): void {
    const connectors = connectorsOfEvse(this.host.chargePoint, evseId);
    cancelPendingStarts(connectors, this.host.writeConnector);
    const shown = connectors.filter((c) => c.status !== OCPPStatus.Unavailable);
    // The Unavailable of a reset is passing: the EVSE returns to Reserved
    // (B11.FR.05), so the reservation it holds is not ended by it.
    this.resetting = true;
    try {
      for (const kind of ["withdraw", "offer"] as const) {
        for (const { id } of shown) {
          this.host.writeConnector(id, { kind, report: true });
        }
      }
    } finally {
      this.resetting = false;
    }
  }

  updateAllConnectorsStatus(status: OCPPStatus): void {
    this.host
      .connectors()
      .forEach((connector) =>
        this.host.chargePoint.updateConnectorStatus(connector.id, status),
      );
  }

  /**
   * Change a connector's status and report it with a StatusNotification.
   * `allowInvalidTransition`: send it even when the capability profile
   * enforces the OCPP 1.6 §4.9 transition table and the change is not in it
   * (#618) — an explicit request to send an out-of-table transition. Without
   * it a status that says the connector is in use is ignored while another
   * connector of the EVSE is (#628).
   */
  updateConnectorStatus(
    connectorId: number,
    status: OCPPStatus,
    options: ConnectorStatusOptions = {},
  ): void {
    // Connector 0 represents the charge point main controller (OCPP 1.6J
    // §7.7). It only accepts Available / Unavailable / Faulted; trying to
    // drive it into Charging / Reserved / etc. would create an out-of-spec
    // StatusNotification. Drop with a warning rather than silently coercing.
    if (connectorId === 0) {
      if (!isChargePointStatus(status)) {
        this.host
          .logger()
          .warn(
            `Refusing to set connector 0 (CP main controller) to '${status}': only Available/Unavailable/Faulted are valid per OCPP 1.6 §7.7`,
            LogType.SYSTEM,
          );
        return;
      }
      const previousStatus = this._stationStatus;
      this._stationStatus = status;
      this.host.events().emit("statusChange", { status, previousStatus });
      this.host.stateManager().transitionChargePointStatus(status, {
        source: "connector-0-update",
        timestamp: this.host.nowDate(),
      });
      this.host
        .logger()
        .info(
          `Charge point status updated: ${previousStatus} -> ${status} (connector 0)`,
          LogType.SYSTEM,
        );
      // CP-level Faulted: send via the same path, no specific connector
      // errorCode available, so we'd pass NoError by default. Callers that
      // want to set a CP-level fault should use sendCpFaultedNotification.
      this.reported.report(0, status, () =>
        this.host.outbox().publish({
          kind: "connectorStatus",
          connectorId: 0,
          status,
        }),
      );
      // The station is out of service: no reservation survives (after the
      // status, which the CSMS sees first: H01.FR.16/17).
      if (status !== OCPPStatus.Available) this.terminateReservationsOf(0);
      return;
    }

    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector) {
      this.host
        .logger()
        .error(`Connector ${connectorId} not found`, LogType.SYSTEM);
      return;
    }
    const taken =
      IN_USE.has(status) && !options.allowInvalidTransition
        ? evseTakenBy(this.host.chargePoint, connectorId)
        : undefined;
    if (taken !== undefined) {
      this.host
        .logger()
        .warn(
          `Refusing to set connector ${connectorId} to '${status}': connector ${taken} of the same EVSE is in use (evseBusy)`,
          LogType.SYSTEM,
        );
      return;
    }

    // A fault that clears on a connector made Inoperative while it was Faulted:
    // it shows what its availability gives, and reports that once. A forced
    // status is shown as asked.
    if (
      !options.allowInvalidTransition &&
      connector.status === OCPPStatus.Faulted &&
      (status === OCPPStatus.Available || status === OCPPStatus.Preparing) &&
      connector.availability === "Inoperative" &&
      !connector.transaction
    ) {
      status = OCPPStatus.Unavailable;
    }

    this.host.engine().dispatch({
      type: "connector.write",
      connectorId,
      write: {
        kind: "step",
        changes: [
          ...(options.with ?? []),
          {
            kind: "status",
            status,
            report: true,
            ...(options.allowInvalidTransition
              ? { allowInvalidTransition: true }
              : {}),
          },
        ],
      },
    });
  }

  /**
   * Report the status a connector has although it did not change: after a boot,
   * and when a link comes back the CSMS may know another one. Listeners hear
   * it like a status that was written.
   */
  reportConnectorStatus(connectorId: number): void {
    this.host.writeConnector(connectorId, { kind: "report" });
  }

  /**
   * The rest of a `full` status write, run by the engine right after the
   * record changed and the listeners were told: the connection-timeout timer
   * and the StatusNotification. `sendNotification` false (an out-of-table
   * transition under `statusTransitions: "enforce"`, #618): everything but
   * the StatusNotification.
   * @internal
   */
  afterConnectorStatus(
    connectorId: number,
    status: OCPPStatus,
    previous: OCPPStatus,
    sendNotification = true,
  ): void {
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector) return;

    // §4.9 B6 ConnectionTimeOut: when the connector enters Preparing,
    // start a timer; if it doesn't progress before the timeout, auto-
    // transition to Finishing (= user didn't present an idTag in time).
    if (status === OCPPStatus.Preparing) {
      this.host.connectionTimeouts().start(connectorId);
    } else {
      this.host.connectionTimeouts().clear(connectorId);
    }

    // Faulted state propagates the connector's currentErrorCode; warning-grade
    // notifications during Preparing/Suspended* also do, so the CSMS can
    // see e.g. EVCommunicationError context. NoError is sent for the
    // happy-path transitions.
    const useErrorCode =
      connector.currentErrorCode !== "NoError" || status === OCPPStatus.Faulted;
    if (sendNotification) {
      const errorCode: ChargePointErrorCode = useErrorCode
        ? connector.currentErrorCode
        : "NoError";
      const opts = {
        errorCode,
        info: connector.errorInfo ?? undefined,
        vendorErrorCode: connector.vendorErrorCode ?? undefined,
      };
      this.reported.report(connectorId, status, () =>
        this.repeatsOcpp2Status(previous, status)
          ? this.host
              .outbox()
              .publish({ kind: "chargingState", connectorId: connectorId })
          : this.sendStatus(connectorId, status, opts),
      );
    }

    // A connector that is Faulted or Unavailable holds no reservation: it is
    // ended after the status the CSMS just saw (H01.FR.16/17).
    if (status === OCPPStatus.Faulted || status === OCPPStatus.Unavailable) {
      this.terminateReservationsOf(connectorId);
    }
    syncUnspecifiedReservations(this.host.chargePoint);
  }

  /**
   * Sends a StatusNotification.req for the current state of the given
   * connector (no domain mutation, no events). Used to satisfy
   * TriggerMessage(StatusNotification) from the CSMS.
   *
   * connectorId 0 means the charge-point main controller.
   * connectorId omitted means "fan out to connector 0 + every connector".
   */
  sendCurrentStatusNotification(connectorId?: number): void {
    if (connectorId === undefined) {
      this.host.outbox().publish({
        kind: "connectorStatus",
        connectorId: 0,
        status: this._stationStatus,
      });
      this.host.connectors().forEach((connector) => {
        this.sendStatus(connector.id, connector.status);
      });
      return;
    }
    if (connectorId === 0) {
      this.host.outbox().publish({
        kind: "connectorStatus",
        connectorId: 0,
        status: this._stationStatus,
      });
      return;
    }
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector) {
      this.host
        .logger()
        .error(
          `Connector ${connectorId} not found (TriggerMessage)`,
          LogType.SYSTEM,
        );
      return;
    }
    this.sendStatus(connectorId, connector.status);
  }
}
