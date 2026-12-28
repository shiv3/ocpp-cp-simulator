import { describe, expect, test } from "bun:test";
import {
  chargerCapabilitiesProblem,
  withDefaultConnectors,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargerCapabilities";
import { readCapabilities } from "../httpCreateBodyFields";
import { restoreChargerCapabilities } from "../registry/rowMapping";

/** A `chargerCapabilities` block that only seeds configuration (no
 *  `connectors`) is taken on create and put back from a stored row. */
const seed = {
  configuration: {
    keys: [{ key: "AuthorizeBeforeLocalStart", value: false }],
  },
};

describe("chargerCapabilities without connectors", () => {
  test("the create body takes it, connectors default to none", () => {
    const { chargerCapabilities } = readCapabilities({
      chargerCapabilities: seed,
    });
    expect(chargerCapabilities?.connectors).toEqual([]);
    expect(chargerCapabilities?.configuration).toEqual(seed.configuration);
  });

  test("a stored row puts it back", () => {
    const restored = restoreChargerCapabilities(JSON.stringify(seed));
    expect(restored).toEqual({
      chargerCapabilities: { connectors: [], ...seed },
    });
  });

  test("a block that is not an object is still refused", () => {
    expect(() => readCapabilities({ chargerCapabilities: [] })).toThrow(
      /must be an object/,
    );
  });

  test("connectors: undefined is the same as left out", () => {
    const { chargerCapabilities } = readCapabilities({
      chargerCapabilities: { ...seed, connectors: undefined },
    });
    expect(chargerCapabilities?.connectors).toEqual([]);
    expect(withDefaultConnectors({ connectors: undefined, ...seed })).toEqual({
      connectors: [],
      ...seed,
    });
  });

  test("connectors: null is still refused, over the body and in a stored row", () => {
    expect(() =>
      readCapabilities({ chargerCapabilities: { ...seed, connectors: null } }),
    ).toThrow(/connectors must be an array/);
    expect(
      restoreChargerCapabilities(JSON.stringify({ ...seed, connectors: null })),
    ).toEqual({});
    expect(chargerCapabilitiesProblem({ connectors: null })).toBe(
      "chargerCapabilities.connectors must be an array",
    );
  });
});
