import { afterEach, describe, expect, test } from "bun:test";
import { withDefaultConnectors } from "../../cp/domain/charge-point/ChargerCapabilities";
import { ConfigurationSeedError } from "../../cp/domain/charge-point/configurationSeed";
import { Rig } from "../goldenWire/rig";

/**
 * A blueprint can carry configuration values without a `connectors` block:
 * the starting value of `AuthorizeBeforeLocalStart` (a key of the simulator
 * itself) is one. What the seed refuses at build is unchanged.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const seeded = async (keys: unknown[], version: "1.6" | "2.0.1" = "1.6") => {
  const rig = await Rig.create({
    version,
    transportOptions: {
      chargerCapabilities: withDefaultConnectors({
        configuration: { keys },
      }),
    },
  });
  rigs.push(rig);
  return rig;
};

describe("configuration seed without connectors", () => {
  test("AuthorizeBeforeLocalStart=false is the starting value", async () => {
    const rig = await seeded([
      { key: "AuthorizeBeforeLocalStart", value: false },
    ]);
    expect(rig.cp.configuration.getBoolean("AuthorizeBeforeLocalStart")).toBe(
      false,
    );
  });

  test("a value that is not valid for a built-in key is refused, naming the key", async () => {
    await expect(
      seeded([{ key: "HeartbeatInterval", value: "abc" }]),
    ).rejects.toThrow(/HeartbeatInterval/);
    await expect(
      seeded([{ key: "HeartbeatInterval", value: "abc" }]),
    ).rejects.toBeInstanceOf(ConfigurationSeedError);
  });

  test("a secret is not taken from the seed", async () => {
    await expect(
      seeded([{ key: "AuthorizationKey", value: "0123456789abcdef" }]),
    ).rejects.toThrow(/AuthorizationKey/);
  });
});
