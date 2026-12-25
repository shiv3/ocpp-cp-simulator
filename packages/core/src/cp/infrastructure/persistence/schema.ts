/**
 * Current schema for the simulator state DB.
 *
 * The same SQL runs against `bun:sqlite` (daemon) and sql.js (browser).
 * Tables are entity-shaped rather than KV so a human can `sqlite3 .schema`
 * the daemon DB and read it. JSON columns hold domain DTOs verbatim —
 * those shapes already evolve with OCPP changes, so packing them as JSON
 * keeps the schema stable while the data inside drifts.
 *
 * Migration policy: versions 3..25 are the legacy `if (stored < N)` branches
 * in `runMigrations`. A new migration is a file in `migrations/` appended to
 * `MIGRATIONS` (see `migrations/index.ts`); SCHEMA_VERSION follows the last
 * entry, so it is never edited by hand. The previous persistence layer was
 * localStorage and we explicitly do NOT carry it forward.
 */
export const SCHEMA_VERSION = latestVersion(MIGRATIONS);

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- #314: which file a scenario was loaded from, when it came from one over the
-- control plane. The definition itself lives in \`scenarios\` and is restored
-- either way; without this the *watch* was not, so a restarted --watch daemon
-- came back holding a frozen snapshot of a file it believed it was watching --
-- the exact failure \`charge_points.id_tag_file\` exists to prevent, on the other
-- half of the feature. Daemon-only, and deliberately not a column on
-- \`scenarios\`: a source path is meaningless to the browser services that share
-- that table's repository.
CREATE TABLE IF NOT EXISTS watched_scenario_files (
  cp_id        TEXT NOT NULL,
  connector_id INTEGER NOT NULL,
  scenario_id  TEXT NOT NULL,
  path         TEXT NOT NULL,
  PRIMARY KEY (cp_id, connector_id, scenario_id)
);

CREATE TABLE IF NOT EXISTS scenarios (
  cp_id        TEXT NOT NULL,
  connector_id INTEGER NOT NULL,
  scenario_id  TEXT NOT NULL,
  name         TEXT NOT NULL,
  enabled      INTEGER NOT NULL,
  updated_at   TEXT NOT NULL,
  definition   TEXT NOT NULL,
  -- #338: which startup flag generated this row, e.g.
  -- \`--scenario=/abs/path.json\` or \`--scenario-template=<id>\`; or
  -- \`legacy:<base>\` for a clock-suffixed id an older build generated (set by
  -- the v19 migration). NULL means user-authored, and a NULL row is never
  -- pruned. Written by the daemon's startup install on a row it creates;
  -- a re-save under the same key keeps it, deleting the row drops it. Every boot removes the marked rows its flags no longer call
  -- for — see \`pruneStaleStartupScenarios\` in \`apps/cli/src/server/startServer.ts\`.
  startup_source TEXT,
  PRIMARY KEY (cp_id, connector_id, scenario_id)
);
CREATE INDEX IF NOT EXISTS scenarios_by_cp_conn
  ON scenarios (cp_id, connector_id);

CREATE TABLE IF NOT EXISTS connector_settings (
  cp_id          TEXT NOT NULL,
  connector_id   INTEGER NOT NULL,
  auto_meter     TEXT,
  -- Seeded background traffic (#300), same shape and lifetime as auto_meter.
  auto_traffic   TEXT,
  availability   TEXT,
  evse_availability TEXT,
  soc_meter_sync INTEGER,
  PRIMARY KEY (cp_id, connector_id)
);

CREATE TABLE IF NOT EXISTS charging_profiles (
  cp_id               TEXT NOT NULL,
  connector_id        INTEGER NOT NULL,
  charging_profile_id INTEGER NOT NULL,
  stack_level         INTEGER NOT NULL,
  purpose             TEXT NOT NULL,
  profile             TEXT NOT NULL,
  PRIMARY KEY (cp_id, connector_id, charging_profile_id)
);

CREATE TABLE IF NOT EXISTS configuration (
  cp_id TEXT NOT NULL,
  key   TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (cp_id, key)
);

CREATE TABLE IF NOT EXISTS pending_messages (
  cp_id        TEXT NOT NULL,
  message_id   TEXT NOT NULL,
  action       TEXT NOT NULL,
  connector_id INTEGER,
  payload      TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  seq          INTEGER,
  PRIMARY KEY (cp_id, message_id)
);
CREATE INDEX IF NOT EXISTS pending_by_cp
  ON pending_messages (cp_id, created_at);

-- Authorization Cache (#452): the latest identifier information the CSMS
-- returned (OCPP 1.6 §3.5.1, 2.0.1 C10), valid and NOT-valid alike. Kept
-- across restarts (1.6 §3.5.1 + errata 3.4, C10.FR.02). Dates are ISO 8601;
-- \`expires_at\` is the idTagInfo expiryDate / cacheExpiryDateTime.
CREATE TABLE IF NOT EXISTS authorization_cache (
  cp_id        TEXT NOT NULL,
  id_token     TEXT NOT NULL,
  status       TEXT NOT NULL,
  expires_at   TEXT,
  parent_id    TEXT,
  inserted_at  TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (cp_id, id_token)
);

CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- High-frequency log entries from the CP domain (every OCPP message, every
-- scenario tick, every state transition). Writes are debounced + capped
-- by LogRepository to avoid thrashing the sql.js → IndexedDB flush in
-- the browser. AUTOINCREMENT id gives us a stable ordering and lets the
-- retention sweep prune oldest-first without comparing timestamps.
CREATE TABLE IF NOT EXISTS logs (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  cp_id     TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  level     TEXT NOT NULL,
  log_type  TEXT NOT NULL,
  message   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS logs_by_cp_ts
  ON logs (cp_id, id);

-- Daemon-mode charge point registry. Persists the CP-creation params so a
-- daemon restart with --state-db restores every CP that was registered
-- (via CLI bootstrap or POST /v1/cp) before the previous shutdown. The
-- browser doesn't write this table — local mode uses the Config row in
-- \`kv\` for the same job (config.Experimental.ChargePointIDs drives
-- useChargePoints.syncLocalChargePoints).
CREATE TABLE IF NOT EXISTS charge_points (
  cp_id          TEXT PRIMARY KEY,
  ws_url         TEXT NOT NULL,
  -- Every supervision URL, as a JSON array, when the charge point was given
  -- more than one (#296). \`ws_url\` stays a single string so every reader
  -- that predates this column keeps working; this is the failover config,
  -- which would otherwise be silently lost on a daemon restart.
  supervision_urls TEXT,
  url_distribution TEXT,
  -- Resolved idTags as a JSON array (#299), plus how the charge point picks
  -- among them. Resolved at creation; a \`file\` that changes later only
  -- changes a running charge point when the daemon runs with --watch (#314).
  id_tags TEXT,
  id_tag_distribution TEXT,
  -- The \`idTagPool.file\` \`id_tags\` was read from, when it came from a file
  -- (#314). Without it a restored charge point comes back with the tags but
  -- with nothing for --watch to watch.
  id_tag_file TEXT,
  connectors     INTEGER NOT NULL,
  vendor         TEXT NOT NULL,
  model          TEXT NOT NULL,
  ocpp_version   TEXT,
  central_system_url TEXT,
  soap_callback_url TEXT,
  soap_path      TEXT,
  security_profile INTEGER,
  authorization_key TEXT,
  cpo_name       TEXT,
  tls_ca_path    TEXT,
  tls_cert_path  TEXT,
  tls_key_path   TEXT,
  basic_auth     TEXT,
  boot_notif     TEXT,
  created_at     TEXT NOT NULL,
  -- Operator labels as a JSON object of string values (#446), e.g.
  -- {"site":"oberkirch-01","env":"lab"}. NULL when the charge point has none.
  labels         TEXT,
  -- Ids of the loaded behaviors (--behavior) this charge point runs, a JSON
  -- array of strings. NULL: every loaded behavior (the default).
  behaviors      TEXT,
  -- #347: 1 when the scheduler's in-transaction samples ride OCPP 2.x
  -- TransactionEvent(Updated); NULL (a row older than the column) is off.
  tx_updated_meter_values INTEGER,
  -- #593: off | warn | enforce, the OCPP 1.6J inbound CALL validation mode.
  -- NULL (a row older than the column) is the default, warn.
  inbound_validation TEXT,
  -- #618: JSON static capability profile; NULL is none.
  capability_profile TEXT,
  -- #609: the per-charge-point transport settings (reconnect policy, ...), a
  -- JSON object. NULL: the built-in behaviour.
  transport_options TEXT,
  -- #654: a JSON object of behavior id to params object; NULL (a row older
  -- than the column) is no params, every behavior runs with its defaults.
  behavior_params TEXT,
  -- #595: 1 when OCPP 1.6 ReserveNow authorizes the reservation's idTag first;
  -- NULL (a row older than the column) is off.
  reservation_authorize_id_tag INTEGER,
  -- #327: a JSON object of the charger-side delivery caps per connector;
  -- NULL (a row older than the column) is no cap.
  charger_capabilities TEXT,
  -- #1133: "," when OCPP 1.6 meter values use a decimal comma; NULL is ".".
  meter_value_decimal_separator TEXT,
  -- #1134: 1 when periodic / clock-aligned samples go out with no sampled
  -- values; NULL (a row older than the column) is off.
  empty_meter_values INTEGER,
  -- #628: a JSON object, how the connectors group into EVSEs; NULL is one
  -- connector per EVSE.
  topology TEXT
);

-- Per-CP UI / operator state. Currently holds the "desired connected"
-- flag: when the operator clicks Connect we set it to 1, so a reload (or
-- daemon restart) brings the CP back up automatically.
--
-- Kept separate from \`charge_points\` because:
--   - Browser local mode doesn't write \`charge_points\` (Config drives
--     that side), but it DOES write this table.
--   - Per-CP state is a UI / runtime concern that drifts independently of
--     the immutable creation params.
-- Named, reusable charge point descriptions (#297). The hardware half, where
-- \`scenarios\` is the behaviour half. Daemon-side only: the browser has no
-- registry to instantiate one into.
CREATE TABLE IF NOT EXISTS blueprints (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  definition  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Heterogeneous fleet templates (#445): blueprint and scenario-template ids
-- composed into one reusable fleet. Daemon-side only, like \`blueprints\`.
${FLEET_TEMPLATES_TABLE_SQL}

-- Local authorization list (D3 of docs/analyses/station-core.md): its version
-- and entries as one JSON object per charge point, the \`localAuthList\` slice
-- of the station document.
${LOCAL_AUTH_LIST_TABLE_SQL}

CREATE TABLE IF NOT EXISTS charge_point_state (
  cp_id             TEXT PRIMARY KEY,
  desired_connected INTEGER NOT NULL DEFAULT 0,
  updated_at        TEXT NOT NULL
);

-- Per-connector runtime state needed to survive a daemon restart in the
-- middle of an OCPP transaction. Without this, a pod restart on
-- Kubernetes (or any --state-db host where the process can die
-- mid-charge) leaves the CSMS holding a Charging transaction while the
-- simulator comes back up with every connector pinned to Available, and
-- StatusNotification / MeterValues stop arriving until an operator
-- manually intervenes.
--
-- Scope is the OCPP-visible state plus the in-flight transaction JSON
-- and the meter accumulator. Since v3 we also persist scenario execution
-- position so that a daemon restart mid-transaction resumes the same
-- scenario node instead of replaying from the top (which previously left
-- the Charging connector parked at "Wait for RemoteStartTransaction"
-- forever, since the scenario never reaches its meterValue node again).
CREATE TABLE IF NOT EXISTS connector_runtime (
  cp_id                            TEXT NOT NULL,
  connector_id                     INTEGER NOT NULL,
  status                           TEXT NOT NULL,
  availability                     TEXT NOT NULL,
  scheduled_availability           TEXT,
  transaction_json                 TEXT,
  cable_plugged                    INTEGER,
  facts_json                       TEXT,
  meter_value_wh                   INTEGER NOT NULL DEFAULT 0,
  soc_percent                      REAL,
  soc_awaits_next_transaction      INTEGER,
  last_auto_started_scenario_key   TEXT,
  scenario_position_json           TEXT,
  updated_at                       TEXT NOT NULL,
  PRIMARY KEY (cp_id, connector_id)
);

-- Transaction-end meter history (#1049): one row per entry, appended as recorded.
${TX_ENDED_SAMPLES_TABLE_SQL}

-- The charger engine's own state across a restart: the firmware, log and
-- diagnostics statuses and the \`ctx.state\` of behavior code, as one JSON
-- document per charge point. Connectors keep their rows in \`connector_runtime\`.
CREATE TABLE IF NOT EXISTS engine_state (
  cp_id      TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Finished scenario runs (#388): the history \`scenario.runs.list\` pages
-- through, and the full reports \`scenario_report\` returns. The columns
-- are what the listing filters and sorts on; \`summary_json\` is the listing
-- row and \`report_json\` the whole report, so a page of runs never parses a
-- transcript. \`seq\` is record order: retention evicts a charge point's
-- lowest ones (ScenarioRunRepository.MAX_RUNS_PER_CP).
CREATE TABLE IF NOT EXISTS scenario_runs (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  cp_id           TEXT NOT NULL,
  run_id          TEXT NOT NULL,
  connector_id    INTEGER NOT NULL,
  scenario_id     TEXT NOT NULL,
  started_at      TEXT NOT NULL,
  ended_at        TEXT NOT NULL,
  execution_state TEXT NOT NULL,
  verdict         TEXT NOT NULL,
  summary_json    TEXT NOT NULL,
  report_json     TEXT NOT NULL,
  UNIQUE (cp_id, run_id)
);
CREATE INDEX IF NOT EXISTS scenario_runs_cp_started
  ON scenario_runs (cp_id, started_at);
CREATE INDEX IF NOT EXISTS scenario_runs_cp_scenario
  ON scenario_runs (cp_id, scenario_id);

-- Charging-session history (#447): one row per transaction the charge point
-- ran, normalized across OCPP versions; the listing \`sessions.list\` pages
-- through. \`session_json\` is the whole ChargingSession; the columns are
-- what the listing filters and sorts on, and \`ended_at IS NULL\` finds the
-- sessions a restart has to reconcile. \`seq\` is record order, the
-- tie-break. Retention evicts a charge point's ended sessions with the
-- oldest end (\`ended_at\`, else \`started_at\`)
-- (ChargingSessionRepository.MAX_SESSIONS_PER_CP).
CREATE TABLE IF NOT EXISTS charging_sessions (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  cp_id         TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  connector_id  INTEGER NOT NULL,
  started_at    TEXT NOT NULL,
  ended_at      TEXT,
  outcome       TEXT NOT NULL,
  session_json  TEXT NOT NULL,
  UNIQUE (cp_id, session_id)
);
CREATE INDEX IF NOT EXISTS charging_sessions_cp_started
  ON charging_sessions (cp_id, started_at);

-- Saved vehicle profiles (#458): reusable vehicles, hand-made or imported
-- from a catalog, that a connector, the default EV settings or a scenario
-- take a copy of. \`body\` is the whole profile (specs, curve, the user's
-- edits, provenance); never an API key.
CREATE TABLE IF NOT EXISTS vehicle_profiles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  body        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Installed certificates (#456): trust anchors from InstallCertificate
-- (\`kind\` = 'root') and chains from CertificateSigned ('chain'), in the
-- domain's version-neutral \`certificate_use\`. \`body\` holds the PEM(s) and
-- their precomputed hash data; public material only. Pending CSRs and
-- private keys are never stored.
CREATE TABLE IF NOT EXISTS certificates (
  cp_id           TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  kind            TEXT NOT NULL,
  certificate_use TEXT NOT NULL,
  body            TEXT NOT NULL,
  installed_at    TEXT NOT NULL,
  PRIMARY KEY (cp_id, seq)
);

-- OCPP 2.x variable monitors installed by SetVariableMonitoring (#457),
-- persistent across reboots (N07.FR.13). \`monitor\` is the domain
-- VariableMonitor as JSON; \`triggered\` is whether a threshold monitor's
-- value is beyond its threshold, so a value back in range after a restart
-- still sends the cleared event (N07.FR.14). The station's hardwired and
-- preconfigured monitors are stored the same way (#538); the row with
-- \`monitor_id\` 0 holds \`{"activeMonitoringBase": …}\`, the base last set
-- by SetMonitoringBase, and is not a monitor.
CREATE TABLE IF NOT EXISTS variable_monitors (
  cp_id       TEXT NOT NULL,
  monitor_id  INTEGER NOT NULL,
  monitor     TEXT NOT NULL,
  triggered   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (cp_id, monitor_id)
);

-- OCPP 2.x display messages set by SetDisplayMessage, persistent across
-- reboots (O01.FR.10): the MessageInfoType as JSON, one row per id.
${DISPLAY_MESSAGES_TABLE_SQL}
`;

