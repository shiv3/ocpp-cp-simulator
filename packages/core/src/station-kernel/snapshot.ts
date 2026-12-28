/**
 * The snapshot of a station (docs/analyses/station-core.md, M11): one JSON
 * value that a restore reads back as it is. The envelope is
 * `{ schema, station, protocol: { version, state }, outbox, connectors,
 * engine, connection?, withheld }`. `station` is the station document of the moved slices;
 * the other parts are named and versioned (`{ v, data }`): the connectors, the
 * engine and the outbox are filled in by the station. `protocol.state` stays
 * null: the transaction ids and `seqNo` are in the connector's session (the
 * `connectors` part), what the CSMS acknowledged is forgotten at every boot,
 * and the rest of the adapters' state is in flight (calls, retries, start
 * outcomes) and not portable. A restore refuses a snapshot of another OCPP version and one of a
 * newer schema.
 *
 * What is not a fact never goes in: a value the station derived at run time
 * (`derived` of a variable) is left out, so a restore cannot freeze it. What is
 * a secret stays out by default: the credentials among the variables (the
 * caller says which keys are secret, from their definitions) and the subscriber
 * identifiers of the SIM card (also where the boot facts of the registration
 * slice hold them). The CSMS address never goes in. `withheld` names what was left out; asking for
 * secrets takes `includeSecrets`.
 *
 * Nothing in this directory may import anything outside it.
 */

import { SECRET_SIM_FIELDS, type SimCard } from "./modem";
import { changeRegistration, type RegistrationState } from "./registration";
import {
  STATION_DOCUMENT_SCHEMA,
  type StationDocument,
} from "./stationDocument";
import type { VariablesState, VariableValue } from "./variables";

export const SNAPSHOT_SCHEMA = 1;

/** A named, versioned part of the snapshot. */
export interface SnapshotPart {
  readonly v: number;
  readonly data: unknown;
}

export interface StationSnapshot {
  readonly schema: typeof SNAPSHOT_SCHEMA;
  readonly station: StationDocument;
  readonly protocol: {
    readonly version: string;
    readonly state: SnapshotPart | null;
  };
  readonly outbox: SnapshotPart | null;
  readonly connectors: SnapshotPart | null;
  readonly engine: SnapshotPart | null;
  /** What the station knows about its connection; absent for one that has none
   *  (SOAP) and in the snapshots of older builds. */
  readonly connection?: SnapshotPart;
  /** What was left out because it is a secret, by name
   *  (`variables.<key>`, `modem.sim.<field>`, `registration.<fact>`). */
  readonly withheld: readonly string[];
}

export interface SnapshotOptions {
  /** Whether the variable with this value key is a credential. */
  readonly isSecretVariable: (valueKey: string) => boolean;
  /** Take the secrets along. */
  readonly includeSecrets?: boolean;
  /** The parts the station document does not hold; one left out stays null. */
  readonly parts?: {
    readonly connectors?: SnapshotPart;
    readonly engine?: SnapshotPart;
    readonly outbox?: SnapshotPart;
    readonly connection?: SnapshotPart;
  };
}

/** The document as a snapshot carries it: no derived value, and (unless asked
 *  for) no secret; plus the names of the secrets left out. */
export function snapshotStation(
  document: StationDocument,
  options: SnapshotOptions,
): { readonly station: StationDocument; readonly withheld: string[] } {
  const withheld: string[] = [];
  const next: Record<string, unknown> = { ...document };
  if (document.variables) {
    const variables = variablesOf(document.variables, options, withheld);
    if (variables) next.variables = variables;
    else delete next.variables;
  }
  if (document.modem && !options.includeSecrets) {
    const sim = document.modem.sim;
    if (sim) {
      const kept: Record<string, unknown> = { ...sim };
      for (const field of SECRET_SIM_FIELDS) {
        if (field in kept) {
          delete kept[field];
          withheld.push(`modem.sim.${field}`);
        }
      }
      next.modem = { ...document.modem, sim: kept as unknown as SimCard };
    }
  }
  if (document.registration) {
    const registration = registrationOf(
      document.registration,
      options,
      withheld,
    );
    if (registration) next.registration = registration;
    else delete next.registration;
  }
  return { station: next as unknown as StationDocument, withheld };
}

/**
 * The two boot facts hold the BootNotification payload with the CSMS address
 * and the identity, as JSON (`[payload, url, identity]`). The address is not
 * portable (a restore puts its own in, `atThisCsms`), so it is always cut out;
 * and unless secrets are asked for, a fact whose payload carries a SIM
 * identifier is left out whole: the station then boots again at its next
 * reconnect, as for any boot data it cannot vouch for (OCPP-J Part 4 5.4).
 */
function registrationOf(
  registration: RegistrationState,
  options: SnapshotOptions,
  withheld: string[],
): RegistrationState | undefined {
  const keep = (
    name: "bootedWith" | "sentFingerprint",
    fact: string | undefined,
  ): string | undefined => {
    if (fact === undefined) return undefined;
    try {
      const parts = JSON.parse(fact) as unknown[];
      const payload = parts[0] as Record<string, unknown> | null;
      if (
        !options.includeSecrets &&
        payload !== null &&
        typeof payload === "object" &&
        SECRET_SIM_FIELDS.some((field) => field in payload)
      ) {
        withheld.push(`registration.${name}`);
        return undefined;
      }
      return JSON.stringify([payload, null, parts[2] ?? null]);
    } catch {
      return undefined;
    }
  };
  return changeRegistration(registration, {
    bootedWith: keep("bootedWith", registration.bootedWith) ?? null,
    sentFingerprint:
      keep("sentFingerprint", registration.sentFingerprint) ?? null,
  });
}

