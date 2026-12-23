import type { Database, SqlParam } from "../../domain/persistence/Database";
import { isOcppVersion } from "../../domain/types/OcppVersion";
import { SCHEMA_VERSION } from "./schema";
import { withTransaction } from "./transaction";

/**
 * Portable, versioned charge-point snapshots (#1085).
 *
 * A snapshot is the stored state of ONE charge point, taken from the state
 * database at a quiescent point (disconnected, no open transaction) and
 * written as plain JSON. Restoring it into a database that has no such charge
 * point rebuilds the station from rows, the way a daemon restart does: no
 * socket, no timer, no in-flight CALL and no scenario run is carried, so a
 * restore sends nothing and starts nothing.
 *
 * What is NOT in a snapshot, by design:
 * - live sockets, in-flight CALLs, wall-clock timers, active scenario runs,
 *   fleet and daemon state (process-local, rebuilt, never deserialised);
 * - secrets: the Authorization Key, Basic Auth credentials, TLS key / cert /
 *   CA paths, `userinfo` and secret-looking query parameters of every URL,
 *   and every configuration override whose key names a credential. Redacted
 *   values come back unset; restoring never writes them implicitly;
 * - installed certificates, logs, scenario run history, charging-session
 *   history, charger-engine behavior state, network-simulation and modem
 *   rows, and the desired-connected flag (a restored station stays
 *   disconnected until told to connect).
 *
 * Versioning: `version` is the snapshot format. A reader refuses a version
 * newer than it knows and migrates an older one through
 * {@link SNAPSHOT_MIGRATIONS} (empty while the format is at 1). `schemaVersion`
 * is the state-database schema the rows were written from: a snapshot of a
 * newer schema is refused; one of an older schema restores, because a row
 * names the columns it carries and the others take their defaults.
 */
export const SNAPSHOT_FORMAT = "ocpp-cp-sim.charge-point-snapshot";
export const SNAPSHOT_VERSION = 1;

export type SnapshotErrorCode =
  | "invalid"
  | "unsupported_version"
  | "incompatible"
  | "unsafe_state"
  | "conflict";

/** A snapshot that cannot be taken or restored; nothing was changed. */
export class SnapshotError extends Error {
  constructor(
    readonly code: SnapshotErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SnapshotError";
  }
}

export type SnapshotCell = string | number | null;

export interface SnapshotTable {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly SnapshotCell[])[];
}

export interface ChargePointSnapshot {
  readonly format: typeof SNAPSHOT_FORMAT;
  readonly version: number;
  readonly schemaVersion: number;
  /** The simulator build that wrote it; informational. */
  readonly simulatorVersion: string;
  readonly cpId: string;
  readonly ocppVersion: string;
  readonly connectors: number;
  /**
   * The redaction rules this export applied, as data (never a value): the
   * columns always written empty, and the pattern of configuration keys that
   * are left out. Fixed per format version, so an export of a restored
   * snapshot equals the first.
   */
  readonly redacted: {
    readonly columns: readonly string[];
    readonly configurationKeyPattern: string;
  };
  readonly tables: Readonly<Record<string, SnapshotTable>>;
}

interface TableSpec {
  readonly name: string;
  /** Deterministic export order. */
  readonly orderBy: string;
  /** Columns written as NULL on export (secrets, host-bound paths). */
  readonly nulled?: readonly string[];
}

/** The tables a snapshot carries, in restore order. */
const SNAPSHOT_TABLES: readonly TableSpec[] = [
  {
    name: "charge_points",
    orderBy: "cp_id",
    nulled: [
      "authorization_key",
      "basic_auth",
      "tls_ca_path",
      "tls_cert_path",
      "tls_key_path",
      "id_tag_file",
    ],
  },
  { name: "configuration", orderBy: '"key"' },
  { name: "connector_settings", orderBy: "connector_id" },
  { name: "connector_runtime", orderBy: "connector_id" },
  {
    name: "charging_profiles",
    orderBy: "connector_id, charging_profile_id",
  },
  { name: "authorization_cache", orderBy: "id_token" },
  { name: "pending_messages", orderBy: "created_at, message_id" },
  { name: "variable_monitors", orderBy: "monitor_id" },
  { name: "scenarios", orderBy: "connector_id, scenario_id" },
];

const SNAPSHOT_TABLE_NAMES = new Set(SNAPSHOT_TABLES.map((t) => t.name));

/** Configuration keys that hold a credential or a host-bound value. */
const SECRET_KEY =
  /(authorizationkey|password|secret|token|privatekey|credential)/i;
const PENDING_IDENTITY_KEY = "$pendingChargePointIdentity";
const SECRET_QUERY_PARAM = /(token|key|secret|pass|auth|sig|credential)/i;

