import {
  evaluateVehicleBehavior,
  startVehicleSession,
} from "@ocpp-cp-simulator/vehicle/evaluate";
import {
  demandOutlook,
  type DemandOutlook,
} from "@ocpp-cp-simulator/vehicle/outlook";
import type {
  VehicleBehaviorSpec,
  VehicleSnapshot,
} from "@ocpp-cp-simulator/vehicle/contracts";
import { resolveVehicleBehaviorConfig } from "@ocpp-cp-simulator/vehicle/config";
import type { Transaction } from "./Transaction";
import type { EVSettings } from "./EVSettings";
import type { SessionIntent } from "./SessionIntent";

/** What the driver of the vehicle behavior is told. */
export interface VehicleDriverHooks {
  /** Something the power or the vehicle depends on changed. */
  wake(): void;
  /** The register is about to compute the second that ends at `at`. */
  beforeSecond(at: number): void;
  /** The end of the second that runs now, and whether the vehicle's seconds
   *  come before those of the register at one instant; `undefined` without a
   *  behavior. */
  seconds(): { readonly at: number; readonly first: boolean } | undefined;
  /** Go on with the seconds of another instance of the station. */
  resume(at: number, first: boolean, lookNow: boolean): void;
}

/** What the vehicle-behavior view needs from the connector that owns it. */
export interface ConnectorVehicleHost {
  now(): number;
  evCableConnected(): boolean;
  vehicleConnectedAt(): number | null;
  setVehicleConnectedAt(value: number | null): void;
  evSettings(): EVSettings;
  sessionIntent(): SessionIntent;
  transaction(): Transaction | null;
  hasRunningTransaction(): boolean;
  meterValueWh(): number;
  effectiveSocPercent(): number | null;
  /** The register value that gives `soc`, `Infinity` for none. */
  registerWhAtSoc(soc: number): number;
  /** The earliest instant the register can read that value by itself. */
  earliestRegisterAt(registerWh: number): number;
}

/**
 * The vehicle behavior of a connector: its snapshot and the demand term of the
 * operating point (#835). Moved verbatim out of `Connector` (#877); the fields
 * stay on the connector and are reached through the host.
 */
export class ConnectorVehicle {
  constructor(private readonly host: ConnectorVehicleHost) {}

  /** The behavior the vehicle follows, resolved from its EV settings
   *  (`vehicleBehavior`), `null` when none is set (#835). */
  get vehicleBehavior(): VehicleBehaviorSpec | null {
    return resolveVehicleBehaviorConfig(this.host.evSettings().vehicleBehavior);
  }

  /** Stamp the instant the vehicle connected, if a cable is on and nothing
   *  was stamped yet: a vehicle that was there before its behavior was set
   *  keeps its plug-in time (#835). */
  ensureVehicleSession(): void {
    if (
      this.host.evCableConnected() &&
      this.host.vehicleConnectedAt() === null
    ) {
      this.host.setVehicleConnectedAt(this.host.now());
    }
  }

  /** When the vehicle connected; `null` without a cable. */
  connectedAt(): number | null {
    return this.host.vehicleConnectedAt();
  }

  /** Go on with a vehicle that had connected at `at`; without a cable there is
   *  none. */
  resumeSession(at: number | null): void {
    if (this.host.evCableConnected()) this.host.setVehicleConnectedAt(at);
  }

  /**
   * What the vehicle wants now, separately from what the connector delivers
   * (#835): its phase, its demand and the state of its objective. `null`
   * without a behavior or a cable. Pure: the same connector state at the same
   * instant gives the same snapshot.
   */
  vehicleSnapshot(): VehicleSnapshot | null {
    return this.vehicleSnapshotAt(this.host.now());
  }

  private vehicleSnapshotAt(now: number): VehicleSnapshot | null {
    const inputs = this.behaviorInputs(now);
    return inputs && evaluateVehicleBehavior(...inputs);
  }

  /** How long the demand of {@link vehicleSnapshot} stays as it is at `now`,
   *  `undefined` where that is `null`. */
  demandOutlook(now: number): DemandOutlook | undefined {
    const inputs = this.behaviorInputs(now);
    return inputs ? demandOutlook(...inputs) : undefined;
  }

  /**
   * The first instant (epoch ms, never too late) at which the clock or a
   * register that runs by itself may change what the vehicle wants.
   */
  steadyUntil(): number {
    const outlook = this.demandOutlook(this.host.now());
    if (!outlook) return Infinity;
    const { until, endsAtWh, endsAtSoc } = outlook;
    const meterStart = this.host.transaction()?.meterStart ?? 0;
    return Math.min(
      until,
      endsAtWh === undefined
        ? Infinity
        : this.host.earliestRegisterAt(meterStart + endsAtWh),
      endsAtSoc === undefined
        ? Infinity
        : this.host.earliestRegisterAt(this.host.registerWhAtSoc(endsAtSoc)),
    );
  }

  /** The energy the running session delivered when the register reads
   *  `meterValueWh`; 0 outside a session. */
  deliveredWh(meterValueWh: number): number {
    const transaction = this.host.transaction();
    return transaction && this.host.hasRunningTransaction()
      ? Math.max(0, meterValueWh - (transaction.meterStart ?? 0))
      : 0;
  }

  private behaviorInputs(
    now: number,
  ): Parameters<typeof evaluateVehicleBehavior> | null {
    const spec = this.vehicleBehavior;
    if (!spec || !this.host.evCableConnected()) return null;
    const intent = this.host.sessionIntent();
    const settings = this.host.evSettings();
    return [
      {
        ...spec,
        intent: {
          ...(intent.targetSoc !== undefined && {
            targetSoc: intent.targetSoc,
          }),
          ...(intent.requestedWh !== undefined && {
            requestedEnergyWh: intent.requestedWh,
          }),
          ...(intent.departureAt !== undefined && {
            departureAt: intent.departureAt,
          }),
          ...spec.intent,
        },
      },
      {
        ...(settings.maxChargingPowerKw > 0 && {
          maxPowerW: settings.maxChargingPowerKw * 1000,
        }),
        ...(settings.batteryCapacityKwh > 0 && {
          batteryCapacityWh: settings.batteryCapacityKwh * 1000,
        }),
        ...(settings.chargingCurve &&
          settings.chargingCurve.length > 0 && {
            chargingCurve: settings.chargingCurve,
          }),
      },
      startVehicleSession(this.host.vehicleConnectedAt() ?? now),
      {
        soc: this.host.effectiveSocPercent(),
        deliveredWh: this.deliveredWh(this.host.meterValueWh()),
      },
      now,
    ];
  }

  /** The demand term of the resolution: absent without a behavior (the
   *  vehicle asks for all it can take), else what the vehicle asks for now. */
  vehicleDemandTerm(now: number): { requestedW: number } | undefined {
    const snapshot = this.vehicleSnapshotAt(now);
    if (!snapshot) return undefined;
    return {
      requestedW: snapshot.demand.readyToCharge
        ? snapshot.demand.requestedPowerW
        : 0,
    };
  }
}
