import { describe, expect, it } from "vitest";
import {
  connectorPhaseOf,
  reduceConnectorFacts,
  type ConnectorInput,
  type ConnectorPhase,
  type ConnectorView,
} from "../connectorMachine";
import { initialConnectorFacts, type ConnectorFacts } from "../document";
import {
  project16Status,
  project201Status,
  type Status16,
  type Status201,
} from "../projections";

const view = (over: Partial<ConnectorView> = {}): ConnectorView => ({
  ...initialConnectorFacts(),
  operative: true,
  ...over,
});
const session = (energyTransfer: "idle" | "charging") => ({ energyTransfer });

describe("connector phase and its projections", () => {
  const rows: Array<
    [string, Partial<ConnectorView>, ConnectorPhase, Status16, Status201]
  > = [
    ["nothing", {}, "free", "Available", "Available"],
    ["a cable", { cable: "plugged" }, "occupied", "Preparing", "Occupied"],
    ["a presence", { occupied: true }, "occupied", "Preparing", "Occupied"],
    [
      "an ended session",
      { finishing: true, cable: "plugged" },
      "finishing",
      "Finishing",
      "Occupied",
    ],
    ["a reservation", { reserved: true }, "reserved", "Reserved", "Reserved"],
    [
      "a cable at a reserved connector",
      { reserved: true, cable: "plugged" },
      "reserved",
      "Reserved",
      "Reserved",
    ],
    [
      "inoperative",
      { operative: false },
      "unavailable",
      "Unavailable",
      "Unavailable",
    ],
    [
      "inoperative, reserved, with a cable",
      { operative: false, reserved: true, cable: "plugged" },
      "unavailable",
      "Unavailable",
      "Unavailable",
    ],
    [
      "inoperative during a session",
      { operative: false, session: session("charging") },
      "inSession",
      "Charging",
      "Occupied",
    ],
    [
      "a fault during a session",
      { faulted: true, session: session("charging") },
      "faulted",
      "Faulted",
      "Faulted",
    ],
  ];
  it.each(rows)("%s", (_name, over, phase, s16, s201) => {
    expect(connectorPhaseOf(view(over))).toBe(phase);
    expect(project16Status(view(over))).toBe(s16);
    expect(project201Status(view(over))).toBe(s201);
  });

  it.each([
    ["idle", "Preparing"],
    ["charging", "Charging"],
    ["suspendedEV", "SuspendedEV"],
    ["suspendedEVSE", "SuspendedEVSE"],
  ] as const)("a session with energy %s is %s on 1.6", (energyTransfer, s) => {
    const v = view({ cable: "plugged", session: { energyTransfer } });
    expect(project16Status(v)).toBe(s);
    expect(project201Status(v)).toBe("Occupied");
  });
});

describe("reduceConnectorFacts", () => {
  const run = (
    inputs: readonly ConnectorInput[],
    from: ConnectorFacts = initialConnectorFacts(),
  ) => inputs.reduce(reduceConnectorFacts, from);
  const statuses = (inputs: readonly ConnectorInput[]) => {
    let facts = initialConnectorFacts();
    return inputs.map((input) => {
      facts = reduceConnectorFacts(facts, input);
      return project16Status({ ...facts, operative: true });
    });
  };

  it("walks a session from the plug-in to the unplug", () => {
    expect(
      statuses([
        { type: "plugIn" },
        { type: "startSession" },
        { type: "setEnergyTransfer", to: "charging" },
        { type: "setEnergyTransfer", to: "suspendedEV" },
        { type: "setEnergyTransfer", to: "charging" },
        { type: "endSession" },
        { type: "unplug" },
      ]),
    ).toEqual([
      "Preparing",
      "Preparing",
      "Charging",
      "SuspendedEV",
      "Charging",
      "Finishing",
      "Available",
    ]);
  });

  it("returns to the state behind a fault when it clears", () => {
    expect(
      statuses([
        { type: "plugIn" },
        { type: "raiseFault" },
        { type: "clearFault" },
      ]),
    ).toEqual(["Preparing", "Faulted", "Preparing"]);
  });

  it("starts a new session from finishing", () => {
    const facts = run([
      { type: "plugIn" },
      { type: "startSession" },
      { type: "endSession" },
      { type: "startSession" },
    ]);
    expect(facts.finishing).toBe(false);
    expect(facts.session).toEqual({ energyTransfer: "idle" });
  });

  it("keeps a session through an unplug", () => {
    const facts = run([
      { type: "plugIn" },
      { type: "startSession" },
      { type: "unplug" },
    ]);
    expect(facts.cable).toBe("unplugged");
    expect(facts.session).not.toBeNull();
  });

  it("does not change on an input that means nothing now", () => {
    const idle = initialConnectorFacts();
    expect(
      reduceConnectorFacts(idle, { type: "setEnergyTransfer", to: "charging" }),
    ).toBe(idle);
    expect(reduceConnectorFacts(idle, { type: "endSession" })).toBe(idle);
    const open = run([{ type: "startSession" }]);
    expect(reduceConnectorFacts(open, { type: "vacate" })).toBe(open);
    expect(reduceConnectorFacts(open, { type: "startSession" })).toBe(open);
  });

  it("ends a presence, a finished session and the cable with a vacate", () => {
    expect(
      run([
        { type: "occupy" },
        { type: "plugIn" },
        { type: "startSession" },
        { type: "endSession" },
        { type: "vacate" },
      ]),
    ).toEqual(initialConnectorFacts());
  });

  it("holds a reservation until it ends", () => {
    expect(
      statuses([
        { type: "reserve" },
        { type: "plugIn" },
        { type: "endReservation" },
      ]),
    ).toEqual(["Reserved", "Reserved", "Preparing"]);
  });

  it("stays plain JSON", () => {
    const facts = run([{ type: "plugIn" }, { type: "startSession" }]);
    expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
  });
});
