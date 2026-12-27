import { describe, expect, test } from "bun:test";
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
});
