import {
  connectorPhaseOf,
  reduceConnectorFacts,
  type ConnectorInput,
  type ConnectorPhase,
  type ConnectorView,
} from "../../../station-kernel/connectorMachine";
import type {
  ConnectorFacts,
  EnergyTransfer,
} from "../../../station-kernel/document";
import {
  project16Status,
  project201ChargingState,
} from "../../../station-kernel/projections";
import { isSessionOpen } from "../../../station-kernel/session";
import { OCPPStatus } from "../types/OcppTypes";
import type { TransactionChargingState } from "./Transaction";
import type { ConnectorChange, ConnectorRecord } from "./ConnectorRecord";

/** No energy flows, whatever goes on besides: every status but the three
 *  that name an energy transfer says so. */
const NO_ENERGY: ConnectorInput = { type: "setEnergyTransfer", to: "idle" };

/** The statuses a connector has only without a session. Written while one is
 *  open they show all the same, and the session goes on. */
const WITHOUT_SESSION: ReadonlySet<OCPPStatus> = new Set([
  OCPPStatus.Available,
  OCPPStatus.Finishing,
  OCPPStatus.Reserved,
]);

/** Nothing holds the connector back: every status but Unavailable, Faulted
 *  and Reserved says so. */
const RELEASED: readonly ConnectorInput[] = [
  { type: "offer" },
  { type: "clearFault" },
  { type: "endReservation" },
];

const energy = (to: EnergyTransfer): readonly ConnectorInput[] => [
  ...RELEASED,
  { type: "setEnergyTransfer", to },
];

/** The facts a status write makes true. */
function inputsOfStatus(
  status: OCPPStatus,
  operative: boolean,
  inSession: boolean,
): readonly ConnectorInput[] {
  const inputs = ((): readonly ConnectorInput[] => {
    switch (status) {
      case OCPPStatus.Available:
        return [...RELEASED, NO_ENERGY, { type: "vacate" }];
      case OCPPStatus.Preparing:
        return [...energy("idle"), { type: "occupy" }];
      case OCPPStatus.Charging:
        return energy("charging");
      case OCPPStatus.SuspendedEV:
        return energy("suspendedEV");
      case OCPPStatus.SuspendedEVSE:
        return energy("suspendedEVSE");
      case OCPPStatus.Finishing:
        return [...RELEASED, NO_ENERGY, { type: "finish" }];
      case OCPPStatus.Reserved:
        return [
          { type: "offer" },
          { type: "clearFault" },
          NO_ENERGY,
          { type: "vacate" },
          { type: "reserve" },
        ];
      case OCPPStatus.Faulted:
        return [{ type: "offer" }, NO_ENERGY, { type: "raiseFault" }];
      case OCPPStatus.Unavailable:
        return [
          { type: "clearFault" },
          { type: "endReservation" },
          NO_ENERGY,
          // Inoperative explains it; anything else is the station's doing.
          { type: operative || inSession ? "withdraw" : "offer" },
        ];
    }
  })();
  return [
    // A transaction that is over leaves the connector with the status that
    // says so: until then, the messages that report its end go out.
    ...(inSession ? [] : ([{ type: "endSession" }] as const)),
    { type: "hideSession", on: WITHOUT_SESSION.has(status) },
    ...inputs,
    {
      type: "overrideInoperative",
      on: !operative && status !== OCPPStatus.Unavailable,
    },
  ];
}

/** Does an open session change what a connector in this phase shows? One the
 *  station withdrew, or a faulted one, shows that in any case. */
const sessionWouldShow = (
  phase: ConnectorPhase,
  { withdrawn }: ConnectorFacts,
): boolean =>
  phase === "free" ||
  phase === "finishing" ||
  phase === "reserved" ||
  (phase === "unavailable" && !withdrawn);

/** Only a status write, a withdrawal or its end, or a cable that goes in or out, changes what the
 *  connector shows (`phase`: what it shows now). The other writes keep it. */
