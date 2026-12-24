import type { ConnectorChange } from "../../domain/connector/ConnectorRecord";
import { isAllowedConnectorStatusTransition } from "../../domain/connector/ConnectorTransitions";
import type { ChargePoint } from "../../domain/charge-point/ChargePoint";
import type { OCPPStatus } from "../../domain/types/OcppTypes";

type StatusWrite = Extract<ConnectorChange, { kind: "status" }>;

/** The status `write` announces: the one it writes, or the one the connector
 *  has after it (`current`). */
export function announcementOf(
  write: ConnectorChange,
  current: OCPPStatus,
): StatusWrite | null {
  switch (write.kind) {
    case "status":
      return write;
    case "report":
      return { kind: "status", status: current, scope: "full" };
    case "withdraw":
    case "offer":
      return {
        kind: "status",
        status: current,
        scope: write.report ? "full" : "event",
      };
    default:
      return null;
  }
}

/** What a status write does outside the connector, once the record has it:
 *  the station's events, then the StatusNotification. */
export function announceStatus(
  connectorId: number,
  from: OCPPStatus,
  write: StatusWrite,
  host: {
    readonly station: Pick<
      ChargePoint,
      "enforcesStatusTransitions" | "events" | "afterConnectorStatus"
    >;
    readonly warn: (message: string) => void;
  },
): void {
  const { station, warn } = host;
  if (write.scope === "local") return;
  // OCPP 1.6 §4.9: a change the transition table does not list. By default
  // only a warning: scenarios and tests may force any transition. Under
  // `statusTransitions: "enforce"` (#618, 1.6J) the connector still changes
  // (the simulated hardware did) but the StatusNotification stays off the
  // wire, so the CSMS under test only ever sees a conformant peer, unless
  // the write asked for it explicitly (`allowInvalidTransition`).
  let suppress = false;
  if (
    write.scope === "full" &&
    !isAllowedConnectorStatusTransition(from, write.status)
  ) {
    suppress =
      station.enforcesStatusTransitions && !write.allowInvalidTransition;
    warn(
      suppress
        ? `Connector ${connectorId} status ${from} → ${write.status} is not an OCPP 1.6 §4.9 transition; StatusNotification not sent (statusTransitions: enforce)`
        : `Connector ${connectorId} status ${from} → ${write.status} is not an expected transition`,
    );
  }
  station.events.emit("connectorStatusChange", {
    connectorId,
    status: write.status,
    previousStatus: from,
  });
  if (suppress) {
    station.events.emit("statusNotificationSuppressed", {
      connectorId,
      from,
      to: write.status,
      reason: "invalidTransition",
    });
  }
  if (write.scope !== "full") return;
  station.afterConnectorStatus(connectorId, write.status, from, !suppress);
}
