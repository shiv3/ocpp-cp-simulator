import { LogType, type Logger } from "../../shared/Logger";
import type { Outbox } from "../transport/Outbox";
import { OCPPStatus } from "../types/OcppTypes";
import { assertEvseFree } from "../topology/evseExclusion";
import { energyFlowsByTransaction } from "../connector/energyFlow";
import { isOcpp2Version } from "../types/OcppVersion";
import type { ChargePoint } from "./ChargePoint";
import type { StartTransactionOptions } from "./ChargePointTypes";
import type { ConfigurationStore } from "./ConfigurationStore";
import type { ConnectionTimeouts } from "./ConnectionTimeouts";

/** What the plug-in flow needs from its charge point. */
export interface PlugInFlowHost {
  /** Public members go through it so spies on the charge point still see
   *  them. */
  readonly chargePoint: Pick<
    ChargePoint,
    | "getConnector"
    | "poweredOff"
    | "startTransaction"
    | "stopTransaction"
    | "topology"
    | "updateConnectorStatus"
  >;
  readonly configuration: () => ConfigurationStore;
  readonly connectionTimeouts: () => ConnectionTimeouts;
  readonly logger: () => Logger;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
}

/**
 * The EV side of the cable (#453): plug-in, unplug, readiness, and the
 * idToken held until the cable arrives (#697). Owns that held token; the
 * charge point keeps the public methods as thin delegates.
 */
export class PlugInFlow {
  /** #697: an idToken authorized before the cable was in, per EVSE;
   *  `TxStartPoint` `EVConnected` starts the transaction at the plug-in, at
   *  whichever connector of the EVSE the cable goes into (#628). */
  private readonly _tokenAwaitingPlugIn = new Map<
    number,
    { tagId: string; options: StartTransactionOptions }
  >();

  constructor(private readonly host: PlugInFlowHost) {}

  /**
   * The EV side of the cable was unplugged (#488). With a running
   * transaction, `StopTransactionOnEVSideDisconnect` (2.x
   * `TxCtrlr.StopTxOnEVSideDisconnect`) decides:
   * - true: the transaction stops with `EVDisconnected` (1.6 §4.9 / §4.10;
   *   2.0.1 E09: Ended, triggerReason `EVCommunicationLost`);
   * - false: the transaction is kept and the connector goes SuspendedEV
   *   (1.6 §4.9 / §4.10) with its energy offer stopped: the register no
   *   longer rises while periodic MeterValues keep going out, and the
   *   derived power is zero outside Charging. On 2.x a
   *   TransactionEvent(Updated) carries chargingState `SuspendedEV` and
   *   triggerReason `EVCommunicationLost` (E10); the StatusNotification
   *   that follows is de-duplicated against it. A second unplug while so
   *   suspended sends nothing.
   * Without a transaction a Preparing, Finishing or Suspended* connector goes
   * Available (1.6 §4.9 B1); an Unavailable, Faulted or Reserved one keeps its
   * status. The EV and cable model (#453) records the cable as unplugged.
   */
  evDisconnected(connectorId: number): void {
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector) {
      this.host
        .logger()
        .error(`Connector ${connectorId} not found`, LogType.TRANSACTION);
      return;
    }

    this._tokenAwaitingPlugIn.delete(this.evseIdOf(connectorId));
    if (!connector.hasRunningTransaction) {
      // Only the states that exist because a cable is plugged in fall back
      // to Available (#453); an unplug does not lift an Unavailable, Faulted
      // or Reserved connector, nor repeat an Available.
      if (
        connector.status === OCPPStatus.Preparing ||
        connector.status === OCPPStatus.Finishing ||
        connector.status === OCPPStatus.SuspendedEV ||
        connector.status === OCPPStatus.SuspendedEVSE
      ) {
        this.host.chargePoint.updateConnectorStatus(
          connectorId,
          OCPPStatus.Available,
          { with: [{ kind: "cable", plugged: false }] },
        );
      } else {
        connector.markEvUnplugged();
      }
      return;
    }
    // A vehicle that is still on the cable and only stopped asking for energy is
    // SuspendedEV with its offer held too; its unplug is a real one.
    const unpluggedBefore = connector.evConnection === "disconnected";
    const showsSuspended =
      connector.energyOfferSuspended &&
      connector.status === OCPPStatus.SuspendedEV;
    connector.markEvUnplugged();

    if (unpluggedBefore && showsSuspended) {
      this.host
        .logger()
        .debug(
          `Connector ${connectorId} EV side already disconnected, ignoring`,
          LogType.TRANSACTION,
        );
      return;
    }

