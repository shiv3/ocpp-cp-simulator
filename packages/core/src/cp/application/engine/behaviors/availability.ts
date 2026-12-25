import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { OCPPAvailability } from "../../../domain/types/OcppTypes";
import type { Connector } from "../../../domain/connector/Connector";
import type { AvailabilityChange } from "../../../../station-kernel/availability";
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

/** The connector takes the availability it should have now and reports the
 *  status that follows from it, changed or not (a Faulted one only keeps the
 *  availability). */
function putInForce(cp: ChargePoint, connector: Connector): void {
  const availability = cp.connectorWiring.levels.effective(connector.id);
  if (connector.status === OCPPStatus.Faulted) {
    // The fault is not cleared by a change of availability: the availability
    // is kept, the status and the error code stay, and nothing is reported.
    // When the fault clears the connector shows what its availability gives
    // (G04.FR.07/08 for the group forms).
    connector.availability = availability;
    return;
  }
  cp.updateConnectorStatus(
    connector.id,
    statusOf(cp, availability, connector.id),
    { with: [{ kind: "availability", availability }] },
  );
}

/**
 * The default behavior of ChangeAvailability.
 *
 * What a request sets is kept per level (`AvailabilityLevels`: station, EVSE,
 * connector); a connector's `availability` is what is in force there. A target
 * with a transaction in flight answers `Scheduled`: what it will be is its
 * `scheduledAvailability` until the transaction stops. An unknown connector
 * answers `Rejected` (on 2.x a known EVSE without the requested
 * `evse.connectorId` adds the reason code `UnknownConnectorId`, G03);
 * otherwise `Accepted` and the connector goes `Available` or `Unavailable`
 * with a StatusNotification. Connector id (1.6) or no EVSE (2.x) 0 means the
 * main controller and every connector.
 *
 * OCPP 1.6 (§5.2) applies the change while it builds the answer, 2.x (G03)
 * once the answer settled. Both persist the availability.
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

  const { levels } = cp.connectorWiring;
  if (req.connectorId === 0) {
    // §5.2: "the status change applies to the Charge Point and all
    // Connectors". An idle connector changes now; one with a transaction, and
    // the charge point itself, wait for the transaction to end (`Scheduled`).
    const { waiting, apply } = groupChange(
      cp,
      { level: "all", connectorIds: [...cp.connectors.keys()], to: target },
      [...cp.connectors.values()],
    );
    apply();
    return { response: { status: waiting ? "Scheduled" : "Accepted" } };
  }

  const connector = cp.getConnector(req.connectorId);
  if (!connector) {
    // Unknown connector id: the spec has no explicit status, Rejected is
    // the closest match.
    return { response: { status: "Rejected" } };
  }
  // §5.2: a request for the state the connector is already in is Accepted,
  // also during a transaction, and drops a pending opposite change; only a
  // real change waits.
  if (connector.transaction && connector.availability !== target) {
    schedule(cp, connector, target);
    return { response: { status: "Scheduled" } };
  }
  levels.change({ level: "connector", connectorId: connector.id, to: target });
  if (connector.transaction) {
    connector.scheduledAvailability = null;
    withdrawStation(cp);
  } else {
    putInForce(cp, connector);
  }
  cp.persistAvailability();
  return { response: { status: "Accepted" } };
}

/**
 * A station set Inoperative as a whole while a transaction ran goes Unavailable
 * itself once no transaction holds the change back any more (1.6 §5.2, 2.0.1
 * G04.FR.06).
 */
export function withdrawStation(cp: ChargePoint): void {
  if (
    cp.status !== OCPPStatus.Unavailable &&
    cp.connectorWiring.levels.stationWithdrawn(cp.connectors.values())
  ) {
    cp.updateConnectorStatus(0, OCPPStatus.Unavailable);
  }
}

/** A connector's own change waits for the end of its transaction. */
function schedule(
  cp: ChargePoint,
  connector: Connector,
  to: OCPPAvailability,
): void {
  const { levels } = cp.connectorWiring;
  levels.change({ level: "scheduled", connectorId: connector.id, to });
  connector.scheduledAvailability = levels.effective(connector.id);
}

