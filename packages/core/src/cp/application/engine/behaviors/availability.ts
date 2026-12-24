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
    // §5.2: if any connector has an active transaction we have to defer,
    // even for the CP-wide form.
    let anyScheduled = false;
    for (const connector of cp.connectors.values()) {
      if (connector.transaction) {
        connector.scheduledAvailability = target;
        anyScheduled = true;
      }
    }
    if (anyScheduled) return { response: { status: "Scheduled" } };

    cp.updateConnectorStatus(0, statusOf(cp, target, 0));
    for (const connector of cp.connectors.values()) {
      cp.updateConnectorStatus(
        connector.id,
        statusOf(cp, target, connector.id),
        { with: [{ kind: "availability", availability: target }] },
      );
    }
    cp.persistAvailability();
    return { response: { status: "Accepted" } };
  }

  const connector = cp.getConnector(req.connectorId);
  if (!connector) {
    // Unknown connector id: the spec has no explicit status, Rejected is
    // the closest match.
    return { response: { status: "Rejected" } };
  }
  if (connector.transaction) {
    connector.scheduledAvailability = target;
    return { response: { status: "Scheduled" } };
  }
  cp.updateConnectorStatus(
    req.connectorId,
    statusOf(cp, target, req.connectorId),
    { with: [{ kind: "availability", availability: target }] },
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
    //
    // G04 Note 1: the station, its EVSEs and its connectors have separate
    // states. Inoperative holds each connector's own availability
    // (`stationAvailabilityHold`) and makes the operative ones Unavailable,
    // a Faulted one staying Faulted (G04.FR.07); Operative gives each held
    // connector its own availability back (G04.FR.08), so an EVSE set
    // Inoperative before stays Unavailable, and touches no connector the
    // station did not hold.
    const hold = cp.connectorWiring.stationAvailabilityHold();
    const ownOf = (id: number, current: OCPPAvailability): OCPPAvailability =>
      target === "Inoperative" ? target : (hold?.get(id) ?? current);
    const waiting = [...cp.connectors.values()].filter(
      (c) => c.transaction && c.availability !== ownOf(c.id, c.availability),
    );
    const apply = (): void => {
      const held =
        target === "Inoperative" ? cp.connectorWiring.beginStationHold() : hold;
      for (const connector of cp.connectors.values()) {
        if (target === "Inoperative" && held && !held.has(connector.id)) {
          held.set(connector.id, connector.availability);
        }
        const next = held?.has(connector.id)
          ? ownOf(connector.id, connector.availability)
          : connector.availability;
        if (connector.transaction) {
          // G04.FR.07 / G04.FR.08 and TC_G_14_CS: only the busy EVSEs wait.
          connector.scheduledAvailability =
            connector.availability === next ? null : next;
          continue;
        }
        // Every idle connector reports its state, as before; a Faulted one
        // keeps its status and has nothing to report (G04.FR.07/08).
        if (connector.status === OCPPStatus.Faulted) {
          connector.availability = next;
        } else {
          cp.updateConnectorStatus(
            connector.id,
            statusOf(cp, next, connector.id),
            { with: [{ kind: "availability", availability: next }] },
          );
        }
      }
      if (target === "Operative") cp.connectorWiring.endStationHold();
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
  // The connector's own state is now the one this request sets: a station
  // Operative later leaves it as it is (G03/G04 Note 1).
  const releaseHold = (): void => {
    cp.connectorWiring.stationAvailabilityHold()?.delete(connector.id);
  };
  if (connector.transaction) {
    // Already in the requested state: Accepted, and a pending opposite
    // schedule is dropped (G03.FR.03, G04.FR.04).
    if (connector.availability === target) {
      return {
        response: { status: "Accepted" },
        after: async () => {
          releaseHold();
          connector.scheduledAvailability = null;
        },
      };
    }
    return {
      response: { status: "Scheduled" },
      after: async () => {
        releaseHold();
        connector.scheduledAvailability = target;
      },
    };
  }
  return {
    response: { status: "Accepted" },
    after: async () => {
      releaseHold();
      cp.updateConnectorStatus(
        connector.id,
        statusOf(cp, target, connector.id),
        { with: [{ kind: "availability", availability: target }] },
      );
      cp.persistAvailability();
    },
  };
}
