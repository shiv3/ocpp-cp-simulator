/**
 * The power state of a station as state (docs/analyses/station-core.md, slice
 * `power`): whether it is without power, what the armed timed restore restores
 * with, and the recovery of the interrupted transactions that waits for the
 * next accepted BootNotification. Plain JSON (instants are epoch
 * milliseconds), absent while the station has power and nothing is pending.
 * Every change is a pure function from the slice to the next one.
 *
 * Nothing in this directory may import anything outside it.
 */

export type PowerRecoveryValue = "resume" | "end";

export interface PowerRestoreOptionsValue {
  readonly transactions?: PowerRecoveryValue;
  readonly txResumptionTimeoutSeconds?: number;
}

export interface PowerLossValue {
  /** Epoch milliseconds of the loss. */
  readonly at: number;
  readonly transactions: readonly {
    readonly connectorId: number;
    readonly transactionId: number;
  }[];
}

export interface PendingRecoveryValue {
  readonly loss: PowerLossValue;
  readonly options: PowerRestoreOptionsValue;
  /** Epoch milliseconds. */
  readonly restoredAt: number;
}

export interface PowerState {
  /** Present while the station is without power. */
  readonly loss?: PowerLossValue;
  /** What the armed `powerRestore` deadline restores with. */
  readonly restoreOptions?: PowerRestoreOptionsValue;
  /** The recovery to run once the next BootNotification is Accepted. */
  readonly recovery?: PendingRecoveryValue;
}

/** The slice, or `undefined` when nothing is left in it. */
export function normalizePower(state: PowerState): PowerState | undefined {
  return state.loss === undefined &&
    state.restoreOptions === undefined &&
    state.recovery === undefined
    ? undefined
    : state;
}

function without(state: PowerState | undefined, key: keyof PowerState) {
  const { [key]: _dropped, ...rest } = state ?? {};
  return rest as PowerState;
}

/** Power is lost: a recovery still waiting for a boot is moot, the new loss
 *  defines it. */
export function loseNow(
  state: PowerState | undefined,
  loss: PowerLossValue,
): PowerState {
  return { ...without(state, "recovery"), loss };
}

/** The deadline of a timed restore is armed with `options`. */
export function armRestore(
  state: PowerState | undefined,
  options: PowerRestoreOptionsValue,
): PowerState {
  return { ...(state ?? {}), restoreOptions: options };
}

/** Power returns: the loss and the armed options leave, and the recovery of
 *  its transactions (when it had any) waits for the boot. */
export function restoreNow(
  state: PowerState | undefined,
  recovery: PendingRecoveryValue | null,
): PowerState | undefined {
  const rest = without(without(state, "loss"), "restoreOptions");
  return normalizePower(recovery ? { ...rest, recovery } : rest);
}

/** The pending recovery has run (or is dropped). */
export function finishRecovery(
  state: PowerState | undefined,
): PowerState | undefined {
  return normalizePower(without(state, "recovery"));
}

/**
 * 1.x: the spec leaves it open, so `resume` is the default and `end` is
 * available. 2.1 E17.FR.10/20: resume only when the outage lasted at most
 * `TxResumptionTimeout` (> 0), otherwise end. 2.0.1 has no resumption (no
 * `TxResumed` trigger reason): the default is `end`.
 */
export function planRecovery(
  loss: PowerLossValue,
  outageMs: number,
  options: PowerRestoreOptionsValue,
  version: { readonly is201: boolean; readonly is21: boolean },
): PowerRecoveryValue {
  if (loss.transactions.length === 0) return options.transactions ?? "resume";
  const wanted = options.transactions ?? (version.is201 ? "end" : "resume");
  if (wanted === "end") return "end";
  if (!version.is21) return "resume";
  const timeout = options.txResumptionTimeoutSeconds ?? 0;
  return timeout > 0 && outageMs <= timeout * 1000 ? "resume" : "end";
}
