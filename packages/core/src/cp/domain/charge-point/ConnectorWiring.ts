import type { StationTimers } from "../services/StationTimers";
import { LogType, type Logger } from "../../shared/Logger";
import type { EventEmitter } from "../../shared/EventEmitter";
import type { SimClock } from "../../shared/clock";
import { Connector } from "../connector/Connector";
import type { ChargePointEngine } from "../engine/ChargePointEngine";
import type { ConnectorWrite } from "../connector/ConnectorRecord";
import { blockSiblings } from "../topology/evseExclusion";
import { OCPPStatus } from "../types/OcppTypes";
import type { StationStore } from "../persistence/StationStore";
import { AvailabilityLevels } from "./AvailabilityLevels";
import type { AuthorizationFlow } from "./AuthorizationFlow";
import type { ChargePoint } from "./ChargePoint";
import type { ChargePointEvents } from "./ChargePointEvents";
import {
  dcEfficiencyFor,
  maxDeliveryPowerWFor,
  meterRealismFor,
} from "./ChargerCapabilities";
import type {
  AutoMeterValueSetting,
  ChargePointTransportOptions,
} from "./ChargePointTypes";
import type { ChargingProfileStore } from "./ChargingProfileStore";
import type { StationState } from "../services/StationState";
import type { StationTopology } from "../topology/StationTopology";
import type { MeterSampling } from "./MeterSampling";
import { connectorsHeldWith } from "../topology/evseConnectors";
import { VehicleBehaviorDriver } from "./VehicleBehaviorDriver";
import { resumeAfterEvseSuspension } from "./resumeAfterEvseSuspension";
import { isCharging } from "../connector/energyFlow";

/** What the connector wiring needs from its charge point. */
export interface ConnectorWiringHost {
  /** Public members go through it so spies on the charge point still see
   *  them. */
  readonly chargePoint: Pick<
    ChargePoint,
    | "evSetReady"
    | "clearChargingProfiles"
    | "configuration"
    | "connectorNumber"
    | "engine"
    | "getConnector"
    | "ocppVersion"
    | "poweredOff"
    | "runPendingResetOnIdle"
    | "stopTransaction"
    | "topology"
    | "updateConnectorStatus"
  >;
  readonly authorizationFlow: () => AuthorizationFlow;
  readonly ocppVersion: () => string;
  readonly stationState: () => StationState;
  readonly topology: () => StationTopology;
  readonly clock: () => SimClock;
  readonly timers: () => StationTimers;
  readonly connectors: () => Map<number, Connector>;
  readonly engine: () => ChargePointEngine;
  readonly events: () => EventEmitter<ChargePointEvents>;
  readonly store: () => StationStore;
  readonly logger: () => Logger;
  readonly sampling: () => MeterSampling;
  readonly stationProfiles: () => ChargingProfileStore;
  readonly vehicleDrivers: () => Map<number, VehicleBehaviorDriver>;
  readonly writeConnector: (connectorId: number, write: ConnectorWrite) => void;
}

/**
 * Creation of the station's connectors and the listeners that tie each of
 * them to the charge point (auto stop, schedule pause, periodic sampling,
 * vehicle behavior). Called once from the charge point constructor, at the
 * place the loop used to be.
 */
export class ConnectorWiring {
  /** Station, EVSE and connector availability. */
  readonly levels: AvailabilityLevels;

  constructor(private readonly host: ConnectorWiringHost) {
    this.levels = new AvailabilityLevels(host);
  }

