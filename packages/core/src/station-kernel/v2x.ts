/**
 * The OCPP 2.1 V2X / DER state of a station (docs/analyses/station-core.md,
 * slices `derControls` and `allowedEnergyTransfer`, blocks Q and R): the DER
 * controls the CSMS set with SetDERControl and the energy transfer modes it
 * allows per transaction (NotifyAllowedEnergyTransfer). Plain JSON, absent
 * from the document while there is none. Not stored: a restart starts with
 * none (R01.FR.03 is not simulated yet).
 *
 * Nothing in this directory may import anything outside it.
 */

/** One DER control as SetDERControl stored it. */
export interface DerControlValue {
  readonly controlId: string;
  readonly controlType: string;
  readonly isDefault: boolean;
  readonly isSuperseded: boolean;
  /** Lower value wins (0 = highest). */
  readonly priority: number;
  /** Scheduled controls only. */
  readonly startMs?: number;
  readonly durationSeconds?: number;
  /** The request field that carries the control (R04.FR.16). */
  readonly field: string;
  /** The control object verbatim as received (for the report). */
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface DerControlsState {
  readonly controls: readonly DerControlValue[];
  /** Ids for which a start edge was emitted (so the stop edge follows). */
  readonly started?: readonly string[];
}

/** By transaction id. */
export type AllowedEnergyTransferState = Readonly<
  Record<string, readonly string[]>
>;

/** The slice for these controls: absent when it holds nothing. */
export function normalizeDerControls(
  controls: readonly DerControlValue[],
  started: readonly string[],
): DerControlsState | undefined {
  if (controls.length === 0) return undefined;
  const live = started.filter((id) => controls.some((c) => c.controlId === id));
  return live.length > 0 ? { controls, started: live } : { controls };
}

/** The modes allowed for `transactionId`, replacing an earlier list. */
export function putAllowedEnergyTransfer(
  state: AllowedEnergyTransferState | undefined,
  transactionId: string,
  modes: readonly string[],
): AllowedEnergyTransferState {
  return { ...state, [transactionId]: [...modes] };
}