function inputsOf(
  write: ConnectorChange,
  next: ConnectorRecord,
  phase: ConnectorPhase,
): readonly ConnectorInput[] {
  const operative = next.availability === "Operative";
  const inSession = isSessionOpen(next.transaction);
  switch (write.kind) {
    case "status":
      return [
        ...inputsOfStatus(write.status, operative, inSession),
        // The offer is suspended for as long as the EV side is (#488).
        ...(write.status === OCPPStatus.SuspendedEV
          ? []
          : ([{ type: "suspendEnergyOffer", on: false }] as const)),
      ];
    case "availability":
      return operative
        ? [
            { type: "overrideInoperative", on: false },
            ...(phase === "unavailable"
              ? ([{ type: "withdraw" }] as const)
              : []),
          ]
        : [{ type: "overrideInoperative", on: phase !== "unavailable" }];
    case "withdraw":
      return [{ type: "withdraw" }, { type: "suspendEnergyOffer", on: false }];
    case "offer":
      return [{ type: "offer" }];
    case "transaction.set":
      // Opened on a connector nobody was at, it shows with the status that
      // follows. The end is the status write's.
      return inSession
        ? [
            { type: "startSession" },
            { type: "hideSession", on: sessionWouldShow(phase, next.facts) },
            ...(phase === "finishing" ? ([{ type: "finish" }] as const) : []),
          ]
        : [];
    case "cable":
      if (!write.plugged) return [{ type: "unplug" }];
      return write.unshown && phase === "free"
        ? [{ type: "plugIn" }, { type: "vacate" }]
        : [{ type: "plugIn" }];
    case "evReady":
      return [{ type: "setEvReady", ready: write.ready }];
    case "energyOffer":
      return [{ type: "suspendEnergyOffer", on: write.suspended }];
    case "energyHold":
      return [{ type: "holdEnergy", on: write.held }];
    case "restore":
      if (typeof write.shown !== "string") return [];
      return [
        { type: inSession ? "startSession" : "endSession" },
        // Before the status, which says whether a cable that is in counts.
        ...(write.ev
          ? ([
              { type: write.ev.plugged ? "plugIn" : "unplug" },
              { type: "setEvReady", ready: write.ev.ready },
            ] as const)
          : []),
        ...inputsOfStatus(write.shown, operative, inSession),
      ];
    default:
      return [];
  }
}

/** The facts after `write`, which made `next` out of `record`. */
export function reduceFactsOfWrite(
  record: ConnectorRecord,
  write: ConnectorChange,
  next: ConnectorRecord,
): ConnectorFacts {
  if (write.kind === "restore" && typeof write.shown !== "string") {
    return {
      ...record.facts,
      ...write.shown,
      ...(write.ev && {
        cable: write.ev.plugged ? "plugged" : "unplugged",
        evReady: write.ev.ready,
      }),
    };
  }
  // The most frequent write by far, and one that moves no fact.
  if (write.kind === "transaction.patch") return record.facts;
  const phase = connectorPhaseOf(connectorViewOf(record));
  return inputsOf(write, next, phase).reduce(
    reduceConnectorFacts,
    record.facts,
  );
}

/** The status a connector shows, in the 1.6 terms the simulator speaks. */
export function shownStatusOf(record: ConnectorRecord): OCPPStatus {
  // Both name the nine statuses of OCPP 1.6 by their wire strings.
  return project16Status(connectorViewOf(record)) as OCPPStatus;
}

/** A status as its listeners hear of it. */
export interface StatusChange {
  readonly status: OCPPStatus;
  readonly previousStatus: OCPPStatus;
}

/**
 * The status `change` announces, after it made `now` out of `previous`; `null`
 * when it announces none. The same status twice is a report. A write of
 * `Charging` while the energy is held (2.0.1 E05.FR.02) shows `SuspendedEVSE`,
 * and says nothing when it already did. A connector that is `blocked` reports
 * that instead, as after a boot.
 */
export function statusChangeOf(
  previous: ConnectorRecord,
  change: ConnectorChange,
  now: ConnectorRecord,
): StatusChange | null {
  switch (change.kind) {
    case "status":
    case "report":
    case "withdraw":
    case "offer": {
      const status = shownStatusOf(now);
      const previousStatus = shownStatusOf(previous);
      return change.kind === "status" &&
        status !== change.status &&
        status === previousStatus &&
        connectorPhaseOf(connectorViewOf(now)) !== "blocked"
        ? null
        : { status, previousStatus };
    }
    case "blocked": {
      const status = shownStatusOf(now);
      const previousStatus = shownStatusOf(previous);
      return change.silent || status === previousStatus
        ? null
        : { status, previousStatus };
    }
    default:
      return null;
  }
}

/** What the kernel's projections read. */
export function connectorViewOf(record: ConnectorRecord): ConnectorView {
  return {
    ...record.facts,
    operative: record.availability === "Operative",
    blocked: record.blocked,
  };
}

/**
 * The 2.x `chargingState` of a transaction that is reported because somebody
 * asked (F06.FR.07) or because it goes on (E17.FR.14). With no cable in it is
 * `Idle` (ChargingStateEnumType: the EV is not connected).
 */
export function reportedChargingState(
  record: ConnectorRecord,
): TransactionChargingState {
  return project201ChargingState(record.facts);
}
