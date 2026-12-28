import type { EVSettings } from "./EVSettings";
import type { ConnectorEnergy } from "./ConnectorEnergy";
import type { MeteringProgress } from "./ImportIntegral";
import type { ConnectorEvSettings } from "./ConnectorEvSettings";
import type { ConnectorVehicle, VehicleDriverHooks } from "./ConnectorVehicle";

/** The vehicle at a connector, as a snapshot carries it. */
export interface VehicleAtConnector {
  readonly settings: EVSettings;
  /** The settings were set for this connector, so a default pushed later does
   *  not replace them (#105). */
  readonly overridden: boolean;
  /** When it connected (epoch ms); `null` without a cable. */
  readonly connectedAt: number | null;
}

/**
 * The grids of one second a session is computed on: the register's and the one
 * the vehicle is looked at. Each is an instant at which a second ends (epoch
 * ms).
 */
export interface SessionSeconds {
  readonly register?: number;
  readonly vehicle?: number;
  /** Which comes first where both end at one instant. */
  readonly vehicleFirst?: boolean;
}

/** What a snapshot carries of a connector and no row holds. */
export interface LiveConnectorState {
  /** Absent in the snapshots of older builds. */
  readonly vehicle?: VehicleAtConnector;
  /** How far the register has integrated the power of the running transaction;
   *  absent when it does not (`meter.energyFromPower`), and in the snapshots of
   *  older builds. */
  readonly metering?: MeteringProgress;
  /** Absent in the snapshots of older builds. */
  readonly seconds?: SessionSeconds;
}

/** Reads and puts back the {@link LiveConnectorState} of a connector. */
export class ConnectorLiveState {
  constructor(
    private readonly energy: ConnectorEnergy,
    private readonly evSettings: ConnectorEvSettings,
    private readonly vehicle: ConnectorVehicle,
    private readonly driver: () => VehicleDriverHooks | null,
  ) {}

  read(): LiveConnectorState {
    return {
      vehicle: {
        ...this.evSettings.current(),
        connectedAt: this.vehicle.connectedAt(),
      },
      metering: this.energy.integral.progress(),
      seconds: this.seconds(),
    };
  }

  private seconds(): SessionSeconds | undefined {
    const register = this.energy.integral.nextSecond();
    const vehicle = this.driver()?.seconds();
    if (register === undefined && !vehicle) return undefined;
    return {
      ...(register !== undefined && { register }),
      ...(vehicle && { vehicle: vehicle.at, vehicleFirst: vehicle.first }),
    };
  }

  /**
   * The vehicle's behavior goes on from the time it was plugged in, and the
   * register from the energy it had counted, both on their seconds. The
   * restored settings ask for a look at the vehicle now; it is made only when
   * the station had one due (`lookNow`).
   */
  resume(
    { vehicle, metering, seconds }: LiveConnectorState,
    lookNow = false,
  ): void {
    if (vehicle) {
      this.vehicle.resumeSession(vehicle.connectedAt);
      this.evSettings.restore(vehicle.settings, vehicle.overridden);
    }
    if (metering) this.energy.integral.resume(metering, seconds?.register);
    if (vehicle && seconds?.vehicle !== undefined) {
      const first = seconds.vehicleFirst === true;
      this.driver()?.resume(seconds.vehicle, first, lookNow);
    }
  }
}