function variablesOf(
  variables: VariablesState,
  options: SnapshotOptions,
  withheld: string[],
): VariablesState | undefined {
  const byKey: Record<string, VariableValue> = {};
  for (const [slot, value] of Object.entries(variables.byKey)) {
    const valueKey = slot.slice(1);
    const { derived: _derived, ...rest } = value;
    let kept: VariableValue = rest;
    if (!options.includeSecrets && options.isSecretVariable(valueKey)) {
      if (kept.actual !== undefined) withheld.push(`variables.${valueKey}`);
      const { actual: _actual, ...others } = kept;
      kept = others;
    }
    if (Object.keys(kept).length > 0) byKey[slot] = kept;
  }
  return Object.keys(byKey).length === 0 ? undefined : { byKey };
}

/** The snapshot of a station of OCPP `version`. */
export function buildSnapshot(
  document: StationDocument,
  version: string,
  options: SnapshotOptions,
): StationSnapshot {
  const { station, withheld } = snapshotStation(document, options);
  return {
    schema: SNAPSHOT_SCHEMA,
    station,
    protocol: { version, state: null },
    outbox: options.parts?.outbox ?? null,
    connectors: options.parts?.connectors ?? null,
    engine: options.parts?.engine ?? null,
    ...(options.parts?.connection && { connection: options.parts.connection }),
    withheld,
  };
}

/** Why a snapshot was not accepted; nothing has been changed when it is
 *  thrown. */
export type SnapshotRefusalReason =
  | "malformed"
  | "newerSchema"
  | "otherVersion"
  | "otherTopology"
  | "existingState"
  | "connected"
  | "newerPart";

export class SnapshotRefusal extends Error {
  constructor(
    readonly reason: SnapshotRefusalReason,
    message: string,
  ) {
    super(message);
    this.name = "SnapshotRefusal";
  }
}

/** The versions of the parts this build reads. */
const PART_VERSIONS = {
  connectors: 1,
  engine: 1,
  outbox: 1,
  connection: 1,
} as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `value` as a snapshot of a station of OCPP `version`, or a
 * {@link SnapshotRefusal}: it is not a snapshot, it was written by a newer
 * build (its schema or one of its parts), or it is of another OCPP version (a
 * station is not converted between versions: D7). Only the envelope is read
 * here; what a part holds is the business of whoever restores it.
 */
export function readSnapshot(value: unknown, version: string): StationSnapshot {
  if (!isObject(value)) {
    throw new SnapshotRefusal("malformed", "the snapshot is not an object");
  }
  const { schema } = value;
  if (typeof schema !== "number" || !Number.isInteger(schema) || schema < 1) {
    throw new SnapshotRefusal("malformed", "the snapshot has no schema number");
  }
  if (schema > SNAPSHOT_SCHEMA) {
    throw new SnapshotRefusal(
      "newerSchema",
      `the snapshot has schema ${schema}, newer than the ${SNAPSHOT_SCHEMA} this build reads; update the simulator to restore it`,
    );
  }
  const { station, protocol } = value;
  if (!isObject(station) || typeof station.schema !== "number") {
    throw new SnapshotRefusal(
      "malformed",
      "the snapshot has no station document",
    );
  }
  if (station.schema > STATION_DOCUMENT_SCHEMA) {
    throw new SnapshotRefusal(
      "newerSchema",
      `the station document has schema ${station.schema}, newer than the ${STATION_DOCUMENT_SCHEMA} this build reads`,
    );
  }
  if (!isObject(protocol) || typeof protocol.version !== "string") {
    throw new SnapshotRefusal("malformed", "the snapshot has no OCPP version");
  }
  if (protocol.version !== version) {
    throw new SnapshotRefusal(
      "otherVersion",
      `the snapshot is of a ${protocol.version} station and cannot be restored into a ${version} one; a station is not converted between OCPP versions`,
    );
  }
  if (protocol.state !== null && protocol.state !== undefined) {
    throw new SnapshotRefusal(
      "newerPart",
      "the snapshot carries a protocol state this build does not read",
    );
  }
  for (const name of [
    "connectors",
    "engine",
    "outbox",
    "connection",
  ] as const) {
    const part = value[name];
    if (part === null || part === undefined) continue;
    if (!isObject(part) || typeof part.v !== "number") {
      throw new SnapshotRefusal(
        "malformed",
        `the ${name} part is not versioned`,
      );
    }
    if (part.v !== PART_VERSIONS[name]) {
      throw new SnapshotRefusal(
        part.v > PART_VERSIONS[name] ? "newerPart" : "malformed",
        `the ${name} part is version ${part.v}; this build reads version ${PART_VERSIONS[name]}`,
      );
    }
  }
  const { withheld } = value;
  if (
    withheld !== undefined &&
    !(Array.isArray(withheld) && withheld.every((w) => typeof w === "string"))
  ) {
    throw new SnapshotRefusal(
      "malformed",
      "the list of withheld secrets is not a list of names",
    );
  }
  return {
    schema: SNAPSHOT_SCHEMA,
    station: station as unknown as StationDocument,
    protocol: { version, state: null },
    outbox: (value.outbox as SnapshotPart | null | undefined) ?? null,
    connectors: (value.connectors as SnapshotPart | null | undefined) ?? null,
    engine: (value.engine as SnapshotPart | null | undefined) ?? null,
    ...(value.connection
      ? { connection: value.connection as SnapshotPart }
      : {}),
    withheld: (withheld as string[] | undefined) ?? [],
  };
}
