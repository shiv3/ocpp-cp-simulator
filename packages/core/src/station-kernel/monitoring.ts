/**
 * The variable monitors of a station as state (docs/analyses/station-core.md,
 * slice `monitoring`): the installed monitors in the order they were put in,
 * the id the next custom monitor gets, the level NotifyEvent reports up to and
 * the monitoring base last set. Plain JSON; only what differs from a station
 * that never touched monitoring is present, and the slice is absent when
 * nothing is. Every change is a pure function from the slice to the next one.
 *
 * What a monitor means (types, severities, checks of a value) stays with the
 * domain; the kernel keeps and changes the list. The list is an array, not a
 * record keyed by id: a record would list all-digit keys first and ascending.
 *
 * Nothing in this directory may import anything outside it.
 */

/** A monitor as the station keeps it (the JSON of `VariableMonitor`). */
export interface MonitorValue {
  readonly id: number;
  readonly type: string;
  readonly severity: number;
  readonly value: number;
  readonly transaction: boolean;
  readonly component: {
    readonly name: string;
    readonly instance?: string;
    readonly evse?: { readonly id: number; readonly connectorId?: number };
  };
  readonly variable: { readonly name: string; readonly instance?: string };
  readonly valueKey: string;
  readonly origin: string;
}

export const DEFAULT_MONITORING_LEVEL = 9;
export const DEFAULT_MONITORING_BASE = "All";

export interface MonitoringState {
  readonly monitors?: readonly MonitorValue[];
  /** Absent while 1. */
  readonly nextId?: number;
  /** Absent while {@link DEFAULT_MONITORING_LEVEL}. */
  readonly level?: number;
  /** Absent while {@link DEFAULT_MONITORING_BASE}. */
  readonly base?: string;
}

const NONE: readonly MonitorValue[] = [];

export function normalizeMonitoring(
  state: MonitoringState,
): MonitoringState | undefined {
  const next: { -readonly [K in keyof MonitoringState]: MonitoringState[K] } =
    {};
  if (state.monitors && state.monitors.length > 0) {
    next.monitors = state.monitors;
  }
  if (state.nextId !== undefined && state.nextId !== 1) {
    next.nextId = state.nextId;
  }
  if (state.level !== undefined && state.level !== DEFAULT_MONITORING_LEVEL) {
    next.level = state.level;
  }
  if (state.base !== undefined && state.base !== DEFAULT_MONITORING_BASE) {
    next.base = state.base;
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

export function monitorsOf(
  state: MonitoringState | undefined,
): readonly MonitorValue[] {
  return state?.monitors ?? NONE;
}

export function monitorById(
  state: MonitoringState | undefined,
  id: number,
): MonitorValue | undefined {
  return monitorsOf(state).find((m) => m.id === id);
}

export function monitoringLevel(state: MonitoringState | undefined): number {
  return state?.level ?? DEFAULT_MONITORING_LEVEL;
}

export function monitoringBase(state: MonitoringState | undefined): string {
  return state?.base ?? DEFAULT_MONITORING_BASE;
}

function nextIdOf(state: MonitoringState | undefined): number {
  return state?.nextId ?? 1;
}

/** `monitor` in place of the one with its id, or after the others. */
export function putMonitor(
  state: MonitoringState | undefined,
  monitor: MonitorValue,
): MonitoringState | undefined {
  const all = monitorsOf(state);
  const monitors = all.some((m) => m.id === monitor.id)
    ? all.map((m) => (m.id === monitor.id ? monitor : m))
    : [...all, monitor];
  return normalizeMonitoring({ ...state, monitors });
}

export function dropMonitor(
  state: MonitoringState | undefined,
  id: number,
): MonitoringState | undefined {
  return normalizeMonitoring({
    ...state,
    monitors: monitorsOf(state).filter((m) => m.id !== id),
  });
}

/** The next free custom id: never one of `catalogIds`, even one not active,
 *  and never an installed one. */
export function allocateMonitorId(
  state: MonitoringState | undefined,
  catalogIds: ReadonlySet<number>,
): { readonly id: number; readonly next: MonitoringState | undefined } {
  let id = nextIdOf(state);
  while (catalogIds.has(id) || monitorById(state, id)) id++;
  return { id, next: normalizeMonitoring({ ...state, nextId: id + 1 }) };
}

/** Monitors read back from persistence: put in, and new ids resume after the
 *  highest custom one (the catalog's ids do not count). */
export function restoreMonitors(
  state: MonitoringState | undefined,
  monitors: readonly MonitorValue[],
  catalogIds: ReadonlySet<number>,
): MonitoringState | undefined {
  let next = state;
  let nextId = nextIdOf(state);
  for (const monitor of monitors) {
    next = putMonitor(next, monitor);
    if (!catalogIds.has(monitor.id)) nextId = Math.max(nextId, monitor.id + 1);
  }
  return normalizeMonitoring({ ...next, nextId });
}

export function setMonitoringLevel(
  state: MonitoringState | undefined,
  level: number,
): MonitoringState | undefined {
  return normalizeMonitoring({ ...state, level });
}

export function setMonitoringBase(
  state: MonitoringState | undefined,
  base: string,
): MonitoringState | undefined {
  return normalizeMonitoring({ ...state, base });
}