    if (this.host.configuration().stopTransactionOnEVSideDisconnect()) {
      this.host
        .logger()
        .info(
          `Connector ${connectorId} EV side disconnected, stopping the transaction (StopTransactionOnEVSideDisconnect=true)`,
          LogType.TRANSACTION,
        );
      this.host.chargePoint.stopTransaction(connector, "EVDisconnected", {
        triggerReason: "EVCommunicationLost",
        stoppedReason: "EVDisconnected",
      });
      return;
    }

    this.host
      .logger()
      .info(
        `Connector ${connectorId} EV side disconnected, suspending the transaction (StopTransactionOnEVSideDisconnect=false)`,
        LogType.TRANSACTION,
      );
    connector.suspendEnergyOffer();
    if (isOcpp2Version(this.host.ocppVersion())) {
      this.host.outbox().publish({
        kind: "transactionUpdate",
        connectorId: connectorId,
        options: {
          triggerReason: "EVCommunicationLost",
          chargingState: "SuspendedEV",
        },
      });
    }
    if (!showsSuspended) {
      this.host.chargePoint.updateConnectorStatus(
        connectorId,
        OCPPStatus.SuspendedEV,
      );
    }
  }

  /**
   * The status a connector shows when whatever held it (an unavailable
   * period, a reservation, a firmware hold) ends: `Preparing` (2.x `Occupied`)
   * while a cable is recorded and no transaction runs (1.6 §4.9; 2.0.1 G01,
   * H03.FR.10), else `Available`. Without this a plug-in during the hold stayed
   * recorded while `Available` was shown, and the next plug-in was swallowed
   * (#830 review).
   */
  statusWhenFree(connectorId: number): OCPPStatus {
    const connector = this.host.chargePoint.getConnector(connectorId);
    return connector &&
      connectorId !== 0 &&
      !this.host.chargePoint.poweredOff &&
      !connector.hasRunningTransaction &&
      connector.evConnection !== "disconnected"
      ? OCPPStatus.Preparing
      : OCPPStatus.Available;
  }

  /**
   * A cable was plugged into the connector's EV side (#453). Idempotent: a
   * second plug-in changes nothing. An idle `Available` connector reports
   * `Preparing` (1.6 §4.9 transition A2, "insert plug"; 2.x StatusNotification
   * `Occupied`, the cable plugged in before the driver authorizes), which starts the
   * ConnectionTimeOut and allows the authorize / start that follows. A
   * transaction suspended by an EV-side disconnect resumes `Charging` (1.6
   * §4.10; 2.x E10, after the Updated `CablePluggedIn`). In any other state
   * (another running transaction, Unavailable, Faulted, Reserved, power
   * lost) the cable is recorded and the status stays: the plug-in does not
   * lift them. While another connector of the EVSE is in use the cable does not
   * go in: `EvseBusyError` (#628). Unplug with {@link evDisconnected}.
   */
  evPlugIn(connectorId: number): void {
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector || connectorId === 0) {
      this.host
        .logger()
        .error(`Connector ${connectorId} not found`, LogType.TRANSACTION);
      return;
    }
    if (connector.evConnection !== "disconnected") {
      // A cable recorded while the connector shows Available (a path that
      // freed it without looking at the cable) still reports the plug-in.
      if (
        !this.host.chargePoint.poweredOff &&
        !connector.hasRunningTransaction &&
        connector.status === OCPPStatus.Available
      ) {
        this.host.chargePoint.updateConnectorStatus(
          connectorId,
          OCPPStatus.Preparing,
        );
      }
      return;
    }
    assertEvseFree(this.host.chargePoint, connectorId);
    if (connector.hasRunningTransaction && !this.host.chargePoint.poweredOff) {
      connector.markEvPluggedIn();
      // The cable comes back to a transaction an EV-side disconnect
      // suspended (StopTransactionOnEVSideDisconnect=false): 1.6 §4.10, "If
      // the EV is reconnected, energy transfer is allowed again"; 2.0.1 E10,
      // "If the EV Driver plugs the cable back in, the transaction is
      // resumed".
      const resumes =
        connector.status === OCPPStatus.SuspendedEV &&
        connector.energyOfferSuspended;
      const ocpp2 = isOcpp2Version(this.host.ocppVersion());
      if (ocpp2) {
        // E03 (idToken first): the cable arrives after the transaction began.
        // E03.FR.12 / E02.FR.17 (and E10 A1 for a re-plug): Updated,
        // CablePluggedIn, chargingState EVConnected; the EVConnectionTimeOut
        // is over (E03.FR.05 applies only when no EV connects); the energy
        // offer then starts (Charging).
        this.host.connectionTimeouts().clear(connectorId);
        this.host.outbox().publish({
          kind: "transactionUpdate",
          connectorId: connectorId,
          options: {
            triggerReason: "CablePluggedIn",
            chargingState: "EVConnected",
          },
        });
      }
      if (resumes || (ocpp2 && connector.status === OCPPStatus.Preparing)) {
        this.host.chargePoint.updateConnectorStatus(
          connectorId,
          OCPPStatus.Charging,
        );
      }
      return;
    }
    if (
      !this.host.chargePoint.poweredOff &&
      !connector.hasRunningTransaction &&
      connector.status === OCPPStatus.Available
    ) {
      // #697: TxStartPoint EVConnected starts the transaction at the
      // plug-in (Started, CablePluggedIn, EVConnected); the idToken that
      // follows is an Updated event. The start puts the connector in
      // Preparing itself.
      if (
        isOcpp2Version(this.host.ocppVersion()) &&
        connector.availability === "Operative" &&
        this.host.configuration().txStartPoint().includes("EVConnected")
      ) {
        connector.markEvPluggedIn();
        const evseId = this.evseIdOf(connectorId);
        const waiting = this._tokenAwaitingPlugIn.get(evseId);
        this._tokenAwaitingPlugIn.delete(evseId);
        void (async () => {
          await this.host.chargePoint.startTransaction(
            "",
            connectorId,
            undefined,
            undefined,
            {
              awaitAuthorization: true,
              triggerReason: "CablePluggedIn",
              chargingState: "EVConnected",
            },
          );
          // The token authorized before the plug-in joins the transaction
          // the cable just started (Updated Authorized / RemoteStart).
          if (waiting) {
            await this.host.chargePoint.startTransaction(
              waiting.tagId,
              connectorId,
              undefined,
              undefined,
              { ...waiting.options, preAuthorized: true },
            );
          }
        })();
        return;
      }
      this.host.chargePoint.updateConnectorStatus(
        connectorId,
        OCPPStatus.Preparing,
        { with: [{ kind: "cable", plugged: true }] },
      );
      return;
    }
    connector.markEvPluggedIn();
  }

  deferStartUntilPlugIn(
    connectorId: number,
    tagId: string,
    options: StartTransactionOptions,
  ): void {
    this._tokenAwaitingPlugIn.set(this.evseIdOf(connectorId), {
      tagId,
      options,
    });
  }

  private evseIdOf(connectorId: number): number {
    return this.host.chargePoint.topology.evseOf(connectorId) ?? connectorId;
  }

  /**
   * The EV asks for energy (`ready`) or stops asking (#453). Needs a
   * plugged-in cable. With a running transaction, "not ready" suspends the
   * energy offer and reports `SuspendedEV` (1.6 §4.9 C4; 2.x TransactionEvent
   * Updated, chargingState `SuspendedEV`, triggerReason `ChargingStateChanged`),
   * and "ready" resumes `Charging` from that (D3). A 2.x session charges from
   * its Started event on, also while the connector still shows `Preparing`:
   * a pause then is reported all the same (E02.FR.13). Without a transaction
   * the readiness is recorded and nothing is sent. Idempotent.
   */
  evSetReady(connectorId: number, ready: boolean): void {
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector || connectorId === 0) {
      this.host
        .logger()
        .error(`Connector ${connectorId} not found`, LogType.TRANSACTION);
      return;
    }
    if (connector.evConnection === "disconnected") {
      throw new Error(`Connector ${connectorId} has no EV plugged in`);
    }
    const charging =
      connector.status === OCPPStatus.Charging ||
      energyFlowsByTransaction(connector);
    connector.markEvReady(ready);
    if (!connector.hasRunningTransaction) return;
    if (!ready) {
      if (!charging) return;
      connector.suspendEnergyOffer();
      // On 2.x the status write carries the TransactionEvent(Updated).
      this.host.chargePoint.updateConnectorStatus(
        connectorId,
        OCPPStatus.SuspendedEV,
      );
      return;
    }
    if (
      connector.status !== OCPPStatus.SuspendedEV ||
      !connector.energyOfferSuspended
    ) {
      return;
    }
    this.host.chargePoint.updateConnectorStatus(
      connectorId,
      OCPPStatus.Charging,
    );
  }
}
