/**
 * The registration (boot) state of a station as state
 * (docs/analyses/station-core.md, slice `registration`): what the station
 * knows about its last BootNotification and the answer to it. Plain JSON,
 * absent from the document while every fact has its initial value (a station
 * that has not booted), so a light station has no key for it. Every change is
 * a pure function from the slice to the next one.
 *
 * Nothing in this directory may import anything outside it.
 */

export type BootReasonValue =
  | "PowerUp"
  | "RemoteReset"
  | "ScheduledReset"
  | "LocalReset"
  | "Triggered"
  | "FirmwareUpdate";

/** Only the facts that differ from their initial value are present. */
export interface RegistrationState {
  /** The CSMS's latest BootNotification answer was `Accepted` and the
   *  connection has not closed since. */
  readonly accepted?: true;
  /** The latest BootNotification answer was `Pending`. */
  readonly pending?: true;
  /** Reason of the next BootNotification; absent for `PowerUp`. */
  readonly reason?: Exclude<BootReasonValue, "PowerUp">;
  /** The payload of the last BootNotification the CSMS Accepted, as JSON. */
  readonly bootedWith?: string;
  /** The BootNotification payload last sent, as JSON. */
  readonly sentFingerprint?: string;
  /** A BootNotification was sent and not answered yet. */
  readonly unanswered?: true;
}

/** The facts with their initial values filled in. */
export interface RegistrationFacts {
  readonly accepted: boolean;
  readonly pending: boolean;
  readonly reason: BootReasonValue;
  readonly bootedWith: string | null;
  readonly sentFingerprint: string | null;
  readonly unanswered: boolean;
}

export const INITIAL_REGISTRATION: RegistrationFacts = {
  accepted: false,
  pending: false,
  reason: "PowerUp",
  bootedWith: null,
  sentFingerprint: null,
  unanswered: false,
};

export function registrationFacts(
  state: RegistrationState | undefined,
): RegistrationFacts {
  if (state === undefined) return INITIAL_REGISTRATION;
  return {
    accepted: state.accepted === true,
    pending: state.pending === true,
    reason: state.reason ?? "PowerUp",
    bootedWith: state.bootedWith ?? null,
    sentFingerprint: state.sentFingerprint ?? null,
    unanswered: state.unanswered === true,
  };
}

/** The slice after `change` is applied to the facts; `undefined` when every
 *  fact is initial again. */
export function changeRegistration(
  state: RegistrationState | undefined,
  change: Partial<RegistrationFacts>,
): RegistrationState | undefined {
  const f = { ...registrationFacts(state), ...change };
  const next: {
    -readonly [K in keyof RegistrationState]: RegistrationState[K];
  } = {};
  if (f.accepted) next.accepted = true;
  if (f.pending) next.pending = true;
  if (f.reason !== "PowerUp") next.reason = f.reason;
  if (f.bootedWith !== null) next.bootedWith = f.bootedWith;
  if (f.sentFingerprint !== null) next.sentFingerprint = f.sentFingerprint;
  if (f.unanswered) next.unanswered = true;
  return Object.keys(next).length === 0 ? undefined : next;
}
