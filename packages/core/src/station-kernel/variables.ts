/**
 * The device-model variables of a station as state
 * (docs/analyses/station-core.md, slice `variables`, D8): one record per
 * variable, keyed by the variable's value key (the key the configuration store
 * uses; for the variables shared with OCPP 1.6 that is the 1.6 key, so the 1.6
 * view and the 2.x attributes read the same record). A record holds the
 * attributes of the variable that were set: the Target and the MinSet and
 * MaxSet bounds of a variable that has them, and, once configuration moves in,
 * its Actual value. Plain JSON; a variable with nothing set has no record and
 * the slice is absent when no variable has one.
 *
 * The definitions (type, bounds, access, which variables have a Target) are
 * code and stay with the registry. Listings on the wire follow the registry,
 * never this record, so the order of its keys cannot reach the wire; the keys
 * carry a prefix anyway, so none is an array index or `__proto__`.
 *
 * Nothing in this directory may import anything outside it.
 */

export type VariableAttribute = "target" | "minSet" | "maxSet";

/** The Actual value of a variable. */
export type ActualValue = string | number | boolean | readonly string[];

export interface VariableValue {
  /** The Actual value, when one was set; the definition's own value otherwise. */
  readonly actual?: ActualValue;
  readonly target?: number;
  readonly minSet?: number;
  readonly maxSet?: number;
}

export interface VariablesState {
  readonly byKey: Readonly<Record<string, VariableValue>>;
}

const slot = (valueKey: string): string => `~${valueKey}`;

function normalize(
  byKey: Record<string, VariableValue>,
): VariablesState | undefined {
  return Object.keys(byKey).length === 0 ? undefined : { byKey };
}

export function variableOf(
  state: VariablesState | undefined,
  valueKey: string,
): VariableValue | undefined {
  const key = slot(valueKey);
  return state && Object.hasOwn(state.byKey, key)
    ? state.byKey[key]
    : undefined;
}

/** The Actual value of `valueKey` set to `value`. */
export function setActual(
  state: VariablesState | undefined,
  valueKey: string,
  value: ActualValue,
): VariablesState | undefined {
  const byKey = { ...state?.byKey };
  byKey[slot(valueKey)] = { ...variableOf(state, valueKey), actual: value };
  return normalize(byKey);
}

/** The Actual value of `valueKey` back to the definition's own. */
export function clearActual(
  state: VariablesState | undefined,
  valueKey: string,
): VariablesState | undefined {
  const current = variableOf(state, valueKey);
  if (current?.actual === undefined) return state;
  const { actual: _actual, ...rest } = current;
  const byKey = { ...state?.byKey };
  if (Object.keys(rest).length === 0) delete byKey[slot(valueKey)];
  else byKey[slot(valueKey)] = rest;
  return normalize(byKey);
}

/** The attribute `name` of `valueKey` set to `value`. */
export function setAttribute(
  state: VariablesState | undefined,
  valueKey: string,
  name: VariableAttribute,
  value: number,
): VariablesState | undefined {
  const byKey = { ...state?.byKey };
  byKey[slot(valueKey)] = { ...variableOf(state, valueKey), [name]: value };
  return normalize(byKey);
}

/** The variable with no attribute set, as when its EVSE is removed. */
export function dropVariable(
  state: VariablesState | undefined,
  valueKey: string,
): VariablesState | undefined {
  if (!variableOf(state, valueKey)) return state;
  const byKey = { ...state?.byKey };
  delete byKey[slot(valueKey)];
  return normalize(byKey);
}
