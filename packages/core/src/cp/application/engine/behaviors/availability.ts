import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { OCPPAvailability } from "../../../domain/types/OcppTypes";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { isOcpp2Version } from "../../../domain/types/OcppVersion";
import { LogType } from "../../../shared/Logger";

interface ChangeAvailability16Request {
  connectorId: number;
  type: string;
}

interface ChangeAvailability2Request {
  operationalStatus: OCPPAvailability;
  evse?: { id: number; connectorId?: number };
}

function statusOf(
  cp: ChargePoint,
  target: OCPPAvailability,
  connectorId: number,
): OCPPStatus {
  return target === "Operative"
    ? cp.statusWhenFree(connectorId)
    : OCPPStatus.Unavailable;
}

/**
 * The default behavior of ChangeAvailability.
 *
 * Rules shared by both versions: a target with a transaction in flight answers
 * `Scheduled` and keeps the change in the connector's `scheduledAvailability`
 * until the transaction stops; an unknown connector answers `Rejected` (on
 * 2.x a known EVSE without the requested `evse.connectorId` adds the reason
 * code `UnknownConnectorId`, G03);
 * otherwise `Accepted` and the connector goes `Available` or `Unavailable`
 * with a StatusNotification. Connector id (1.6) or no EVSE (2.x) 0 means the
 * main controller and every connector.
 *
 * OCPP 1.6 (§5.2) applies the change while it builds the answer, 2.x (G03)
 * once the answer settled. Both persist the availability. Connector status
 * and availability still live in `Connector`; they move into the engine state
 * with the connector-status behavior.
 */
export function availabilityBehavior(cp: ChargePoint): Behavior {
  return {
    api: 1,
    id: "default.availability",
    onCall: {
      ChangeAvailability: {
        mode: "replace",
        handle: (request) =>
          isOcpp2Version(cp.ocppVersion)
            ? change2(cp, request as ChangeAvailability2Request)
            : change16(cp, request as ChangeAvailability16Request),
      },
    },
  };
}

function change16(cp: ChargePoint, req: ChangeAvailability16Request) {
  const target: OCPPAvailability =
    req.type === "Operative" ? "Operative" : "Inoperative";
  cp.logger.info(
    `ChangeAvailability connector=${req.connectorId} → ${target}`,
    LogType.OCPP,
  );

  if (req.connectorId === 0) {
    // §5.2: connector id 0 changes the charge point and every connector.
    // An idle connector changes now; one with a transaction, and the charge
    // point itself while any transaction runs, wait for it to end
    // (`Scheduled`). A request for the state already in is Accepted.
    const busy = [...cp.connectors.values()].filter((c) => c.transaction);
    const station = cp.availability;
    const waits =
      busy.length > 0 &&
      (station.current !== target ||
        busy.some((c) => c.availability !== target));
    if (!waits) {
      station.current = target;
      station.scheduled = null;
      cp.updateConnectorStatus(0, statusOf(cp, target, 0));
    } else {
      station.scheduled = station.current === target ? null : target;
    }
    for (const connector of cp.connectors.values()) {
      if (connector.transaction) {
        connector.scheduledAvailability =
          connector.availability === target ? null : target;
        continue;
      }
      connector.availability = target;
      cp.updateConnectorStatus(
        connector.id,
        statusOf(cp, target, connector.id),
      );
    }
    cp.persistAvailability();
    return { response: { status: waits ? "Scheduled" : "Accepted" } };
  }

  const connector = cp.getConnector(req.connectorId);
  if (!connector) {
    // Unknown connector id: the spec has no explicit status, Rejected is
    // the closest match.
    return { response: { status: "Rejected" } };
  }
  if (connector.transaction) {
    // §5.2: a request for the state the connector is already in is
    // Accepted, also during a transaction, and drops a pending opposite
    // change; only a real change waits (Scheduled).
    if (connector.availability === target) {
      connector.scheduledAvailability = null;
      return { response: { status: "Accepted" } };
    }
    connector.scheduledAvailability = target;
    return { response: { status: "Scheduled" } };
  }
  connector.availability = target;
  cp.updateConnectorStatus(
    req.connectorId,
    statusOf(cp, target, req.connectorId),
  );
  cp.persistAvailability();
  return { response: { status: "Accepted" } };
}

