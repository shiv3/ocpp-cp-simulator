import type { OCPPAvailability } from "../types/OcppTypes";

/**
 * One charge point's per-connector settings (#878): the Operative /
 * Inoperative flag ChangeAvailability set, so "Unavailable persists across
 * reboots" (1.6 §5.2). Connector `0` is the charge point itself.
 *
 * `SqliteConnectorSettingsRepository` keeps them in the `connector_settings`
 * table; {@link NoopConnectorSettingsRepository} backs a charge point without
 * a database, which forgets them.
 */
export interface ConnectorSettingsRepository {
  /** The persisted flag, or `null` if no override is stored. */
  loadAvailability(connectorId: number): OCPPAvailability | null;
  saveAvailability(connectorId: number, availability: OCPPAvailability): void;
  /**
   * Builds up to v0.10.1 stored what was in force at each connector. If the
   * rows are still from such a build and the station is Inoperative, set every
   * connector's own flag Operative, as station Operative did there. Once; a
   * no-op on rows this build wrote.
   */
  resetAvailabilityInForce(): void;
  /** The flag of the connector's EVSE, stored with each connector of an EVSE
   *  that has several (#628). */
  loadEvseAvailability(connectorId: number): OCPPAvailability | null;
  saveEvseAvailability(
    connectorId: number,
    availability: OCPPAvailability,
  ): void;
}

/** A charge point without a database: nothing is stored. */
export class NoopConnectorSettingsRepository implements ConnectorSettingsRepository {
  loadAvailability(_connectorId: number): OCPPAvailability | null {
    return null;
  }

  saveAvailability(
    _connectorId: number,
    _availability: OCPPAvailability,
  ): void {}

  resetAvailabilityInForce(): void {}

  loadEvseAvailability(_connectorId: number): OCPPAvailability | null {
    return null;
  }

  saveEvseAvailability(
    _connectorId: number,
    _availability: OCPPAvailability,
  ): void {}
}
