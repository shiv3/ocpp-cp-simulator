/**
 * A charging session as the kernel knows it: who charges, where, from when to
 * when, over which part of the energy register. Plain JSON, and nothing in it
 * belongs to one OCPP version: the numeric transaction id of 1.6 and the
 * transaction id and `seqNo` of 2.x are the protocol adapter's.
 */
export interface SessionState {
  /** Names the session for as long as it exists, restarts included. Drawn by
   *  the runtime and passed in: the kernel draws nothing. */
  readonly sessionId: string;
  readonly connectorId: number;
  readonly tagId: string;
  /** Energy register (Wh) at the start and at the end. */
  readonly meterStart: number;
  readonly meterStop: number | null;
  /** ISO 8601; no `stopTime` while the session is open. */
  readonly startTime: string;
  readonly stopTime: string | null;
}

/** Whether a session is there and has not ended. */
export const isSessionOpen = (
  session: Pick<SessionState, "stopTime"> | null | undefined,
): boolean => session != null && session.stopTime === null;

/**
 * The id of a session that was opened or stored without one. The same session
 * always gets the same id, and no other session of the station has it: two
 * sessions of one connector do not start in the same instant.
 */
export const derivedSessionId = (
  session: Pick<SessionState, "connectorId" | "startTime">,
): string => `${session.connectorId}@${session.startTime}`;

/** A start that waits for an answer, such as an authorization. The connector is
 *  taken by it: a second start does not begin. */
export interface PendingStart {
  readonly tagId: string;
}

/**
 * Why a start did not open a session: the connector has one, another start
 * waits there, another connector has the EVSE, it is Inoperative, it failed
 * during the wait, the start was cancelled, because the station or the EVSE
 * restarted while it waited, or a reservation of another tag holds the
 * connector or the last one that is left.
 */
export type StartRefusal =
  | "inSession"
  | "starting"
  | "evseBusy"
  | "inoperative"
  | "faulted"
  | "cancelled"
  | "reservedForOther"
  | "noConnectorLeft";

/**
 * Whether a session may open, asked when a start arrives and again, against
 * what is true by then, when the answer it waited for does.
 */
export function startRefusalOf(now: {
  readonly inSession: boolean;
  /** Another connector of the EVSE is in use. */
  readonly evseBusy: boolean;
  readonly operative: boolean;
  readonly faulted: boolean;
}): Extract<
  StartRefusal,
  "inSession" | "evseBusy" | "inoperative" | "faulted"
> | null {
  if (now.inSession) return "inSession";
  if (now.evseBusy) return "evseBusy";
  if (!now.operative) return "inoperative";
  return now.faulted ? "faulted" : null;
}
