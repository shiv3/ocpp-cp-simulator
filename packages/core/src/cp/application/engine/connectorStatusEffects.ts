import type {
  ConnectorChange,
  ConnectorRecord,
} from "../../domain/connector/ConnectorRecord";
import { statusChangeOf } from "../../domain/connector/connectorFacts";
import { isAllowedConnectorStatusTransition } from "../../domain/connector/ConnectorTransitions";
import type { ChargePoint } from "../../domain/charge-point/ChargePoint";

/** What a change of the status, or its report, does outside the connector once
 *  the record has it: the station's events, then the StatusNotification. */
export function announceStatus(
  connectorId: number,
  previous: ConnectorRecord,
  change: ConnectorChange,
  now: ConnectorRecord,
  host: {
    readonly station: Pick<
      ChargePoint,
      "enforcesStatusTransitions" | "events" | "afterConnectorStatus"
    >;
    readonly warn: (message: string) => void;
  },
): void {
  const { station, warn } = host;
  const announced = statusChangeOf(previous, change, now);
  if (!announced) return;
  const { previousStatus: from, status: to } = announced;
  // A `report` is one by itself; the others say whether the CSMS is told.
  const report = !("report" in change) || change.report;
  // OCPP 1.6 §4.9: a change the transition table does not list. By default
  // only a warning: scenarios and tests may force any transition. Under
  // `statusTransitions: "enforce"` (#618, 1.6J) the connector still changes
  // (the simulated hardware did) but the StatusNotification stays off the
  // wire, so the CSMS under test only ever sees a conformant peer, unless
  // the write asked for it explicitly (`allowInvalidTransition`).
  let suppress = false;
  if (report && !isAllowedConnectorStatusTransition(from, to)) {
    suppress =
      station.enforcesStatusTransitions &&
      !(change.kind === "status" && change.allowInvalidTransition);
    warn(
      suppress
        ? `Connector ${connectorId} status ${from} → ${to} is not an OCPP 1.6 §4.9 transition; StatusNotification not sent (statusTransitions: enforce)`
        : `Connector ${connectorId} status ${from} → ${to} is not an expected transition`,
    );
  }
  station.events.emit("connectorStatusChange", {
    connectorId,
    status: to,
    previousStatus: from,
  });
  if (suppress) {
    station.events.emit("statusNotificationSuppressed", {
      connectorId,
      from,
      to,
      reason: "invalidTransition",
    });
  }
  if (!report) return;
  station.afterConnectorStatus(connectorId, to, from, !suppress);
}