/**
 * One row per table `SCHEMA_SQL` creates, and how the two cleanup paths treat
 * it (#326). This is the single source of truth those paths iterate:
 *
 * - `resetOnStateReset` — `state.reset` (`resetSimulatorState`) truncates the
 *   table. Only `schema_meta` is kept, so the next boot does not re-run the
 *   migrations against an empty slate.
 * - `perCp` — the table is keyed by `cp_id`, and deleting a charge point
 *   (`CPRegistry.persistRemove`) removes its rows here. Rows that survived a
 *   delete used to come back when the same id was re-created.
 *
 * A `CREATE TABLE` added to `SCHEMA_SQL` without a row here fails
 * `tables.bun.test.ts`, which is the point: "a new table is missing from a
 * cleanup path" is a failing test, not a review finding.
 */
export interface TableSpec {
  readonly name: string;
  /** Keyed by a `cp_id` column; deleted with the charge point. */
  readonly perCp: boolean;
  /** Truncated by `state.reset`. */
  readonly resetOnStateReset: boolean;
}

export const TABLES: readonly TableSpec[] = [
  { name: "schema_meta", perCp: false, resetOnStateReset: false },
  { name: "watched_scenario_files", perCp: true, resetOnStateReset: true },
  { name: "scenarios", perCp: true, resetOnStateReset: true },
  { name: "connector_settings", perCp: true, resetOnStateReset: true },
  { name: "charging_profiles", perCp: true, resetOnStateReset: true },
  { name: "configuration", perCp: true, resetOnStateReset: true },
  { name: "pending_messages", perCp: true, resetOnStateReset: true },
  { name: "authorization_cache", perCp: true, resetOnStateReset: true },
  { name: "local_auth_list", perCp: true, resetOnStateReset: true },
  { name: "kv", perCp: false, resetOnStateReset: true },
  { name: "logs", perCp: true, resetOnStateReset: true },
  { name: "charge_points", perCp: true, resetOnStateReset: true },
  { name: "blueprints", perCp: false, resetOnStateReset: true },
  { name: "fleet_templates", perCp: false, resetOnStateReset: true },
  { name: "charge_point_state", perCp: true, resetOnStateReset: true },
  { name: "connector_runtime", perCp: true, resetOnStateReset: true },
  { name: "tx_ended_samples", perCp: true, resetOnStateReset: true },
  { name: "engine_state", perCp: true, resetOnStateReset: true },
  { name: "scenario_runs", perCp: true, resetOnStateReset: true },
  { name: "charging_sessions", perCp: true, resetOnStateReset: true },
  { name: "vehicle_profiles", perCp: false, resetOnStateReset: true },
  { name: "certificates", perCp: true, resetOnStateReset: true },
  { name: "variable_monitors", perCp: true, resetOnStateReset: true },
  { name: "display_messages", perCp: true, resetOnStateReset: true },
];

