/**
 * The hardware faults a station has raised (docs/analyses/station-core.md,
 * slice `faults`, #1154): the active faults in the order they were raised,
 * a sequence for the ids it names itself, and the counter of NotifyEvent ids
 * used while the station has no monitoring evaluation to share. Plain JSON,
 * absent while nothing is active and nothing was counted. The slice is not
 * stored: a restart or a power loss neither keeps nor re-announces a fault.
 *
 * Nothing in this directory may import anything outside it.
 */

export interface FaultValue {
  readonly faultId: string;
  /** 0: the station. */
  readonly connectorId: number;
  readonly severity: "fault" | "warning";
  readonly errorCode: string;
  readonly vendorErrorCode?: string;
  readonly mrec?: number;
  readonly info?: string;
  readonly interruptCharging: boolean;
  readonly raisedAt: string;
}

export interface FaultsState {
  /** Oldest first. */
  readonly active?: readonly FaultValue[];
  /** Faults named by the station so far (`fault-<connector>-<n>`). */
  readonly seq?: number;
  /** NotifyEvent ids handed out without a monitoring evaluation. */
  readonly eventSeq?: number;
}

export function activeFaults(state: FaultsState | undefined): FaultValue[] {
  return [...(state?.active ?? [])];
}

/** The slice with `fault` added; absent when it would hold nothing. */
export function addFault(
  state: FaultsState | undefined,
  fault: FaultValue,
): FaultsState {
  return { ...state, active: [...(state?.active ?? []), fault] };
}

/** The slice without the fault, absent once it holds nothing. */
export function removeFault(
  state: FaultsState | undefined,
  faultId: string,
): FaultsState | undefined {
  const active = (state?.active ?? []).filter((f) => f.faultId !== faultId);
  return normalizeFaults({
    ...state,
    ...(active.length > 0 ? { active } : { active: undefined }),
  });
}

/** The next fault sequence number, and the slice that counted it. */
export function nextFaultSeq(state: FaultsState | undefined): {
  seq: number;
  next: FaultsState;
} {
  const seq = (state?.seq ?? 0) + 1;
  return { seq, next: { ...state, seq } };
}

/** The next own NotifyEvent id, and the slice that counted it. */
export function nextEventSeq(state: FaultsState | undefined): {
  id: number;
  next: FaultsState;
} {
  const id = (state?.eventSeq ?? 0) + 1;
  return { id, next: { ...state, eventSeq: id } };
}

export function normalizeFaults(state: FaultsState): FaultsState | undefined {
  const { active, seq, eventSeq } = state;
  if (!active?.length && !seq && !eventSeq) return undefined;
  return {
    ...(active?.length ? { active } : {}),
    ...(seq ? { seq } : {}),
    ...(eventSeq ? { eventSeq } : {}),
  };
}