function change2(cp: ChargePoint, req: ChangeAvailability2Request) {
  const target = req.operationalStatus;
  const evseId = req.evse?.id;

  if (evseId === undefined) {
    return changeGroup(cp, { level: "station", to: target }, [
      ...cp.connectors.values(),
    ]);
  }

  // G03: `evse.id` alone changes an EVSE, `evse.id` + `evse.connectorId` one
  // connector of it (TC_G_15..TC_G_17_CS and TC_G_19_CS send the pair;
  // TC_G_07/08_CSMS expect a CSMS to). The station topology (#628) resolves
  // either. An EVSE and its one connector share one availability, so there both
  // forms change the connector.
  const evseConnectorId = req.evse?.connectorId;
  const members = cp.topology.connectorsOf(evseId);
  if (evseConnectorId === undefined && members.length > 1) {
    return changeGroup(
      cp,
      { level: "evse", evseId, to: target },
      members.flatMap((member) => cp.getConnector(member) ?? []),
    );
  }
  const id =
    evseConnectorId === undefined
      ? members[0]
      : cp.topology.connectorAt(evseId, evseConnectorId);
  if (id === undefined && evseConnectorId !== undefined && members.length > 0) {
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
  const { levels } = cp.connectorWiring;
  const change = {
    level: "connector",
    connectorId: connector.id,
    to: target,
  } as const;
  if (
    connector.transaction &&
    connector.availability !== levels.effective(connector.id, change)
  ) {
    return {
      response: { status: "Scheduled" },
      after: async () => schedule(cp, connector, target),
    };
  }
  return {
    response: { status: "Accepted" },
    after: async () => {
      levels.change(change);
      if (connector.transaction) {
        // Already in the requested state: a pending opposite schedule is
        // dropped (G03.FR.03, G04.FR.04).
        connector.scheduledAvailability = null;
        return;
      }
      putInForce(cp, connector);
      cp.persistAvailability();
    },
  };
}

/**
 * OCPP 2.x: the station, or an EVSE with several connectors, becomes Operative
 * or Inoperative (G03, G04).
 */
function changeGroup(
  cp: ChargePoint,
  change: AvailabilityChange,
  members: readonly Connector[],
) {
  const { waiting, apply } = groupChange(cp, change, members);
  return {
    response: { status: waiting ? "Scheduled" : "Accepted" },
    after: async () => apply(),
  };
}

/**
 * A change of a level above the connectors: whether it has to wait at a busy
 * connector, and making it. On 2.x the connectors keep their own availability
 * (G04 Note 1), so one that was set Inoperative before stays Unavailable when
 * the level above is Operative again (G04.FR.08); on 1.6 the change is every
 * connector's own (§5.2, level `all`).
 *
 * 1.6 §5.2, G03.FR.03, G04.FR.04: a request for the state they are already in
 * is Accepted; Scheduled applies only to a change that is really pending
 * (G03.FR.05, G04.FR.06). A busy connector already in the target state just
 * drops an opposite schedule.
 */
function groupChange(
  cp: ChargePoint,
  change: AvailabilityChange,
  members: readonly Connector[],
): { readonly waiting: boolean; readonly apply: () => void } {
  const { levels } = cp.connectorWiring;
  const waiting = members.some(
    (c) => c.transaction && c.availability !== levels.effective(c.id, change),
  );
  const apply = () => {
    // Only going out of service waits for the sessions.
    if (change.level !== "evse" && (!waiting || change.to === "Operative")) {
      cp.updateConnectorStatus(0, statusOf(cp, change.to, 0));
    }
    levels.change(change);
    for (const connector of members) {
      const next = levels.effective(connector.id);
      if (connector.transaction) {
        // G04.FR.07 / G04.FR.08 and TC_G_14_CS: only the busy EVSEs wait.
        connector.scheduledAvailability =
          connector.availability === next ? null : next;
      } else {
        // Every idle connector reports its state, as before.
        putInForce(cp, connector);
      }
    }
    cp.persistAvailability();
  };
  return { waiting, apply };
}