/**
 * `ws://user:pw@host/path?token=x&a=1` -> `ws://host/path?a=1`. A value that
 * is not a URL is returned unchanged.
 */
export function redactUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (!url.username && !url.password) {
    let touched = false;
    for (const name of [...url.searchParams.keys()]) {
      if (SECRET_QUERY_PARAM.test(name)) {
        url.searchParams.delete(name);
        touched = true;
      }
    }
    return touched ? url.toString() : value;
  }
  url.username = "";
  url.password = "";
  for (const name of [...url.searchParams.keys()]) {
    if (SECRET_QUERY_PARAM.test(name)) url.searchParams.delete(name);
  }
  return url.toString();
}

function redactUrlColumn(column: string, cell: SnapshotCell): SnapshotCell {
  if (typeof cell !== "string") return cell;
  if (column === "supervision_urls") {
    try {
      const list: unknown = JSON.parse(cell);
      if (Array.isArray(list)) {
        return JSON.stringify(
          list.map((u) => (typeof u === "string" ? redactUrl(u) : u)),
        );
      }
    } catch {
      return null;
    }
    return cell;
  }
  if (
    column === "ws_url" ||
    column === "central_system_url" ||
    column === "soap_callback_url"
  ) {
    return redactUrl(cell);
  }
  return cell;
}

function redactionRules(): ChargePointSnapshot["redacted"] {
  return {
    columns: SNAPSHOT_TABLES.flatMap((t) =>
      (t.nulled ?? []).map((c) => `${t.name}.${c}`),
    ).sort(),
    configurationKeyPattern: SECRET_KEY.source,
  };
}

