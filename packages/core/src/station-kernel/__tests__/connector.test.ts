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
  project201ChargingState,
  project201Status,
  type Status16,
  type Status201,
} from "../projections";

/** An offered connector with nothing going on. */
const offered: ConnectorFacts = {
  ...initialConnectorFacts(),
  withdrawn: false,
};
const view = (over: Partial<ConnectorView> = {}): ConnectorView => ({
  ...offered,
  operative: true,
  blocked: false,
  ...over,
});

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
      { operative: false, inSession: true, energyTransfer: "charging" },
      "inUse",
      "Charging",
      "Occupied",
    ],
    [
      "a fault during a session",
      { faulted: true, inSession: true, energyTransfer: "charging" },
      "faulted",
      "Faulted",
      "Faulted",
    ],
    [
      "withdrawn, with a cable and a reservation",
      { withdrawn: true, cable: "plugged", reserved: true },
      "unavailable",
      "Unavailable",
      "Unavailable",
    ],
    [
      "withdrawn during a session",
      { withdrawn: true, inSession: true, energyTransfer: "charging" },
      "unavailable",
      "Unavailable",
      "Unavailable",
    ],
    [
      "withdrawn with a fault",
      { withdrawn: true, faulted: true },
      "unavailable",
      "Unavailable",
      "Unavailable",
    ],
    [
      "energy without a session",
      { energyTransfer: "charging" },
      "inUse",
      "Charging",
      "Occupied",
    ],
    [
      "in use although inoperative",
      { operative: false, inoperativeOverridden: true, occupied: true },
      "occupied",
      "Preparing",
      "Occupied",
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
    const v = view({ inSession: true, energyTransfer });
    expect(project16Status(v)).toBe(s);
    expect(project201Status(v)).toBe("Occupied");
  });
});

describe("project201ChargingState", () => {
  it.each([
    ["charging", "plugged", "Charging"],
    ["suspendedEV", "plugged", "SuspendedEV"],
    ["suspendedEVSE", "plugged", "SuspendedEVSE"],
    ["idle", "plugged", "EVConnected"],
    ["idle", "unplugged", "Idle"],
    // A session begun by its id token can charge without a plug-in.
    ["charging", "unplugged", "Charging"],
  ] as const)("energy %s, cable %s: %s", (energyTransfer, cable, state) => {
    const facts = { ...initialConnectorFacts(), energyTransfer, cable };
    expect(project201ChargingState(facts)).toBe(state);
  });
});

describe("reduceConnectorFacts", () => {
  const run = (
    inputs: readonly ConnectorInput[],
    from: ConnectorFacts = offered,
  ) => inputs.reduce(reduceConnectorFacts, from);
  const statuses = (inputs: readonly ConnectorInput[]) => {
    let facts = offered;
    return inputs.map((input) => {
      facts = reduceConnectorFacts(facts, input);
      return project16Status(view(facts));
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
    expect(facts.inSession).toBe(true);
  });

  it("keeps a session through an unplug", () => {
    const facts = run([
      { type: "plugIn" },
      { type: "startSession" },
      { type: "unplug" },
    ]);
    expect(facts.cable).toBe("unplugged");
    expect(facts.inSession).toBe(true);
  });

  it("does not change on an input that means nothing now", () => {
    expect(reduceConnectorFacts(offered, { type: "endSession" })).toBe(offered);
    const open = run([{ type: "startSession" }]);
    expect(reduceConnectorFacts(open, { type: "vacate" })).toBe(open);
    expect(reduceConnectorFacts(open, { type: "startSession" })).toBe(open);
    expect(reduceConnectorFacts(open, { type: "finish" })).toBe(open);
  });

  it("ends a presence and a finished session with a vacate, not the cable", () => {
    const facts = run([
      { type: "occupy" },
      { type: "plugIn" },
      { type: "startSession" },
      { type: "endSession" },
      { type: "vacate" },
    ]);
    expect(facts).toEqual({
      ...offered,
      cable: "plugged",
      freedWithCable: true,
    });
    expect(reduceConnectorFacts(facts, { type: "unplug" })).toEqual(offered);
  });

  it("is free with a cable left in, until something happens at it", () => {
    expect(
      statuses([
        { type: "plugIn" },
        { type: "vacate" },
        { type: "occupy" },
        { type: "vacate" },
        { type: "plugIn" },
      ]),
    ).toEqual([
      "Preparing",
      "Available",
      "Preparing",
      "Available",
      "Preparing",
    ]);
  });

  it("keeps the energy flowing without a session when the cable goes", () => {
    expect(
      statuses([
        { type: "setEnergyTransfer", to: "charging" },
        { type: "unplug" },
      ]),
    ).toEqual(["Charging", "Charging"]);
  });

  it("asks a plugged-in EV for its readiness again at every cable change", () => {
    const paused = run([
      { type: "plugIn" },
      { type: "setEvReady", ready: false },
    ]);
    expect(paused.evReady).toBe(false);
    expect(run([{ type: "unplug" }], paused).evReady).toBe(true);
    expect(run([{ type: "plugIn" }], paused).evReady).toBe(true);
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

  it("shows what was there before when the station offers it again", () => {
    expect(
      statuses([{ type: "plugIn" }, { type: "withdraw" }, { type: "offer" }]),
    ).toEqual(["Preparing", "Unavailable", "Preparing"]);
  });

  it("finishes a presence that timed out, until the next one", () => {
    expect(
      statuses([{ type: "occupy" }, { type: "finish" }, { type: "occupy" }]),
    ).toEqual(["Preparing", "Finishing", "Preparing"]);
  });

  it("stays plain JSON", () => {
    const facts = run([{ type: "plugIn" }, { type: "startSession" }]);
    expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
  });
});