function change2(cp: ChargePoint, req: ChangeAvailability2Request) {
  const target = req.operationalStatus;
  const evseId = req.evse?.id;

  if (evseId === undefined) {
    // G03.FR.03 / G04.FR.04: a request for the state the EVSE is already in is
    // Accepted; Scheduled applies only to a change that is really pending
    // (G03.FR.05, G04.FR.06). A busy EVSE already in the target state just
    // drops an opposite schedule.
    const waiting = [...cp.connectors.values()].filter(
      (c) => c.transaction && c.availability !== target,
    );
    const apply = (): void => {
      for (const connector of cp.connectors.values()) {
        if (connector.transaction) {
          // G04.FR.07 / G04.FR.08 and TC_G_14_CS: only the busy EVSEs wait.
          connector.scheduledAvailability =
            connector.availability === target ? null : target;
          continue;
        }
        connector.availability = target;
        cp.updateConnectorStatus(
          connector.id,
          statusOf(cp, target, connector.id),
        );
      }
      cp.persistAvailability();
    };
    if (waiting.length > 0) {
      return {
        response: { status: "Scheduled" },
        after: async () => apply(),
      };
    }
    return {
      response: { status: "Accepted" },
      after: async () => {
        cp.updateConnectorStatus(0, statusOf(cp, target, 0));
        apply();
      },
    };
  }

  // G03: `evse.id` alone changes an EVSE, `evse.id` + `evse.connectorId` one
  // connector of it (TC_G_15..TC_G_17_CS and TC_G_19_CS send the pair;
  // TC_G_07/08_CSMS expect a CSMS to). The station topology (#628) resolves
  // either. On the 1:1 station an EVSE and its one connector share one
  // availability, so both forms change the same connector, as before.
  const evseConnectorId = req.evse?.connectorId;
  const id =
    evseConnectorId === undefined
      ? cp.topology.connectorsOf(evseId)[0]
      : cp.topology.connectorAt(evseId, evseConnectorId);
  if (
    id === undefined &&
    evseConnectorId !== undefined &&
    cp.topology.connectorsOf(evseId).length > 0
  ) {
    // A known EVSE without that connector: Rejected (G03.FR.02, the answer
    // says whether the station can make the change), with the Appendix reason code `UnknownConnectorId`
    // ("Connector Id is not known on EVSE", listed for ChangeAvailability).
    // It used to change the EVSE's connector 1 instead.
    return {
      response: {
        status: "Rejected",
        statusInfo: {
          reasonCode: "UnknownConnectorId",
          additionalInfo: `EVSE ${evseId} has no connector ${evseConnectorId}`,
        },
      },
    };
  }
  const connector = id === undefined ? undefined : cp.getConnector(id);
  // An unknown EVSE keeps its plain Rejected.
  if (!connector) return { response: { status: "Rejected" } };
  if (connector.transaction) {
    // Already in the requested state: Accepted, and a pending opposite
    // schedule is dropped (G03.FR.03, G04.FR.04).
    if (connector.availability === target) {
      return {
        response: { status: "Accepted" },
        after: async () => {
          connector.scheduledAvailability = null;
        },
      };
    }
    return {
      response: { status: "Scheduled" },
      after: async () => {
        connector.scheduledAvailability = target;
      },
    };
  }
  return {
    response: { status: "Accepted" },
    after: async () => {
      connector.availability = target;
      cp.updateConnectorStatus(
        connector.id,
        statusOf(cp, target, connector.id),
      );
      cp.persistAvailability();
    },
  };
}