function selectAll(
  db: Database,
  spec: TableSpec,
  cpId: string,
): { columns: string[]; rows: Record<string, unknown>[] } {
  const columns = db
    .all<{ name: string }>(`PRAGMA table_info(${spec.name})`)
    .map((c) => c.name);
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM ${spec.name} WHERE cp_id = ? ORDER BY ${spec.orderBy}`,
    [cpId],
  );
  return { columns, rows };
}

function toCell(value: unknown): SnapshotCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  throw new SnapshotError(
    "invalid",
    `a stored value of type ${typeof value} cannot be put in a snapshot`,
  );
}

/**
 * Take the snapshot of `cpId` from `db`. Throws {@link SnapshotError}
 * (`conflict`: no such charge point; `unsafe_state`: a connector has an open
 * transaction, which a snapshot cannot carry). The caller refuses a connected
 * station before calling this.
 */
export function exportChargePointSnapshot(
  db: Database,
  cpId: string,
  simulatorVersion: string,
): ChargePointSnapshot {
  const tables: Record<string, SnapshotTable> = {};
  let ocppVersion = "OCPP-1.6J";
  let connectors = 0;

  for (const spec of SNAPSHOT_TABLES) {
    const { columns, rows } = selectAll(db, spec, cpId);
    if (spec.name === "charge_points") {
      if (rows.length === 0) {
        throw new SnapshotError(
          "conflict",
          `no stored charge point ${cpId} (a snapshot needs --state-db)`,
        );
      }
      ocppVersion = String(rows[0]!.ocpp_version ?? "OCPP-1.6J");
      connectors = Number(rows[0]!.connectors);
    }
    const nulled = new Set(spec.nulled ?? []);
    const kept: SnapshotCell[][] = [];
    for (const row of rows) {
      if (spec.name === "configuration") {
        const key = String(row.key);
        if (key === PENDING_IDENTITY_KEY) continue;
        if (SECRET_KEY.test(key)) continue;
      }
      if (
        spec.name === "connector_runtime" &&
        row.transaction_json !== null &&
        row.transaction_json !== undefined
      ) {
        throw new SnapshotError(
          "unsafe_state",
          `connector ${String(row.connector_id)} has an open transaction; ` +
            "stop it before taking a snapshot (a mid-transaction state is not portable)",
        );
      }
      kept.push(
        columns.map((c) =>
          nulled.has(c) ? null : redactUrlColumn(c, toCell(row[c])),
        ),
      );
    }
    tables[spec.name] = { columns, rows: kept };
  }
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    simulatorVersion,
    cpId,
    ocppVersion,
    connectors,
    redacted: redactionRules(),
    tables,
  };
}

/**
 * Format migrations: `SNAPSHOT_MIGRATIONS[n]` turns a version-n document into
 * version n + 1. Add one with every `SNAPSHOT_VERSION` bump; there is none yet.
 */
export const SNAPSHOT_MIGRATIONS: Readonly<
  Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>
> = {};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Check a parsed document and bring it to the current format, without
 * touching any database. Throws {@link SnapshotError}.
 */
export function parseChargePointSnapshot(input: unknown): ChargePointSnapshot {
  if (!isRecord(input) || input.format !== SNAPSHOT_FORMAT) {
    throw new SnapshotError(
      "invalid",
      `not a charge point snapshot (format must be "${SNAPSHOT_FORMAT}")`,
    );
  }
  let doc: Record<string, unknown> = input;
  const version = doc.version;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw new SnapshotError("invalid", "snapshot version must be an integer");
  }
  if (version > SNAPSHOT_VERSION) {
    throw new SnapshotError(
      "unsupported_version",
      `snapshot version ${version} is newer than this build reads (${SNAPSHOT_VERSION}); upgrade the simulator`,
    );
  }
  for (let v = version; v < SNAPSHOT_VERSION; v++) {
    const migrate = SNAPSHOT_MIGRATIONS[v];
    if (!migrate) {
      throw new SnapshotError(
        "unsupported_version",
        `no migration from snapshot version ${v}`,
      );
    }
    doc = { ...migrate(doc), version: v + 1 };
  }
  const { schemaVersion, cpId, ocppVersion, connectors, tables } = doc;
  if (typeof schemaVersion !== "number" || !Number.isInteger(schemaVersion)) {
    throw new SnapshotError("invalid", "schemaVersion must be an integer");
  }
  if (schemaVersion > SCHEMA_VERSION) {
    throw new SnapshotError(
      "incompatible",
      `snapshot is from state schema ${schemaVersion}, newer than this build (${SCHEMA_VERSION})`,
    );
  }
  if (typeof cpId !== "string" || cpId.length === 0) {
    throw new SnapshotError("invalid", "cpId must be a non-empty string");
  }
  if (typeof ocppVersion !== "string" || !isOcppVersion(ocppVersion)) {
    throw new SnapshotError(
      "incompatible",
      `unknown OCPP version ${String(ocppVersion)}`,
    );
  }
  if (
    typeof connectors !== "number" ||
    !Number.isInteger(connectors) ||
    connectors < 1
  ) {
    throw new SnapshotError("invalid", "connectors must be a positive integer");
  }
  if (!isRecord(tables)) {
    throw new SnapshotError("invalid", "tables must be an object");
  }
  for (const [name, table] of Object.entries(tables)) {
    if (!SNAPSHOT_TABLE_NAMES.has(name)) {
      throw new SnapshotError("invalid", `unknown table ${name}`);
    }
    if (
      !isRecord(table) ||
      !Array.isArray(table.columns) ||
      !Array.isArray(table.rows) ||
      !table.columns.every((c) => typeof c === "string")
    ) {
      throw new SnapshotError("invalid", `table ${name} is malformed`);
    }
    const width = table.columns.length;
    for (const row of table.rows) {
      if (
        !Array.isArray(row) ||
        row.length !== width ||
        !row.every(
          (c) => c === null || typeof c === "string" || typeof c === "number",
        )
      ) {
        throw new SnapshotError("invalid", `table ${name} has a malformed row`);
      }
    }
  }
  if (
    !isRecord(tables.charge_points) ||
    (tables.charge_points.rows as unknown[]).length !== 1
  ) {
    throw new SnapshotError(
      "invalid",
      "tables.charge_points must hold exactly one row",
    );
  }
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    schemaVersion,
    simulatorVersion:
      typeof doc.simulatorVersion === "string" ? doc.simulatorVersion : "",
    cpId,
    ocppVersion,
    connectors,
    redacted: redactionRules(),
    tables: tables as unknown as Record<string, SnapshotTable>,
  };
}

/**
 * Credentials the caller supplies at restore time. A snapshot never carries
 * them, and nothing is restored implicitly: a station whose security profile
 * needs one (1 and 2: the Authorization Key; 3: the client certificate and key
 * paths) is refused until the caller passes it here.
 */
export interface RestoreCredentials {
  readonly authorizationKey?: string;
  readonly basicAuth?: { readonly username: string; readonly password: string };
  readonly tlsCaPath?: string;
  readonly tlsCertPath?: string;
  readonly tlsKeyPath?: string;
}

/**
 * Restore a snapshot into `db` as a NEW charge point `targetCpId` (default:
 * the snapshot's own id). Everything is checked before the first write —
 * format, versions, the topology (connector ids within the connector count),
 * columns against the live schema, no open transaction, the target id free —
 * and the writes run in one transaction, so a failure leaves `db` as it was.
 * The caller then rebuilds the station from the rows.
 */
export function restoreChargePointSnapshot(
  db: Database,
  input: unknown,
  targetCpId?: string,
  credentials: RestoreCredentials = {},
): { cpId: string; rows: number } {
  const snap = parseChargePointSnapshot(input);
  const cpId = targetCpId ?? snap.cpId;
  if (cpId.length === 0) {
    throw new SnapshotError("invalid", "target cpId must not be empty");
  }

  const known = new Map<string, Set<string>>();
  for (const spec of SNAPSHOT_TABLES) {
    known.set(
      spec.name,
      new Set(
        db
          .all<{ name: string }>(`PRAGMA table_info(${spec.name})`)
          .map((c) => c.name),
      ),
    );
  }
  for (const [name, table] of Object.entries(snap.tables)) {
    const live = known.get(name)!;
    for (const column of table.columns) {
      if (!live.has(column)) {
        throw new SnapshotError(
          "incompatible",
          `table ${name} has no column ${column} in this build`,
        );
      }
    }
    if (!table.columns.includes("cp_id") && table.rows.length > 0) {
      throw new SnapshotError("invalid", `table ${name} has no cp_id column`);
    }
    const at = table.columns.indexOf("cp_id");
    for (const row of table.rows) {
      if (row[at] !== snap.cpId) {
        throw new SnapshotError(
          "invalid",
          `table ${name} holds a row of another charge point`,
        );
      }
    }
    const connectorAt = table.columns.indexOf("connector_id");
    const txAt = table.columns.indexOf("transaction_json");
    for (const row of table.rows) {
      if (connectorAt >= 0 && row[connectorAt] !== null) {
        const id = Number(row[connectorAt]);
        if (!Number.isInteger(id) || id < 0 || id > snap.connectors) {
          throw new SnapshotError(
            "incompatible",
            `table ${name} names connector ${String(row[connectorAt])}, but the station has ${snap.connectors}`,
          );
        }
      }
      if (txAt >= 0 && row[txAt] !== null) {
        throw new SnapshotError(
          "unsafe_state",
          "the snapshot carries an open transaction, which cannot be restored",
        );
      }
    }
  }
  const cpTable = snap.tables.charge_points!;
  if (!cpTable.columns.includes("cp_id")) {
    throw new SnapshotError("invalid", "charge_points has no cp_id");
  }
  // The supplied credentials replace the redacted columns of the one row.
  const supplied: Record<string, SnapshotCell> = {
    ...(credentials.authorizationKey !== undefined
      ? { authorization_key: credentials.authorizationKey }
      : {}),
    ...(credentials.basicAuth
      ? { basic_auth: JSON.stringify(credentials.basicAuth) }
      : {}),
    ...(credentials.tlsCaPath !== undefined
      ? { tls_ca_path: credentials.tlsCaPath }
      : {}),
    ...(credentials.tlsCertPath !== undefined
      ? { tls_cert_path: credentials.tlsCertPath }
      : {}),
    ...(credentials.tlsKeyPath !== undefined
      ? { tls_key_path: credentials.tlsKeyPath }
      : {}),
  };
  const cpRow = cpTable.rows[0]!.map((cell, i) => {
    const name = cpTable.columns[i]!;
    return name in supplied ? supplied[name]! : cell;
  });
  const cell = (name: string): SnapshotCell | undefined =>
    cpRow[cpTable.columns.indexOf(name)];
  const profile = Number(cell("security_profile") ?? 0);
  if ((profile === 1 || profile === 2) && !cell("authorization_key")) {
    throw new SnapshotError(
      "incompatible",
      `the station uses security profile ${profile}; a snapshot carries no credentials, so pass the authorizationKey to restore it`,
    );
  }
  if (profile === 3 && (!cell("tls_cert_path") || !cell("tls_key_path"))) {
    throw new SnapshotError(
      "incompatible",
      "the station uses security profile 3; a snapshot carries no key material, so pass tlsCertPath and tlsKeyPath to restore it",
    );
  }

  for (const spec of SNAPSHOT_TABLES) {
    const taken = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${spec.name} WHERE cp_id = ?`,
      [cpId],
    );
    if ((taken?.n ?? 0) > 0) {
      throw new SnapshotError(
        "conflict",
        `charge point ${cpId} already exists; restore into an unused id`,
      );
    }
  }

  let rows = 0;
  withTransaction(db, () => {
    for (const spec of SNAPSHOT_TABLES) {
      const table = snap.tables[spec.name];
      if (!table || table.rows.length === 0) continue;
      const cols = table.columns.map((c) => `"${c.replace(/"/g, '""')}"`);
      const sql = `INSERT INTO ${spec.name} (${cols.join(", ")}) VALUES (${cols
        .map(() => "?")
        .join(", ")})`;
      const at = table.columns.indexOf("cp_id");
      for (const stored of table.rows) {
        const row = spec.name === "charge_points" ? cpRow : stored;
        const params: SqlParam[] = row.map((cell, i) =>
          i === at ? cpId : cell,
        );
        db.run(sql, params);
        rows++;
      }
    }
  });
  return { cpId, rows };
}
