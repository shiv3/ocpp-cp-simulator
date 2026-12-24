import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import { LogType } from "../../../shared/Logger";
import {
  isSessionOpen,
  startRefusalOf,
  type PendingStart,
  type StartRefusal,
} from "../../../../station-kernel/session";

/**
 * The start of `tagId` on `connector` waits for `answer`. Until it is there the
 * start is pending: whoever else wants to start here is refused.
 */
export async function whileStartPends<T>(
  cp: ChargePoint,
  connector: Connector,
  tagId: string,
  answer: () => Promise<T>,
): Promise<T> {
  const write = (pendingStart: PendingStart | null) =>
    cp.engine.dispatch({
      type: "connector.write",
      connectorId: connector.id,
      write: { kind: "start.pending", pendingStart },
    });
  write({ tagId });
  try {
    return await answer();
  } finally {
    write(null);
  }
}

export const isFaulted = (connector: Connector): boolean =>
  connector.record.facts.faulted;

const WHY: Readonly<Record<StartRefusal, string>> = {
  inSession:
    "started a transaction while this start waited for its authorization; ignoring duplicate start",
  inoperative:
    "became Inoperative while this start waited for its authorization; refusing to start transaction",
  faulted:
    "became Faulted while this start waited for its authorization; refusing to start transaction",
};

/**
 * The guards of a start, against the connector as it is now that the answer is
 * in. `wasFaulted`: a fault that was there when the start arrived did not stop
 * it, and does not now.
 */
export function startStillPossible(
  cp: ChargePoint,
  connector: Connector,
  wasFaulted: boolean,
): boolean {
  const refusal = startRefusalOf({
    inSession: isSessionOpen(connector.record.transaction),
    operative: connector.availability === "Operative",
    faulted: isFaulted(connector) && !wasFaulted,
  });
  if (refusal === null) return true;
  cp.logger.warn(
    `Connector ${connector.id} ${WHY[refusal]}`,
    LogType.TRANSACTION,
  );
  return false;
}