/** Names of the tables `state.reset` truncates, in `TABLES` order. */
export function tablesResetOnStateReset(): readonly string[] {
  return TABLES.filter((t) => t.resetOnStateReset).map((t) => t.name);
}

/** Names of the `cp_id`-keyed tables a charge point delete cascades to. */
export function perChargePointTables(): readonly string[] {
  return TABLES.filter((t) => t.perCp).map((t) => t.name);
}

import type { Database } from "../../domain/persistence/Database";
import { latestVersion, MIGRATIONS, type Migration } from "./migrations";
import {
  readStoredVersion,
  SchemaVersionMismatchError,
} from "./storedSchemaVersion";

export {
  SchemaVersionCorruptError,
  SchemaVersionMismatchError,
} from "./storedSchemaVersion";
import { FLEET_TEMPLATES_TABLE_SQL } from "./migrations/0027-fleet-templates";
import { LOCAL_AUTH_LIST_TABLE_SQL } from "./migrations/0035-local-auth-list";
import { TX_ENDED_SAMPLES_TABLE_SQL } from "./migrations/0033-tx-ended-samples";
import { DISPLAY_MESSAGES_TABLE_SQL } from "./migrations/0040-display-messages";
import {
  LEGACY_STARTUP_SOURCE_PREFIX,
  legacyGeneratedBaseId,
} from "./legacyStartupInstances";

