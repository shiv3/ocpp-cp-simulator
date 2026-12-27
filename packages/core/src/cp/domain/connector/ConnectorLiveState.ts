import type { EVSettings } from "./EVSettings";
import type { ConnectorEnergy, MeteringProgress } from "./ConnectorEnergy";
import type { ConnectorEvSettings } from "./ConnectorEvSettings";
import type { ConnectorVehicle } from "./ConnectorVehicle";

/** The vehicle at a connector, as a snapshot carries it. */
export interface VehicleAtConnector {
  readonly settings: EVSettings;
  /** The settings were set for this connector, so a default pushed later does
   *  not replace them (#105). */
  readonly overridden: boolean;
  /** When it connected (epoch ms); `null` without a cable. */
  readonly connectedAt: number | null;
}

/** What a snapshot carries of a connector and no row holds. */
export interface LiveConnectorState {
  /** Absent in the snapshots of older builds. */
  readonly vehicle?: VehicleAtConnector;
  /** How far the register has integrated the power of the running transaction;
   *  absent when it does not (`meter.energyFromPower`), and in the snapshots of
   *  older builds. */
  readonly metering?: MeteringProgress;
}

/** Reads and puts back the {@link LiveConnectorState} of a connector. */
export class ConnectorLiveState {
  constructor(
    private readonly energy: ConnectorEnergy,
    private readonly evSettings: ConnectorEvSettings,
    private readonly vehicle: ConnectorVehicle,
  ) {}

  read(): LiveConnectorState {
    return {
      vehicle: {
        ...this.evSettings.current(),
        connectedAt: this.vehicle.connectedAt(),
      },
      metering: this.energy.importProgress(),
    };
  }

  /** The vehicle's behavior goes on from the time it was plugged in, and the
   *  register from the energy it had counted. */
  resume({ vehicle, metering }: LiveConnectorState): void {
    if (vehicle) {
      this.vehicle.resumeSession(vehicle.connectedAt);
      this.evSettings.restore(vehicle.settings, vehicle.overridden);
    }
    if (metering) this.energy.resumeImportIntegration(metering);
  }
}
