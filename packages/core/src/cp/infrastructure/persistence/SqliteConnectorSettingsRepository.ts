import type { Database } from "../../domain/persistence/Database";
import type { ConnectorSettingsRepository } from "../../domain/persistence/ConnectorSettingsRepository";
import type { OCPPAvailability } from "../../domain/types/OcppTypes";

type Column = "availability" | "evse_availability";

/** One charge point's rows of the `connector_settings` table (#878). */
export class SqliteConnectorSettingsRepository implements ConnectorSettingsRepository {
  constructor(
    private readonly chargePointId: string,
    private readonly database: Database,
  ) {}

  loadAvailability(connectorId: number): OCPPAvailability | null {
    return this.load("availability", connectorId);
  }

  saveAvailability(connectorId: number, availability: OCPPAvailability): void {
    this.save("availability", connectorId, availability);
  }

  // One statement, so a stop halfway leaves either all of it or nothing.
  resetAvailabilityInForce(): void {
    this.database.run(
      "UPDATE connector_settings SET availability_in_force = NULL, " +
        "availability = CASE WHEN connector_id > 0 " +
        "AND availability = 'Inoperative' THEN 'Operative' " +
        "ELSE availability END " +
        "WHERE cp_id = (SELECT cp_id FROM connector_settings " +
        "WHERE cp_id = ? AND connector_id = 0 AND availability_in_force = 1)",
      [this.chargePointId],
    );
  }

  loadEvseAvailability(connectorId: number): OCPPAvailability | null {
    return this.load("evse_availability", connectorId);
  }

  saveEvseAvailability(
    connectorId: number,
    availability: OCPPAvailability,
  ): void {
    this.save("evse_availability", connectorId, availability);
  }

  private load(column: Column, connectorId: number): OCPPAvailability | null {
    const stored = this.database.get<{ value: string | null }>(
      `SELECT ${column} AS value FROM connector_settings WHERE cp_id = ? AND connector_id = ?`,
      [this.chargePointId, connectorId],
    )?.value;
    return stored === "Operative" || stored === "Inoperative" ? stored : null;
  }

  private save(
    column: Column,
    connectorId: number,
    availability: OCPPAvailability,
  ): void {
    this.database.run(
      `INSERT INTO connector_settings (cp_id, connector_id, ${column}) ` +
        "VALUES (?, ?, ?) " +
        `ON CONFLICT (cp_id, connector_id) DO UPDATE SET ${column} = excluded.${column}, ` +
        "availability_in_force = NULL",
      [this.chargePointId, connectorId, availability],
    );
  }
}
