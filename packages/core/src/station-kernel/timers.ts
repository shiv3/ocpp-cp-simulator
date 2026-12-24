/**
 * The timers of a station as state (docs/analyses/station-core.md, slice
 * `timers`): a name and the time it is due. Plain JSON; nothing here reads a
 * clock or arms anything. The owner that does is `StationTimers` in the
 * domain layer.
 *
 * `seq` is the order the deadlines were set in. Two deadlines on the same
 * instant fire in that order, as the clock's own timers do, so the order on
 * the wire does not change.
 *
 * Nothing in this directory may import anything outside it.
 */

export interface TimerDeadline {
  /** Epoch milliseconds the timer is due at. */
  readonly dueAt: number;
  /** The count of deadlines set before this one. */
  readonly seq: number;
}

export interface TimersState {
  readonly nextSeq: number;
  readonly deadlines: Readonly<Record<string, TimerDeadline>>;
}

export function initialTimers(): TimersState {
  return { nextSeq: 0, deadlines: {} };
}

/** Set (or move) the deadline of `name`. A moved one goes behind the others
 *  already due at the same instant, as a timer cleared and set again does. */
export function setDeadline(
  state: TimersState,
  name: string,
  dueAt: number,
): TimersState {
  return {
    nextSeq: state.nextSeq + 1,
    deadlines: { ...state.deadlines, [name]: { dueAt, seq: state.nextSeq } },
  };
}

export function clearDeadline(state: TimersState, name: string): TimersState {
  if (!(name in state.deadlines)) return state;
  const { [name]: _removed, ...rest } = state.deadlines;
  return { nextSeq: state.nextSeq, deadlines: rest };
}

/** Names whose deadline is at or before `now`, in firing order. */
export function dueNames(state: TimersState, now: number): string[] {
  return Object.entries(state.deadlines)
    .filter(([, d]) => d.dueAt <= now)
    .sort(([, a], [, b]) => a.dueAt - b.dueAt || a.seq - b.seq)
    .map(([name]) => name);
}

/** Every name, in firing order. */
export function timerNames(state: TimersState): string[] {
  return dueNames(state, Number.POSITIVE_INFINITY);
}