  createConnectors(
    connectorCount: number,
    chargerCapabilities: ChargePointTransportOptions["chargerCapabilities"],
    autoMeterValueSetting: AutoMeterValueSetting | null,
  ): void {
    // The limits kept in the station's state decide what a session draws.
    this.host
      .stationState()
      .watch(["chargingProfiles", "externalLimits"], (change) =>
        [...this.host.connectors().values()].reduceRight<() => void>(
          (make, connector) => () => connector.change(make),
          change,
        )(),
      );
    this.levels.load(
      Array.from({ length: connectorCount }, (_, index) => index + 1),
    );
    for (let connectorId = 1; connectorId <= connectorCount; connectorId++) {
      const connector = new Connector(
        connectorId,
        this.host.logger(),
        () => this.host.stationProfiles(),
        this.host.clock(),
        this.host.timers(),
      );
      connector.setMaxDeliveryPowerW(
        maxDeliveryPowerWFor(chargerCapabilities, connectorId),
      );
      connector.setMeterRealism(
        meterRealismFor(chargerCapabilities, connectorId),
      );
      connector.setDcEfficiency(
        dcEfficiencyFor(chargerCapabilities, connectorId),
      );
      // §5.2: Unavailable set via ChangeAvailability persists across
      // reboots. Restore the persisted value before any event listeners
      // have a chance to react.
      this.host.engine().attachConnector(connector);
      if (this.levels.effective(connectorId) === "Inoperative") {
        this.host.writeConnector(connectorId, {
          kind: "availability",
          availability: "Inoperative",
        });
      }
      if (autoMeterValueSetting?.enabled) {
        connector.setIncrementFallback({
          intervalSeconds: autoMeterValueSetting.interval,
          incrementValue: autoMeterValueSetting.value,
        });
      }
      // When the connector signals an auto-stop (e.g. target SoC reached),
      // end the in-flight transaction the same way the user would.
      connector.events.on("autoStopRequested", ({ reason }) => {
        if (this.host.chargePoint.poweredOff) return;
        this.host
          .logger()
          .info(
            `Connector ${connectorId} auto-stop requested (${reason})`,
            LogType.TRANSACTION,
          );
        this.host.chargePoint.stopTransaction(connector, undefined, {
          triggerReason: "EnergyLimitReached",
        });
      });
      // §5.10 / §5.16: when the active schedule period switches between
      // limit=0 and a non-zero limit during a live transaction, the CP
      // should reflect that on the OCPP layer by toggling Charging ↔
      // SuspendedEVSE so the CSMS sees the pause.
      connector.events.on("scheduleLimitChange", ({ paused, watts }) => {
        if (!connector.transaction) return;
        if (paused && isCharging(connector)) {
          this.host
            .logger()
            .info(
              `Connector ${connectorId} schedule period limit=0 (W), pausing → SuspendedEVSE`,
              LogType.OCPP,
            );
          this.host.chargePoint.updateConnectorStatus(
            connectorId,
            OCPPStatus.SuspendedEVSE,
          );
        } else if (
          !paused &&
          connector.status === OCPPStatus.SuspendedEVSE &&
          !connector.energyHeld
        ) {
          this.host
            .logger()
            .info(
              `Connector ${connectorId} schedule period limit=${watts}W, resuming → Charging`,
              LogType.OCPP,
            );
          resumeAfterEvseSuspension(this.host.chargePoint, connector);
        }
      });
      // #722: MeterValueSampleInterval drives the periodic MeterValues of a
      // 1.x transaction and the TransactionEvent(Updated) of a 2.x one
      // (TxUpdatedInterval, E02.FR.10); read when the transaction starts.
      connector.events.on("transactionChange", ({ transaction }) => {
        if (transaction && connector.hasRunningTransaction) {
          this.host.sampling().startPeriodicSampling(connector);
          this.host.sampling().startTxEndedSampling(connector);
        } else {
          this.host.sampling().stopPeriodicSampling(connectorId);
          this.host.sampling().stopTxEndedSampling(connectorId);
        }
      });
      // A transaction restored after a daemon restart is running again and
      // gets its sampler back (the restore itself emits no transactionChange).
      connector.events.on("transactionRestored", () => {
        this.host.sampling().startPeriodicSampling(connector);
        this.host.sampling().startTxEndedSampling(connector);
      });
      // The MaxEnergyOnInvalidId allowance ran out (E05.FR.03 → .02).
      connector.events.on("invalidIdEnergyExhausted", () => {
        this.host.authorizationFlow().reportEnergyHeld(connector);
      });
      this.host.connectors().set(connectorId, connector);
      this.host.vehicleDrivers().set(
        connectorId,
        new VehicleBehaviorDriver(
          connector,
          this.host.timers(),
          this.host.clock(),
          {
            setReady: (id, ready) => {
              if (this.host.chargePoint.poweredOff) return;
              if (
                this.host.chargePoint.getConnector(id)?.evConnection ===
                "disconnected"
              ) {
                return;
              }
              this.host.chargePoint.evSetReady(id, ready);
            },
            requestStop: (id) => {
              if (this.host.chargePoint.poweredOff) return;
              // Asked on every tick: once the authorization ended (E15.FR.05),
              // the transaction waits for the cable, not for another stop.
              if (connector.transaction?.authorizationEnded) return;
              this.host
                .logger()
                .info(
                  `Connector ${id} vehicle asked to end the session`,
                  LogType.TRANSACTION,
                );
              // E15.FR.04: StopAuthorized + StoppedByEV. 1.6 has no such
              // Reason (EVDisconnected is the cable leaving), so none is set.
              this.host.chargePoint.stopTransaction(connector, undefined, {
                triggerReason: "StopAuthorized",
                stoppedReason: "StoppedByEV",
              });
            },
          },
          connectorId,
        ),
      );
    }
  }

  removeConnector(connectorId: number): boolean {
    const connector = this.host.connectors().get(connectorId);
    if (!connector) return false;

    // The profiles of a 2.x EVSE go with its last connector.
    if (connectorsHeldWith(this.host.chargePoint, connectorId).length < 2) {
      this.host.chargePoint.clearChargingProfiles(
        connectorId,
        {},
        "ConnectorRemoved",
      );
    }
    this.host.sampling().stopPeriodicSampling(connectorId);
    this.host.sampling().stopTxEndedSampling(connectorId);
    // The driver's own 1 s timer outlives Connector.dispose() and would keep
    // calling evSetReady / stopTransaction on a connector the station no longer
    // has (#864 review).
    this.host.vehicleDrivers().get(connectorId)?.dispose();
    this.host.vehicleDrivers().delete(connectorId);
    connector.dispose();
    this.host.engine().detachConnector(connectorId);
    const removed = this.host.connectors().delete(connectorId);
    if (removed) {
      this.host.events().emit("connectorRemoved", { connectorId });
      blockSiblings(this.host.chargePoint, connectorId);
      // 1.6 §9.1.16: the key is the number of connectors the station has.
      this.host.chargePoint.configuration.setRuntimeValue(
        "NumberOfConnectors",
        this.host.chargePoint.connectorNumber,
      );
      // Removing a busy connector may make a station-wide OnIdle reset
      // runnable. runPendingResetOnIdle still waits if any remaining target
      // has a running transaction.
      this.host.chargePoint.runPendingResetOnIdle();
    }
    return removed;
  }

  /** Store the availability a ChangeAvailability set (1.6 §5.2: it persists
   *  across reboots). */
  persistAvailability(): void {
    this.levels.persist(this.host.connectors().keys());
  }

  /** The meter-value increment the connectors fall back on when no register
   *  is fed (the `autoMeterValueSetting`). */
  applyIncrementFallback(setting: AutoMeterValueSetting | null): void {
    this.host.connectors().forEach((connector) => {
      connector.setIncrementFallback(
        setting?.enabled
          ? {
              intervalSeconds: setting.interval,
              incrementValue: setting.value,
            }
          : null,
      );
    });
  }
}
