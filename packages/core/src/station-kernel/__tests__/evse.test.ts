import { describe, expect, it } from "vitest";
import { connectorPhaseOf } from "../connectorMachine";
import { initialConnectorFacts, type ConnectorFacts } from "../document";
import { takesEvse } from "../evse";
import { project16Status, project201Status } from "../projections";

const offered: ConnectorFacts = {
  ...initialConnectorFacts(),
  withdrawn: false,
};

describe("an EVSE with several connectors", () => {
  it.each<[string, Partial<ConnectorFacts>, boolean]>([
    ["nothing", {}, false],
    ["a cable", { cable: "plugged" }, true],
    [
      "a cable at a connector that was given back",
      { cable: "plugged", freedWithCable: true },
      false,
    ],
    ["somebody without a cable", { occupied: true }, true],
    ["a session", { inSession: true }, true],
    [
      "a session that does not show",
      { inSession: true, sessionHidden: true },
      true,
    ],
    ["energy without a session", { energyTransfer: "charging" }, true],
    ["a session that ended", { finishing: true }, true],
    ["a reservation", { reserved: true }, false],
    ["a fault", { faulted: true }, false],
    ["a fault with the cable in", { faulted: true, cable: "plugged" }, true],
  ])("is taken by %s: %#", (_what, facts, taken) => {
    expect(takesEvse({ ...offered, ...facts })).toBe(taken);
  });

  it.each<[string, Partial<ConnectorFacts>, boolean, string, string, string]>([
    ["free", {}, true, "blocked", "Unavailable", "Available"],
    ["reserved", { reserved: true }, true, "reserved", "Reserved", "Reserved"],
    ["faulted", { faulted: true }, true, "faulted", "Faulted", "Faulted"],
    ["Inoperative", {}, false, "unavailable", "Unavailable", "Unavailable"],
  ])(
    "shows the blocked connector that is %s",
    (_what, facts, operative, phase, v16, v201) => {
      const view = { ...offered, ...facts, operative, blocked: true };
      expect(connectorPhaseOf(view)).toBe(phase);
      expect(project16Status(view)).toBe(v16);
      expect(project201Status(view)).toBe(v201);
    },
  );
});
