import { OCPPStatus } from "../types/OcppTypes";
import { deliveryPlanOf, type DeliveryPlan } from "./DeliveryPlan";
import { energyFlowsByTransaction, type EnergyFlowSource } from "./energyFlow";
import type { EVSettings } from "./EVSettings";
import { externalTermOf } from "./ExternalLimit";
import type { MeterRealism } from "./MeterRealism";
import {
  chargerTermOf,
  resolveOperatingPoint,
  vehicleTermOf,
  type OperatingPoint,
  type OperatingPointInputs,
  type ScheduleTerm,
} from "./OperatingPoint";
import type { SessionIntent } from "./SessionIntent";
import type { ConnectorVehicle } from "./ConnectorVehicle";

/** What the power resolution needs from the connector that owns it. */
export interface ConnectorPowerHost {
  /** The connector itself: its status, transaction and cable, and the key its
   *  external limits are registered under. */
  readonly connector: EnergyFlowSource & {
    readonly hasRunningTransaction: boolean;
    readonly soc: number | null;
  };
  now(): number;
  scheduleTerm(now: Date): ScheduleTerm;
  /** When a charging profile changes what it allows by itself, epoch ms. */
  profilesSteadyUntil(now: number): number;
  evSettings(): EVSettings;
  sessionIntent(): SessionIntent;
  maxDeliveryPowerW(): number | undefined;
  stationShareW(): number | undefined;
  dcEfficiency(): number | undefined;
  meterRealism(): MeterRealism | undefined;
  effectiveSocAt(registerWh: number, soc: number | null): number | null;
}

/**
 * The power of a connector: at one instant as the operating point, and from an
 * instant on as a plan. Both are resolved from the same inputs.
 */
export class ConnectorPower {
  constructor(
    private readonly host: ConnectorPowerHost,
    private readonly vehicle: ConnectorVehicle,
  ) {}

  /** See `Connector.operatingPoint`. */
  operatingPoint(): OperatingPoint {
    const now = this.host.now();
    return resolveOperatingPoint({
      ...this.inputsAt(now),
      soc: this.host.connector.soc,
      demand: this.vehicle.vehicleDemandTerm(now),
    });
  }

  /** What the power depends on from `at` on, as things are now. */
  deliveryPlan(at: number): DeliveryPlan {
    const point = this.inputsAt(at);
    return deliveryPlanOf({
      point,
      limitsUntil: Math.min(
        this.host.profilesSteadyUntil(at),
        point.external?.until ?? Infinity,
      ),
      demand: this.vehicle.demandOutlook(at),
      deliveredWh: (registerWh) => this.vehicle.deliveredWh(registerWh),
      effectiveSoc: ({ registerWh, soc }) =>
        this.host.effectiveSocAt(registerWh, soc),
    });
  }

  private inputsAt(at: number): Omit<OperatingPointInputs, "soc" | "demand"> {
    const { host } = this;
    const c = host.connector;
    const charging =
      c.status === OCPPStatus.Charging || energyFlowsByTransaction(c);
    return {
      at,
      charging,
      schedule: host.scheduleTerm(new Date(at)),
      vehicle: vehicleTermOf(host.evSettings()),
      session: { initialSoc: host.sessionIntent().initialSoc },
      charger: chargerTermOf(host.maxDeliveryPowerW(), {
        stationShareW: host.stationShareW(),
        conversionEfficiency: host.dcEfficiency(),
      }),
      external: externalTermOf(c),
      meter: {
        realism: host.meterRealism(),
        sessionStartedAt: c.hasRunningTransaction
          ? c.transaction?.startTime?.getTime()
          : undefined,
      },
      fault: {
        // A running transaction in a state where the EVSE energizes the
        // connector; SuspendedEVSE and everything outside the session offer
        // nothing (OCPP 1.6 §7.7, §7.31). A transaction that stays
        // SuspendedEV after an EV-side disconnect has no EV to offer to
        // (#846); an EV that is merely not ready (`ev_ready(false)`) is
        // offered. Charging is not gated: a 2.x start can run Charging before
        // the cable flag is set.
        offering:
          c.hasRunningTransaction &&
          (charging ||
            (c.status === OCPPStatus.SuspendedEV &&
              c.evConnection !== "disconnected")),
        energyOfferSuspended: c.energyOfferSuspended,
        // Resolved after the schedule, as before (#301); E05.FR.02.
        energyHeld: c.invalidIdAllowanceUsedUp(),
      },
    };
  }
}
