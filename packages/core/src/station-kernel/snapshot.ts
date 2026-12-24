/**
 * The snapshot of a station (docs/analyses/station-core.md, M11): one JSON
 * value that a restore reads back as it is. The envelope is
 * `{ schema, station, protocol: { version, state }, outbox, connectors,
 * engine, withheld }`. `station` is the station document of the moved slices;
 * the other parts are named and versioned (`{ v, data }`): the connectors, the
 * engine and the outbox are filled in by the station; the protocol state
 * (`seqNo`, transaction ids, the last status sent) stays empty until its owner
 * has settled. A restore refuses a snapshot of another OCPP version and one of a
 * newer schema.
 *
 * What is not a fact never goes in: a value the station derived at run time
 * (`derived` of a variable) is left out, so a restore cannot freeze it. What is
 * a secret stays out by default: the credentials among the variables (the
 * caller says which keys are secret, from their definitions) and the subscriber
 * identifiers of the SIM card. `withheld` names what was left out; asking for
 * secrets takes `includeSecrets`.
 *
 * Nothing in this directory may import anything outside it.
 */

import { SECRET_SIM_FIELDS, type SimCard } from "./modem";
import type { StationDocument } from "./stationDocument";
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
  /** What was left out because it is a secret, by name
   *  (`variables.<key>`, `modem.sim.<field>`). */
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
  return { station: next as unknown as StationDocument, withheld };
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
    withheld,
  };
}
