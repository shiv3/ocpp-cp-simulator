import type { StationTopology } from "../topology/StationTopology";
import {
  SNAPSHOT_SCHEMA,
  SnapshotRefusal,
  type StationSnapshot,
} from "../../../station-kernel/snapshot";

/** What a snapshot file is, in its `kind`. */
export const SNAPSHOT_FILE_KIND = "ocpp-cp-simulator.snapshot";

/**
 * What a snapshot does not carry, whatever the options (#1085): live and
 * process-local state, and the credentials and keys that are not part of the
 * station's state. The file names it, so nobody has to guess.
 */
export const NOT_PORTABLE: readonly string[] = [
  "sockets, in-flight calls, retry timers and wall-clock timers",
  "a running scenario, the daemon's fleet and its other charge points",
  "installed certificates and their private keys",
  "network profile passwords, APN and VPN passwords and the SIM pin",
  "the connection settings of the charge point (URL, TLS paths, basic auth, security profile)",
  "the secrets named in `withheld`, unless the export asked for them",
];

/** What a snapshot does carry that identifies something (#1085): kept, because
 *  the stored lists mean nothing without it. */
export const IDENTIFYING: readonly string[] = [
  "the idTags of the authorization cache, the local authorization list, reservations and open transactions",
  "the charge point id",
];

/**
 * The connectors of the station, by flat id: a plain list when each is an EVSE of
 * its own, else a list per EVSE (#628). A build that knows only the first refuses
 * the second.
 */
export type SnapshotTopology =
  | { readonly connectors: readonly number[] }
  | { readonly evses: readonly (readonly number[])[] };

/** The connectors a station has, as a file names them. */
function topologyOf(
  connectorIds: Iterable<number>,
  topology?: StationTopology,
): SnapshotTopology {
  const connectors = [...connectorIds].sort((a, b) => a - b);
  if (!topology || topology.isIdentity) return { connectors };
  return {
    evses: topology.evseIds.map((evseId) =>
      topology.connectorsOf(evseId).filter((id) => connectors.includes(id)),
    ),
  };
}

const describe = (topology: SnapshotTopology): string =>
  "evses" in topology
    ? `EVSEs with connectors ${topology.evses.map((ids) => `(${ids.join(", ")})`).join(" ")}`
    : `connectors ${topology.connectors.join(", ") || "none"}`;

/** The file an export writes and an import reads: one JSON document. */
export interface SnapshotFile {
  readonly kind: typeof SNAPSHOT_FILE_KIND;
  /** The schema of `snapshot`; a file of a newer one is refused. */
  readonly schema: number;
  readonly simulatorVersion: string;
  readonly ocppVersion: string;
  /** What the station is made of: an import refuses another. */
  readonly topology: SnapshotTopology;
  /** The charge point it was taken from. */
  readonly cpId: string;
  /** Whether the secrets are in it (`snapshot.withheld` says which are not). */
  readonly includesSecrets: boolean;
  readonly notPortable: readonly string[];
  readonly identifying: readonly string[];
  readonly snapshot: StationSnapshot;
}

/** The charge point things a file is made from. */
export interface SnapshotSource {
  readonly id: string;
  readonly ocppVersion: string;
  readonly connectors: ReadonlyMap<number, unknown>;
  readonly topology: StationTopology;
  snapshot(includeSecrets?: boolean): StationSnapshot;
}

/** The export of `station`: secrets out unless `includeSecrets`. */
export function snapshotFileOf(
  station: SnapshotSource,
  simulatorVersion: string,
  includeSecrets = false,
): SnapshotFile {
  const snapshot = JSON.parse(
    JSON.stringify(station.snapshot(includeSecrets)),
  ) as StationSnapshot;
  return {
    kind: SNAPSHOT_FILE_KIND,
    schema: snapshot.schema,
    simulatorVersion,
    ocppVersion: station.ocppVersion,
    topology: topologyOf(station.connectors.keys(), station.topology),
    cpId: station.id,
    includesSecrets: includeSecrets,
    notPortable: NOT_PORTABLE,
    identifying: IDENTIFYING,
    snapshot,
  };
}

/** What a file is imported into. */
export interface SnapshotTarget {
  readonly ocppVersion: string;
  readonly connectorIds: readonly number[];
  /** How they group into EVSEs. Absent: each is one. */
  readonly topology?: StationTopology;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `value` as a snapshot file that can be imported into `target`, or a
 * {@link SnapshotRefusal} with a message of its own for each problem: not a
 * snapshot file, a newer schema, another OCPP version, another topology.
 * Nothing is changed.
 */
export function readSnapshotFile(
  value: unknown,
  target: SnapshotTarget,
): SnapshotFile {
  if (!isObject(value) || value.kind !== SNAPSHOT_FILE_KIND) {
    throw new SnapshotRefusal(
      "malformed",
      "this is not a charge point snapshot file",
    );
  }
  if (typeof value.schema !== "number" || !Number.isInteger(value.schema)) {
    throw new SnapshotRefusal(
      "malformed",
      "the snapshot file has no schema number",
    );
  }
  if (value.schema > SNAPSHOT_SCHEMA) {
    throw new SnapshotRefusal(
      "newerSchema",
      `the snapshot file has schema ${value.schema}, newer than the ${SNAPSHOT_SCHEMA} this build reads; update the simulator to import it`,
    );
  }
  if (typeof value.ocppVersion !== "string" || !isObject(value.snapshot)) {
    throw new SnapshotRefusal(
      "malformed",
      "the snapshot file lacks its OCPP version or its snapshot",
    );
  }
  if (value.ocppVersion !== target.ocppVersion) {
    throw new SnapshotRefusal(
      "otherVersion",
      `the snapshot file is of a ${value.ocppVersion} station and cannot be imported into a ${target.ocppVersion} one; a station is not converted between OCPP versions`,
    );
  }
  const theirs = readTopology(value.topology);
  const mine = topologyOf(target.connectorIds, target.topology);
  if (JSON.stringify(mine) !== JSON.stringify(theirs)) {
    throw new SnapshotRefusal(
      "otherTopology",
      `the snapshot file is of a station with ${describe(theirs)}, this station has ${describe(mine).replace(/^connectors /, "")}`,
    );
  }
  return value as unknown as SnapshotFile;
}

function readTopology(value: unknown): SnapshotTopology {
  const ids = (list: unknown): list is number[] =>
    Array.isArray(list) && list.every((id) => Number.isInteger(id) && id >= 0);
  if (isObject(value)) {
    const { connectors, evses } = value;
    if (ids(connectors)) {
      return { connectors: [...connectors].sort((a, b) => a - b) };
    }
    if (Array.isArray(evses) && evses.every(ids)) return { evses };
  }
  throw new SnapshotRefusal("malformed", "the snapshot file has no topology");
}
