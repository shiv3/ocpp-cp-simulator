import type { Database } from "../../../domain/persistence/Database";
import { capabilityProfile } from "./0026-capability-profile";
import { migration0027FleetTemplates } from "./0027-fleet-templates";
import { transportOptions } from "./0028-transport-options";
import { migration0029BehaviorParams } from "./0029-behavior-params";
import { migration0030ReservationAuthorizeIdTag } from "./0030-reservation-authorize-id-tag";
import { migration0031ChargerCapabilities } from "./0031-charger-capabilities";
import { migration0032MeterValueQuirks } from "./0032-meter-value-quirks";
import { migration0033TxEndedSamples } from "./0033-tx-ended-samples";
import { migration0034ConnectorCable } from "./0034-connector-cable";
import { migration0035LocalAuthList } from "./0035-local-auth-list";
import { migration0036ConnectorFacts } from "./0036-connector-facts";
import { migration0037StationTopology } from "./0037-station-topology";
import { migration0038EvseAvailability } from "./0038-evse-availability";
import { migration0039AvailabilityInForce } from "./0039-availability-in-force";
import { migration0043OcppIdentity } from "./0043-ocpp-identity";
import { migration0040DisplayMessages } from "./0040-display-messages";
import { migration0041TlsRoots } from "./0041-tls-roots";
import { migration0042TlsTrust } from "./0042-tls-trust";
import { migration0044BootOnReconnect } from "./0044-boot-on-reconnect";
import { migration0045LogGaps } from "./0045-log-gaps";

/**
 * Forward migrations 26 and later, one file per version.
 *
 * Versions 3..25 are the legacy `if (stored < N)` branches in `runMigrations`
 * (schema.ts); they stay where they are. To add migration N+1:
 *
 *   1. Create `migrations/NNNN-<slug>.ts` exporting a {@link Migration}
 *      whose `version` is N+1 (N = the current `SCHEMA_VERSION`).
 *   2. Append it to {@link MIGRATIONS} below (one import line, one list line).
 *
 * `SCHEMA_VERSION` is derived from the last entry, so nothing else changes.
 * Two PRs that both take N+1 collide on the list line, and the guard test in
 * `__tests__/migrations.bun.test.ts` fails if the versions are not unique,
 * contiguous and ascending.
 */
export interface Migration {
  /** The schema version this migration produces. */
  readonly version: number;
  /** Short slug, matching the file name. */
  readonly name: string;
  /** Idempotent: guard `ALTER TABLE` with a `PRAGMA table_info` probe. */
  up(db: Database): void;
}

/** The highest version handled by the legacy branches in `runMigrations`. */
export const LEGACY_SCHEMA_VERSION = 25;

export const MIGRATIONS: readonly Migration[] = [
  capabilityProfile,
  migration0027FleetTemplates,
  transportOptions,
  migration0029BehaviorParams,
  migration0030ReservationAuthorizeIdTag,
  migration0031ChargerCapabilities,
  migration0032MeterValueQuirks,
  migration0033TxEndedSamples,
  migration0034ConnectorCable,
  migration0035LocalAuthList,
  migration0036ConnectorFacts,
  migration0037StationTopology,
  migration0038EvseAvailability,
  migration0039AvailabilityInForce,
  migration0040DisplayMessages,
  migration0041TlsRoots,
  migration0042TlsTrust,
  migration0043OcppIdentity,
  migration0044BootOnReconnect,
  migration0045LogGaps,
];

/** Problems with a migration list; empty when it is well formed. */
export function validateMigrations(
  migrations: readonly Migration[],
  legacyVersion: number = LEGACY_SCHEMA_VERSION,
): string[] {
  const problems: string[] = [];
  let expected = legacyVersion + 1;
  for (const m of migrations) {
    if (m.version !== expected) {
      problems.push(
        `migration "${m.name}" has version ${m.version}, expected ${expected}`,
      );
    }
    expected = m.version + 1;
  }
  return problems;
}

/** The schema version a migration list ends at. */
export function latestVersion(
  migrations: readonly Migration[],
  legacyVersion: number = LEGACY_SCHEMA_VERSION,
): number {
  return migrations.length > 0
    ? migrations[migrations.length - 1].version
    : legacyVersion;
}
