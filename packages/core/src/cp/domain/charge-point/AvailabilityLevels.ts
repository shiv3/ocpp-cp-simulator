import {
  changeAvailability,
  effectiveAvailability,
  type AvailabilityChange,
  type AvailabilityState,
} from "../../../station-kernel/availability";
import type { Connector } from "../connector/Connector";
import type { ConnectorRuntimeSnapshot } from "../persistence/ConnectorRuntimeRepository";
import type { StationStore } from "../persistence/StationStore";
import type { StationState } from "../services/StationState";
import type { StationTopology } from "../topology/StationTopology";
import { OCPPStatus, type OCPPAvailability } from "../types/OcppTypes";
import { isOcpp2Version } from "../types/OcppVersion";

export interface AvailabilityLevelsHost {
  readonly ocppVersion: () => string;
  readonly stationState: () => StationState;
  readonly store: () => StationStore;
  readonly topology: () => StationTopology;
}

/**
 * The window of the `availability` slice: what ChangeAvailability set on the
 * station, its EVSEs and its connectors. What is in force at a connector, which
 * waits for the end of its session, is the connector's `availability`.
 */
export class AvailabilityLevels {
  constructor(private readonly host: AvailabilityLevelsHost) {}

  private get state(): AvailabilityState | undefined {
    return this.host.stationState().get("availability");
  }

  private get hasLevels(): boolean {
    return isOcpp2Version(this.host.ocppVersion());
  }

  get station(): OCPPAvailability {
    return this.state?.station ? "Inoperative" : "Operative";
  }

  /**
   * Whether the station as a whole is out of service now. One that was set
   * Inoperative still serves while a transaction the change was `Scheduled`
   * behind runs (1.6 §5.2, 2.0.1 G04.FR.06).
   */
  stationWithdrawn(
    connectors: Iterable<
      Pick<Connector, "hasRunningTransaction" | "scheduledAvailability">
    >,
  ): boolean {
    if (this.station === "Operative") return false;
    for (const connector of connectors) {
      if (
        connector.hasRunningTransaction &&
        connector.scheduledAvailability === "Inoperative"
      ) {
        return false;
      }
    }
    return true;
  }

  change(change: AvailabilityChange): void {
    this.host
      .stationState()
      .put("availability", changeAvailability(this.state, change));
  }

  /** What a connector is, or would be after `change`, once no session of its own
   *  holds it back. */
  effective(
    connectorId: number,
    change?: AvailabilityChange,
  ): OCPPAvailability {
    const topology = this.host.topology();
    return effectiveAvailability(
      change ? changeAvailability(this.state, change) : this.state,
      { connectorId, evseId: topology.evseOf(connectorId) ?? connectorId },
      // 1.6 has no levels: connector 0 is every connector (§5.2).
      !this.hasLevels,
    );
  }

  /** The session at the connector ended and `applied` comes into force: the
   *  value that waited there is the connector's own. */
  settle(connectorId: number, applied: OCPPAvailability): void {
    const own = this.state?.scheduled?.[connectorId];
    if (own !== undefined) {
      this.change({ level: "connector", connectorId, to: own });
    } else if (this.effective(connectorId) !== applied) {
      // Restored with the connector: the levels do not know it yet.
      this.change({ level: "connector", connectorId, to: applied });
    }
  }

  /**
   * The stored connector as the levels have it. The levels are stored when a
   * request sets them, the connector when it changes: one whose session the
   * station's Inoperative waits for may have been stored before the request. On
   * 2.x builds up to v0.10.1 let an EVSE that was set Operative serve on an
   * Inoperative station: it is out of service now, or when its session ends.
   *
   * The other way round, the levels learn the connector's own change that waits
   * for its open session: it is stored with the connector alone. A station or
   * an EVSE that is Inoperative may be all that the connector waits for, so one
   * that waits behind it as well is not told apart here.
   */
  underLevels(
    connectorId: number,
    stored: ConnectorRuntimeSnapshot,
  ): ConnectorRuntimeSnapshot {
    const { scheduledAvailability: waiting, transaction } = stored;
    if (
      waiting !== null &&
      transaction &&
      !transaction.stopTime &&
      waiting !== this.effective(connectorId)
    ) {
      this.change({ level: "scheduled", connectorId, to: waiting });
      return stored;
    }
    if (
      stored.availability === "Inoperative" ||
      stored.scheduledAvailability !== null ||
      this.effective(connectorId) === "Operative"
    ) {
      return stored;
    }
    if (stored.transaction && !stored.transaction.stopTime) {
      return { ...stored, scheduledAvailability: "Inoperative" };
    }
    if (!this.hasLevels) return stored;
    const faulted = stored.status === OCPPStatus.Faulted;
    return {
      ...stored,
      availability: "Inoperative",
      status: faulted ? stored.status : OCPPStatus.Unavailable,
    };
  }

  /** The levels as they were stored ("persistent across reboots", 1.6 §5.2,
   *  2.0.1 G03.FR.08, G04.FR.09). */
  load(connectorIds: readonly number[]): void {
    const store = this.host.store();
    if (this.hasLevels) store.resetAvailabilityInForce();
    const stationInoperative = store.loadAvailability(0) === "Inoperative";
    if (stationInoperative)
      this.change({ level: "station", to: "Inoperative" });
    for (const connectorId of connectorIds) {
      const own = store.loadAvailability(connectorId) ?? "Operative";
      // Station Inoperative makes every connector of a 1.6 station Inoperative:
      // an Operative one was named since. A 2.x station does not say.
      const named = stationInoperative && !this.hasLevels;
      if (own === "Inoperative" || named) {
        this.change({ level: "connector", connectorId, to: own });
      }
      const evseId = this.sharedEvseOf(connectorId);
      if (
        evseId !== undefined &&
        store.loadEvseAvailability(connectorId) === "Inoperative"
      ) {
        this.change({ level: "evse", evseId, to: "Inoperative" });
      }
    }
  }

  persist(connectorIds: Iterable<number>): void {
    const store = this.host.store();
    store.changed({
      slice: "connectorSettings",
      connectorId: 0,
      availability: this.station,
    });
    for (const connectorId of connectorIds) {
      const evseId = this.sharedEvseOf(connectorId);
      store.changed({
        slice: "connectorSettings",
        connectorId,
        availability: this.state?.connectors?.includes(connectorId)
          ? "Inoperative"
          : "Operative",
        ...(evseId !== undefined && {
          evseAvailability: this.state?.evses?.includes(evseId)
            ? "Inoperative"
            : "Operative",
        }),
      });
    }
  }

  /** The EVSE of a connector that has others beside it. */
  private sharedEvseOf(connectorId: number): number | undefined {
    const topology = this.host.topology();
    return topology.siblingsOf(connectorId).length > 0
      ? topology.evseOf(connectorId)
      : undefined;
  }
}
