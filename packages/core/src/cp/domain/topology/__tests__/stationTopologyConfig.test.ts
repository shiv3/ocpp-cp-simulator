import { describe, expect, it } from "vitest";
import { StationTopology } from "../StationTopology";
import {
  stationTopologyOf,
  stationTopologyProblem,
  type StationTopologyConfig,
} from "../stationTopologyConfig";

const TWO_ON_ONE: StationTopologyConfig = {
  evses: [
    { connectors: [{ connectorType: "cCCS2" }, { connectorType: "cG105" }] },
    { connectors: [{ connectorType: "sType2" }] },
  ],
};

describe("stationTopologyOf", () => {
  it("numbers the domain connectors across the EVSEs, in order", () => {
    const topology = stationTopologyOf(TWO_ON_ONE, 3);
    expect(topology.isIdentity).toBe(false);
    expect(topology.evseIds).toEqual([1, 2]);
    expect(topology.connectorsOf(1)).toEqual([1, 2]);
    expect(topology.connectorsOf(2)).toEqual([3]);
    expect(topology.addressOf(2)).toEqual({
      scope: "connector",
      evseId: 1,
      connectorId: 2,
    });
    expect(topology.addressOf(3)).toEqual({
      scope: "connector",
      evseId: 2,
      connectorId: 1,
    });
    expect(topology.connectorAt(1, 2)).toBe(2);
    expect(topology.connectorAt(2, 2)).toBeUndefined();
    expect(topology.siblingsOf(1)).toEqual([2]);
    expect(topology.siblingsOf(3)).toEqual([]);
    expect(topology.specOf(2)).toEqual({ connectorType: "cG105" });
  });

  it("a one-connector-per-EVSE config behaves as the identity topology", () => {
    const config: StationTopologyConfig = {
      evses: [{ connectors: [{}] }, { connectors: [{}] }, { connectors: [{}] }],
    };
    const topology = stationTopologyOf(config, 3);
    const identity = StationTopology.identity(3);
    expect(topology.isIdentity).toBe(true);
    for (let k = 0; k <= 4; k++) {
      expect(topology.addressOf(k)).toEqual(identity.addressOf(k));
      expect(topology.evseOf(k)).toEqual(identity.evseOf(k));
    }
  });

  it("is the 1:1 station without a config", () => {
    expect(stationTopologyOf(undefined, 2)).toEqual(
      StationTopology.identity(2),
    );
  });

  it("throws what stationTopologyProblem reports", () => {
    expect(() => stationTopologyOf(TWO_ON_ONE, 2)).toThrow(
      "topology has 3 connectors but the station has 2",
    );
  });
});

describe("stationTopologyProblem", () => {
  it("accepts a topology that covers the station", () => {
    expect(stationTopologyProblem(TWO_ON_ONE, 3)).toBeNull();
  });

  it.each([
    [null, "topology must be an object"],
    [[], "topology must be an object"],
    [{}, "topology.evses must be an array"],
    [{ evses: [null] }, "topology.evses[0] must be an object"],
    [
      { evses: [{ connectors: [] }] },
      "topology.evses[0].connectors must be a non-empty array",
    ],
    [
      { evses: [{ connectors: [1] }] },
      "topology.evses[0].connectors[0] must be an object",
    ],
    [
      { evses: [{ connectors: [{ connectorType: "" }] }] },
      "topology.evses[0].connectors[0].connectorType must be 1-20 letters, digits or dashes",
    ],
    [
      { evses: [{ connectors: [{ connectorType: "x".repeat(21) }] }] },
      "topology.evses[0].connectors[0].connectorType must be 1-20 letters, digits or dashes",
    ],
    [
      { evses: [{ connectors: Array.from({ length: 9 }, () => ({})) }] },
      "topology.evses[0] has more than 8 connectors",
    ],
  ])("rejects %j", (value, message) => {
    expect(stationTopologyProblem(value, 1)).toBe(message);
  });

  it("rejects a topology that hides or invents a connector", () => {
    expect(stationTopologyProblem(TWO_ON_ONE, 4)).toBe(
      "topology has 3 connectors but the station has 4",
    );
    expect(stationTopologyProblem({ evses: [] }, 1)).toBe(
      "topology has 0 connectors but the station has 1",
    );
  });
});