/**
 * Apply pending schema changes. Idempotent — running on an up-to-date DB
 * is a no-op aside from re-stamping schema_meta. Always call once when a
 * `Database` is opened.
 *
 * Version handling:
 *   - DB version  < SCHEMA_VERSION → run all forward migrations. The
 *     v1 → v2 case (adding `connector_runtime`) needs no dedicated
 *     branch because SCHEMA_SQL re-runs every call and uses
 *     `CREATE TABLE IF NOT EXISTS`.
 *   - DB version == SCHEMA_VERSION → no-op aside from re-stamping.
 *   - DB version  > SCHEMA_VERSION → throw {@link SchemaVersionMismatchError}.
 *     Older simulator running against a DB the newer simulator wrote;
 *     bail out instead of corrupting it.
 *   - Not a whole number → throw {@link SchemaVersionCorruptError}.
 */
export function runMigrations(
  db: Database,
  migrations: readonly Migration[] = MIGRATIONS,
): void {
  const targetVersion = latestVersion(migrations);
  // Read and check the stored version before anything is written: an older
  // build used to run its table-create pass into a newer file and only then
  // refuse it (SPEC-14).
  const stored = readStoredVersion(db);
  if (stored > targetVersion) {
    throw new SchemaVersionMismatchError(stored, targetVersion);
  }
  // A no-op on an already-migrated DB.
  db.exec(SCHEMA_SQL);

  // v2 → v3: add `scenario_position_json` column to `connector_runtime`
  // so a daemon restart can resume the scenario at the saved node instead
  // of replaying from the START node. SQLite has no `ADD COLUMN IF NOT
  // EXISTS`, so we probe pragma table_info first.
  if (stored < 3) {
    const cols = db.all<{ name: string }>(
      "PRAGMA table_info(connector_runtime)",
    );
    const have = new Set(cols.map((c) => c.name));
    if (!have.has("scenario_position_json")) {
      db.exec(
        "ALTER TABLE connector_runtime ADD COLUMN scenario_position_json TEXT",
      );
    }
  }

  // v3 → v4: persist the daemon CP's OCPP version so restored charge
  // points keep the same protocol instead of falling back to OCPP 1.6.
  // SQLite has no `ADD COLUMN IF NOT EXISTS`, so we probe pragma
  // table_info first.
  if (stored < 4) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    const have = new Set(cols.map((c) => c.name));
    if (!have.has("ocpp_version")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN ocpp_version TEXT");
    }
  }

  // v4 → v5: persist OCPP 1.5 SOAP transport fields plus OCPP 1.6
  // security-profile metadata and TLS file paths for daemon restore.
  // Private key material stays out of SQLite; restore re-reads
  // tls_key_path and fails closed if it cannot.
  if (stored < 5) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    const have = new Set(cols.map((c) => c.name));
    if (!have.has("central_system_url")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN central_system_url TEXT");
    }
    if (!have.has("soap_callback_url")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN soap_callback_url TEXT");
    }
    if (!have.has("soap_path")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN soap_path TEXT");
    }
    if (!have.has("security_profile")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN security_profile INTEGER");
    }
    if (!have.has("authorization_key")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN authorization_key TEXT");
    }
    if (!have.has("cpo_name")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN cpo_name TEXT");
    }
    if (!have.has("tls_ca_path")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN tls_ca_path TEXT");
    }
    if (!have.has("tls_cert_path")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN tls_cert_path TEXT");
    }
    if (!have.has("tls_key_path")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN tls_key_path TEXT");
    }
  }

  // v5 → v6: persist monotonic per-CP `seq` column for stable ordering
  // of pending messages enqueued in the same millisecond (e.g., during
  // close-time salvage). Fresh DBs get the column in SCHEMA_SQL; older DBs
  // are migrated via ALTER + backfill. After migration, load() orders by
  // seq so same-millisecond bursts maintain enqueue order across restarts.
  if (stored < 6) {
    const cols = db.all<{ name: string }>(
      "PRAGMA table_info(pending_messages)",
    );
    const have = new Set(cols.map((c) => c.name));
    if (!have.has("seq")) {
      db.exec("ALTER TABLE pending_messages ADD COLUMN seq INTEGER");
    }
    // Backfill seq from rowid (stable, monotonic within the table).
    db.run("UPDATE pending_messages SET seq = rowid WHERE seq IS NULL");
    // Create index for efficient reload by (cp_id, seq).
    db.exec(
      "CREATE INDEX IF NOT EXISTS pending_by_cp_seq ON pending_messages (cp_id, seq)",
    );
  }

  // v6 → v7: persist the supervision-URL list and its distribution policy
  // (#296). `ws_url` still holds the single URL every other reader expects;
  // without these two columns a charge point created with a list came back
  // from `--state-db` with failover silently disabled — the one thing the
  // feature exists to provide.
  if (stored < 7) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    const have = new Set(cols.map((c) => c.name));
    if (!have.has("supervision_urls")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN supervision_urls TEXT");
    }
    if (!have.has("url_distribution")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN url_distribution TEXT");
    }
  }

  // v7 → v8: blueprints (#297). A new table, so the migration only has to
  // create it; `CREATE TABLE IF NOT EXISTS` in SCHEMA_SQL covers fresh DBs.
  if (stored < 8) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS blueprints (" +
        "id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, " +
        "definition TEXT NOT NULL, updated_at TEXT NOT NULL)",
    );
  }

  // v8 → v9: the idTag pool (#299). Without these a charge point created with
  // a pool came back from `--state-db` drawing nothing, silently falling back
  // to the hard-coded literal.
  if (stored < 9) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    const have = new Set(cols.map((c) => c.name));
    if (!have.has("id_tags")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN id_tags TEXT");
    }
    if (!have.has("id_tag_distribution")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN id_tag_distribution TEXT");
    }
  }

  // v9 → v10: seeded background traffic (#300). Without it a connector
  // configured to generate traffic came back from `--state-db` idle, with
  // nothing to say the configuration had been dropped.
  if (stored < 10) {
    const cols = db.all<{ name: string }>(
      "PRAGMA table_info(connector_settings)",
    );
    if (!new Set(cols.map((c) => c.name)).has("auto_traffic")) {
      db.exec("ALTER TABLE connector_settings ADD COLUMN auto_traffic TEXT");
    }
  }

  // v10 → v12: persist whether `soc_percent` is waiting for the transaction
  // that starts next, rather than describing one that has already run (#301).
  // A restored connector otherwise cannot tell a value left behind by a
  // finished session from one a user set while the connector was idle, and the
  // next transaction inherits the previous car's charge. Rows written before
  // this column have NULL, read as `false` — treated as a leftover, which is
  // the safe direction.
  //
  // There is no separate v11 step: v11 added `soc_is_meter_derived` for the
  // same feature, was never released, and recorded how the value arrived
  // rather than whose it is — a distinction that turned out not to drive any
  // behaviour and could not represent this case. A database stamped 11 by an
  // earlier build of that branch migrates forward here and simply carries the
  // unused column.
  if (stored < 12) {
    const cols = db.all<{ name: string }>(
      "PRAGMA table_info(connector_runtime)",
    );
    if (!new Set(cols.map((c) => c.name)).has("soc_awaits_next_transaction")) {
      db.exec(
        "ALTER TABLE connector_runtime " +
          "ADD COLUMN soc_awaits_next_transaction INTEGER",
      );
    }
  }

  // v12 → v13: file hot-reload (#314). The idTag pool's source path, so a
  // daemon restarted with --watch can watch the same file again instead of
  // coming back with the tags and no watch.
  //
  // This branch developed against 11 and then 12, and both numbers were taken
  // on `main` before it merged — 11 by a column that was never released and 12
  // by `soc_awaits_next_transaction`. Rather than skip a number silently, the
  // whole of this feature's schema lands in one step at 13. A database stamped
  // 11 or 12 by an earlier build of *this* branch already has some of what
  // follows, which is why every statement here is `IF NOT EXISTS` or guarded by
  // a `PRAGMA table_info` check: re-running the step is a no-op, not an error.
  if (stored < 13) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    if (!new Set(cols.map((c) => c.name)).has("id_tag_file")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN id_tag_file TEXT");
    }
    // Second half of the same feature: the scenario file a control-plane
    // `load_scenario { file }` / `run_scenario_file` was loaded from, so its
    // watch is re-established on restart. The startup flags (`--scenario`,
    // `--scenario-template-file`) re-register by themselves because the
    // bootstrap runs again; only the control-plane loads were lost.
    db.exec(
      "CREATE TABLE IF NOT EXISTS watched_scenario_files (" +
        "cp_id TEXT NOT NULL, connector_id INTEGER NOT NULL, " +
        "scenario_id TEXT NOT NULL, path TEXT NOT NULL, " +
        "PRIMARY KEY (cp_id, connector_id, scenario_id))",
    );
  }

  // v13 → v14 (#388): the `scenario_runs` history table and its indexes. All
  // are `IF NOT EXISTS` in SCHEMA_SQL, which already ran above; the step is
  // here so the version bump has a recorded reason.

  // v14 → v15 (#458): the `vehicle_profiles` table, `IF NOT EXISTS` in
  // SCHEMA_SQL like the step above.

  // v15 → v16 (#446): charge-point labels. Guarded like the v13 column so a
  // database that already has it (re-run, or a pre-release build) is a no-op.
  if (stored < 16) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    if (!new Set(cols.map((c) => c.name)).has("labels")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN labels TEXT");
    }
  }

  // v16 → v17 (#447): the `charging_sessions` history table and its index,
  // `IF NOT EXISTS` in SCHEMA_SQL like the v14 step.

  // v17 → v18 (#456): the `certificates` table (installed roots and signed
  // chains), `IF NOT EXISTS` in SCHEMA_SQL like the v14 step.

  // v18 → v19 (#338): `scenarios.startup_source`, what generated a startup
  // row. A row written before the column existed cannot say whether a flag or
  // an operator produced it, so it stays NULL — user-authored, the direction
  // in which the startup prune leaves it alone. The one exception is an id
  // only a generator ever minted: the clock-suffixed instance ids of older
  // builds, matched exactly (see `legacyStartupInstances.ts`) and recorded as
  // `legacy:<base>`. The prune removes such a row once a boot installs its
  // stable successor on the same connector, as the builds that minted it did.
  if (stored < 19) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(scenarios)");
    if (!new Set(cols.map((c) => c.name)).has("startup_source")) {
      db.exec("ALTER TABLE scenarios ADD COLUMN startup_source TEXT");
    }
    const unmarked = db.all<{
      cp_id: string;
      connector_id: number;
      scenario_id: string;
    }>(
      "SELECT cp_id, connector_id, scenario_id FROM scenarios " +
        "WHERE startup_source IS NULL",
    );
    for (const row of unmarked) {
      const base = legacyGeneratedBaseId(
        row.cp_id,
        row.connector_id,
        row.scenario_id,
      );
      if (base === null) continue;
      db.run(
        "UPDATE scenarios SET startup_source = ? " +
          "WHERE cp_id = ? AND connector_id = ? AND scenario_id = ?",
        [
          `${LEGACY_STARTUP_SOURCE_PREFIX}${base}`,
          row.cp_id,
          row.connector_id,
          row.scenario_id,
        ],
      );
    }
  }

  // v19 → v20 (#452): the `authorization_cache` table, `IF NOT EXISTS` in
  // SCHEMA_SQL like the v14 step.

  // v20 → v21 (#457): the `variable_monitors` table, `IF NOT EXISTS` in
  // SCHEMA_SQL like the v14 step.

  // v21 → v22 (#347): `charge_points.tx_updated_meter_values`. Guarded like
  // the v16 column; existing rows stay NULL, which restores as off.
  if (stored < 22) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    if (!new Set(cols.map((c) => c.name)).has("tx_updated_meter_values")) {
      db.exec(
        "ALTER TABLE charge_points ADD COLUMN tx_updated_meter_values INTEGER",
      );
    }
  }

  // v22 → v23: the `engine_state` table (charger engine: notification statuses
  // and behavior `ctx.state`), `IF NOT EXISTS` in SCHEMA_SQL like the v14 step.
  // Additive: a database of an earlier version loads with no row, which reads
  // as the initial state.

  // v23 → v24: `charge_points.behaviors`, the ids of the loaded behaviors a
  // charge point runs. NULL (every row of an older database) means all of
  // them, which is what ran before. Guarded like the v16 column.
  if (stored < 24) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    if (!new Set(cols.map((c) => c.name)).has("behaviors")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN behaviors TEXT");
    }
  }

  // v24 → v25 (#593): `charge_points.inbound_validation`. Guarded like the
  // v16 column; existing rows stay NULL, which restores as the default (warn).
  if (stored < 25) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    if (!new Set(cols.map((c) => c.name)).has("inbound_validation")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN inbound_validation TEXT");
    }
  }

  // v26 and later: one file each under `migrations/`.
  for (const migration of migrations) {
    if (stored < migration.version) migration.up(db);
  }

  db.run(
    "INSERT INTO schema_meta (key, value) VALUES ('version', ?) " +
      "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    [String(targetVersion)],
  );
}
