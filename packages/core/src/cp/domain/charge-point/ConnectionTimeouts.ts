import { LogType, type Logger } from "../../shared/Logger";
import type { StationTimers } from "../services/StationTimers";
import { OCPPStatus } from "../types/OcppTypes";
import { isOcpp2Version } from "../types/OcppVersion";
import type { Connector } from "../connector/Connector";
import type { ChargePoint } from "./ChargePoint";
import type { ConfigurationStore } from "./ConfigurationStore";

/** The kind of the watchdog deadlines in the station's timers. */
const CONNECTION_TIMEOUT = "connectionTimeout";

/** What the connection timeouts need from their charge point. */
export interface ConnectionTimeoutsHost {
  /** Public members go through it so spies on the charge point still see
   *  them. */
  readonly chargePoint: Pick<
    ChargePoint,
    "getConnector" | "poweredOff" | "stopTransaction" | "updateConnectorStatus"
  >;
  readonly configuration: () => ConfigurationStore;
  readonly logger: () => Logger;
  readonly ocppVersion: () => string;
  readonly timers: () => StationTimers;
}

/**
 * The ConnectionTimeOut / EVConnectionTimeOut watchdog of each connector
 * (#527). Owns the timers; the charge point clears them all on close.
 */
export class ConnectionTimeouts {
  // §4.9 B6: per-connector ConnectionTimeOut watchdog. Started when a
  // connector enters Preparing, cleared on any other transition. If the
  // timer fires we auto-transition the connector to Finishing. Each watchdog
  // is the deadline `connectionTimeout:<connectorId>` of the station's timers.
  private registered = false;

  constructor(private readonly host: ConnectionTimeoutsHost) {}

  /** Cancel every watchdog (connection closed). */
  clearAll(): void {
    this.host.timers().cancelKind(CONNECTION_TIMEOUT);
  }

  /** OCPP 1.x (#527): a connector whose transaction runs is past
   *  ConnectionTimeOut. It waits in Preparing for StartTransaction.conf,
   *  which a CALLERROR resend can hold back for longer than the timeout.
   *  On 2.x the setting is TxCtrlr/EVConnectionTimeOut, which targets
   *  exactly a transaction started before the cable is plugged in, so a
   *  running transaction does not hold it back there. */
  private holdsConnectionTimeout(connectorId: number): boolean {
    return (
      !isOcpp2Version(this.host.ocppVersion()) &&
      !!this.host.chargePoint.getConnector(connectorId)?.hasRunningTransaction
    );
  }

  /** The EV connected and its transaction is authorized: only the energy is
   *  still to come, and that is not what EVConnectionTimeOut waits for. A
   *  transaction the cable started keeps waiting for its idToken (#697). */
  private evConnectedInTime(connector: Connector): boolean {
    return (
      connector.evConnection !== "disconnected" &&
      !connector.transaction?.awaitingAuthorization
    );
  }

  start(connectorId: number): void {
    this.clear(connectorId);
    const timeoutSec = this.host.configuration()?.connectionTimeOut();
    if (timeoutSec <= 0 || this.holdsConnectionTimeout(connectorId)) return;
    if (!this.registered) {
      // The charge point builds its timers after its collaborators, so the
      // handler is registered on first use.
      this.registered = true;
      this.host
        .timers()
        .register(CONNECTION_TIMEOUT, (key) => this.expire(Number(key)));
    }
    this.host
      .timers()
      .arm(`${CONNECTION_TIMEOUT}:${connectorId}`, timeoutSec * 1000);
  }

  private expire(connectorId: number): void {
    if (this.host.chargePoint.poweredOff) return; // no power: nothing ends or changes (#798)
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector || connector.status !== OCPPStatus.Preparing) return;
    // E03.FR.05: on 2.x a transaction already started without the EV
    // connecting in time is ended (stoppedReason Timeout, triggerReason
    // EVConnectTimeout). 1.6 keeps the B6 Preparing → Finishing move.
    if (
      isOcpp2Version(this.host.ocppVersion()) &&
      connector.hasRunningTransaction
    ) {
      if (this.evConnectedInTime(connector)) return;
      this.host
        .logger()
        .info(
          `Connector ${connectorId} EVConnectionTimeOut elapsed; ending the transaction (E03.FR.05)`,
          LogType.TRANSACTION,
        );
      this.host.chargePoint.stopTransaction(connector, undefined, {
        triggerReason: "EVConnectTimeout",
        stoppedReason: "Timeout",
      });
      if (connector.status === OCPPStatus.Preparing) {
        this.host.chargePoint.updateConnectorStatus(
          connectorId,
          OCPPStatus.Finishing,
        );
      }
      return;
    }
    if (this.holdsConnectionTimeout(connectorId)) return;
    this.host
      .logger()
      .info(
        `Connector ${connectorId} ConnectionTimeOut elapsed; transitioning Preparing → Finishing (§4.9 B6)`,
        LogType.OCPP,
      );
    this.host.chargePoint.updateConnectorStatus(
      connectorId,
      OCPPStatus.Finishing,
    );
  }

  clear(connectorId: number): void {
    this.host.timers().cancel(`${CONNECTION_TIMEOUT}:${connectorId}`);
  }
}
