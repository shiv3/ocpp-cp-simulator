import {
  reduceConnectorFacts,
  type ConnectorInput,
  type ConnectorView,
} from "../../../station-kernel/connectorMachine";
import type {
  ConnectorFacts,
  EnergyTransfer,
} from "../../../station-kernel/document";
import { OCPPStatus } from "../types/OcppTypes";
import type { ConnectorRecord, ConnectorWrite } from "./ConnectorRecord";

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
  facts: ConnectorFacts,
): readonly ConnectorInput[] {
  const inputs = ((): readonly ConnectorInput[] => {
    switch (status) {
      case OCPPStatus.Available:
        return [...RELEASED, { type: "vacate" }];
      case OCPPStatus.Preparing:
        return [...energy("idle"), { type: "occupy" }];
      case OCPPStatus.Charging:
        return energy("charging");
      case OCPPStatus.SuspendedEV:
        return energy("suspendedEV");
      case OCPPStatus.SuspendedEVSE:
        return energy("suspendedEVSE");
      case OCPPStatus.Finishing:
        return [...RELEASED, { type: "finish" }];
      case OCPPStatus.Reserved:
        return [
          { type: "offer" },
          { type: "clearFault" },
          { type: "vacate" },
          { type: "reserve" },
        ];
      case OCPPStatus.Faulted:
        return [{ type: "offer" }, { type: "raiseFault" }];
      case OCPPStatus.Unavailable:
        return [
          { type: "clearFault" },
          { type: "endReservation" },
          // Inoperative explains it; anything else is the station's doing.
          {
            type:
              operative || facts.inSession || facts.energyTransfer !== "idle"
                ? "withdraw"
                : "offer",
          },
        ];
    }
  })();
  return [
    ...inputs,
    {
      type: "overrideInoperative",
      on: !operative && status !== OCPPStatus.Unavailable,
    },
  ];
}

function sessionInput(record: ConnectorRecord): ConnectorInput {
  return record.transaction && record.transaction.stopTime === null
    ? { type: "startSession" }
    : { type: "endSession" };
}

function inputsOf(
  write: ConnectorWrite,
  next: ConnectorRecord,
  facts: ConnectorFacts,
): readonly ConnectorInput[] {
  const operative = next.availability === "Operative";
  switch (write.kind) {
    case "status":
      return [
        ...inputsOfStatus(write.status, operative, facts),
        // The offer is suspended for as long as the EV side is (#488).
        ...(write.status === OCPPStatus.SuspendedEV
          ? []
          : ([{ type: "suspendEnergyOffer", on: false }] as const)),
      ];
    case "availability":
      return [{ type: "overrideInoperative", on: false }];
    case "transaction.set":
    case "transaction.patch":
      return [sessionInput(next)];
    case "cable":
      return [{ type: write.plugged ? "plugIn" : "unplug" }];
    case "evReady":
      return [{ type: "setEvReady", ready: write.ready }];
    case "energyOffer":
      return [{ type: "suspendEnergyOffer", on: write.suspended }];
    case "energyHold":
      return [{ type: "holdEnergy", on: write.held }];
    case "restore":
      return [
        sessionInput(next),
        // Before the status, which says whether a cable that is in counts.
        ...(write.ev
          ? ([
              { type: write.ev.plugged ? "plugIn" : "unplug" },
              { type: "setEvReady", ready: write.ev.ready },
            ] as const)
          : []),
        ...inputsOfStatus(write.status, operative, facts),
      ];
    default:
      return [];
  }
}

/**
 * The facts of `next`, the record `write` produced (docs/analyses/station-core.md,
 * M2 and M3). The status is still what everything reads as such; the facts
 * follow it, and their OCPP 1.6 projection must give it back.
 */
export function reduceFactsOfWrite(
  facts: ConnectorFacts,
  write: ConnectorWrite,
  next: ConnectorRecord,
): ConnectorFacts {
  return inputsOf(write, next, facts).reduce(reduceConnectorFacts, facts);
}

/** What the kernel's projections read. */
export function connectorViewOf(record: ConnectorRecord): ConnectorView {
  return { ...record.facts, operative: record.availability === "Operative" };
}
