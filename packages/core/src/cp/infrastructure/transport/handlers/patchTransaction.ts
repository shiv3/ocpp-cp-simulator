import type { Connector } from "../../../domain/connector/Connector";
import type {
  SessionField,
  TransactionEventSent,
} from "../../../domain/connector/sessionWire";
import type { Transaction } from "../../../domain/connector/Transaction";

/**
 * Change fields of `transaction` through the engine: when it is the
 * connector's own transaction (the live view) the change is a
 * `transaction.patch` write. A transaction that is not attached to the
 * connector (a detached copy, a connector double) is updated directly.
 */
export function patchTransaction(
  chargePoint: { getConnector(id: number): Connector | undefined },
  connectorId: number,
  transaction: Transaction,
  fields: Partial<Record<SessionField, unknown>>,
): void {
  const connector = chargePoint.getConnector(connectorId);
  if (
    connector &&
    connector.transaction === transaction &&
    typeof connector.patchTransaction === "function"
  ) {
    connector.patchTransaction(fields);
  } else {
    Object.assign(transaction, fields);
  }
}

/**
 * An OCPP 2.x TransactionEvent of `transaction` takes its `seqNo`, which is
 * returned. It is stored with the session before the message goes out, so that
 * a restart goes on after it. As above, a transaction that is not attached is
 * updated directly.
 */
export function takeSeqNo(
  chargePoint: { getConnector(id: number): Connector | undefined },
  connectorId: number,
  transaction: Transaction,
  event: Omit<TransactionEventSent, "type">,
): number {
  const seqNo = transaction.cpNextSeqNo ?? 0;
  const connector = chargePoint.getConnector(connectorId);
  if (
    connector &&
    connector.transaction === transaction &&
    typeof connector.noteTransactionEvent === "function"
  ) {
    connector.noteTransactionEvent(event);
  } else {
    const fields: Partial<Transaction> = {
      cpNextSeqNo: seqNo + 1,
      ...(event.transactionId && { cpTransactionId: event.transactionId }),
      ...(event.chargingState && {
        cpLastTransactionEventChargingState: event.chargingState,
      }),
    };
    Object.assign(transaction, fields);
  }
  return seqNo;
}
