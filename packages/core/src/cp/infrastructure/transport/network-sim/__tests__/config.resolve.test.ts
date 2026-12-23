import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deriveSeed32 } from "../../../../shared/SeededRng";
import {
  resolveNetworkSimConfig,
  validateLayerConfig,
  type NetworkSimLayerConfig,
} from "../config";
import { expectInvalid } from "./configKit";

describe("resolveNetworkSimConfig", () => {
  const layer = (
    value: Partial<NetworkSimLayerConfig> = {},
  ): NetworkSimLayerConfig => ({
    ...value,
    rules: value.rules ?? Object.create(null),
  });

  it("uses the enabled fallback chain and defaults to false", () => {
    expect(resolveNetworkSimConfig(null, null, "CP-1").enabled).toBe(false);
    expect(
      resolveNetworkSimConfig(layer({ enabled: true }), null, "CP-1").enabled,
    ).toBe(true);
    expect(
      resolveNetworkSimConfig(
        layer({ enabled: true }),
        layer({ enabled: false }),
        "CP-1",
      ).enabled,
    ).toBe(false);
  });

  it("derives charger-specific seeds from the global seed default", () => {
    expect(resolveNetworkSimConfig(null, null, "CP-A").seed).toBe(
      deriveSeed32(1, "CP-A"),
    );
    expect(
      resolveNetworkSimConfig(layer({ seed: 42 }), null, "CP-A").seed,
    ).toBe(deriveSeed32(42, "CP-A"));

    const first = resolveNetworkSimConfig(layer({ seed: 42 }), null, "CP-A");
    const second = resolveNetworkSimConfig(layer({ seed: 42 }), null, "CP-B");
    expect(first.seed).not.toBe(second.seed);
  });

  it("uses an explicit per-charger seed without derivation", () => {
    expect(
      resolveNetworkSimConfig(layer({ seed: 42 }), layer({ seed: 0 }), "CP-A")
        .seed,
    ).toBe(0);
    expect(
      resolveNetworkSimConfig(layer({ seed: 42 }), layer({ seed: 123 }), "CP-A")
        .seed,
    ).toBe(123);
    expect(
      resolveNetworkSimConfig(null, layer({ seed: 123 }), "CP-A").seed,
    ).toBe(resolveNetworkSimConfig(null, layer({ seed: 123 }), "CP-B").seed);
  });

  it("merges rules by key with per-charger overrides", () => {
    const globalRule = { type: "latency" as const, delayMs: 100 };
    const overriddenRule = {
      type: "manual-disconnect" as const,
      reconnectDelayMs: 200,
    };
    const chargerRule = {
      type: "periodic-disconnect" as const,
      intervalMs: 1_000,
      reconnectDelayMs: 300,
    };

    const resolved = resolveNetworkSimConfig(
      layer({ rules: { shared: globalRule, globalOnly: globalRule } }),
      layer({
        rules: { shared: overriddenRule, chargerOnly: chargerRule },
      }),
      "CP-A",
    );

    expect(resolved.rules).toEqual({
      shared: overriddenRule,
      globalOnly: globalRule,
      chargerOnly: chargerRule,
    });
    expect(Object.getPrototypeOf(resolved.rules)).toBeNull();
  });

  it("deletes inherited rules with null and treats missing targets as no-ops", () => {
    const inherited = { type: "latency" as const, delayMs: 100 };
    const resolved = resolveNetworkSimConfig(
      layer({ rules: { inherited } }),
      layer({ rules: { inherited: null, alreadyGone: null } }),
      "CP-A",
    );

    expect(resolved.rules).toEqual({});
    expect(Object.getPrototypeOf(resolved.rules)).toBeNull();
  });

  it("throws when the defensive resolved-rule invariant is exceeded", () => {
    const makeRules = (prefix: string, count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `${prefix}-${index}`,
          { type: "latency" as const, delayMs: 0 },
        ]),
      );

    expect(() =>
      resolveNetworkSimConfig(
        layer({ rules: makeRules("global", 33) }),
        layer({ rules: makeRules("charger", 32) }),
        "CP-A",
      ),
    ).toThrow(/64/);
  });
});

describe("the documented rule example (#497)", () => {
  const doc = readFileSync(
    new URL(
      "../../../../../../../../docs/concepts/network-simulation.md",
      import.meta.url,
    ),
    "utf8",
  );
  const section = doc.slice(doc.indexOf("## Rule schema and example"));
  const example = /```json\n([\s\S]*?)\n```/.exec(section)?.[1];

  it("is a layer config the daemon accepts", () => {
    expect(example).toBeDefined();
    expect(validateLayerConfig(JSON.parse(example!))).toEqual(
      expect.objectContaining({ ok: true }),
    );
  });

  it("rejects a field a rule does not have, such as messageType", () => {
    expectInvalid(
      {
        enabled: true,
        rules: {
          lag: { type: "latency", delayMs: 300, messageType: "CALL" },
        },
      },
      ["config.rules.lag.messageType: unknown field"],
    );
  });
});
