import type {
  ChargePoint,
  StartTransactionOutcome,
} from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import {
  evseBusyWith,
  evseTakenBy,
} from "../../../domain/topology/evseExclusion";
import { LogType } from "../../../shared/Logger";
import {
  isSessionOpen,
  startRefusalOf,
  type PendingStart,
  type StartRefusal,
} from "../../../../station-kernel/session";

/**
 * The start of `tagId` on `connector` waits for `answer`. Until it is there the
 * start is pending: whoever else wants to start here is refused. A restart of
 * the station or the EVSE cancels it: then the answer is `null`, whatever came
 * in. A lost link does not: the offline rules give the answer.
 */
export async function whileStartPends<T>(
  cp: ChargePoint,
  connector: Connector,
  tagId: string,
  answer: () => Promise<T>,
): Promise<T | null> {
  const write = (pendingStart: PendingStart | null) =>
    cp.engine.dispatch({
      type: "connector.write",
      connectorId: connector.id,
      write: { kind: "start.pending", pendingStart },
    });
  const mine: PendingStart = { tagId };
  const waits = (): boolean => connector.record.pendingStart === mine;
  write(mine);
  try {
    const result = await answer();
    if (waits()) return result;
    cp.logger.warn(
      `The start of ${tagId} on connector ${connector.id} was cancelled while it waited for its authorization`,
      LogType.TRANSACTION,
    );
    return null;
  } finally {
    if (waits()) write(null);
  }
}

export const refused = (refusal: StartRefusal): StartTransactionOutcome => ({
  started: false,
  refusal,
});

export const isFaulted = (connector: Connector): boolean =>
  connector.record.facts.faulted;

/**
 * Another connector of the EVSE is in use, or a start waits there: this one
 * does not begin (one transaction per EVSE, 2.0.1 E01.FR.14).
 */
export function refusedByEvse(
  cp: ChargePoint,
  connectorId: number,
): StartTransactionOutcome | null {
  const other = evseBusyWith(cp, connectorId);
  if (other === undefined) return null;
  cp.logger.warn(
    `Connector ${other} of the same EVSE is in use; refusing to start transaction on connector ${connectorId}`,
    LogType.TRANSACTION,
  );
  return refused("evseBusy");
}

const WHY = {
  inSession:
    "started a transaction while this start waited for its authorization; ignoring duplicate start",
  evseBusy:
    "lost its EVSE to another connector while this start waited for its authorization; refusing to start transaction",
  inoperative:
    "became Inoperative while this start waited for its authorization; refusing to start transaction",
  faulted:
    "became Faulted while this start waited for its authorization; refusing to start transaction",
} as const;

/**
 * The guards of a start, against the connector as it is now that the answer is
 * in. `wasFaulted`: a fault that was there when the start arrived did not stop
 * it, and does not now.
 */
export function lateRefusal(
  cp: ChargePoint,
  connector: Connector,
  wasFaulted: boolean,
): StartRefusal | null {
  const refusal = startRefusalOf({
    inSession: isSessionOpen(connector.record.transaction),
    evseBusy: evseTakenBy(cp, connector.id) !== undefined,
    operative: connector.availability === "Operative",
    faulted: isFaulted(connector) && !wasFaulted,
  });
  if (refusal === null) return null;
  cp.logger.warn(
    `Connector ${connector.id} ${WHY[refusal]}`,
    LogType.TRANSACTION,
  );
  return refusal;
}
