import { describe, expect, it } from "vitest";
import { NETWORK_SIM_LIMITS } from "../config";
import { expectInvalid, expectValid } from "./configKit";

describe("validateLayerConfig", () => {
  it("enforces required fields for each union member", () => {
    expectInvalid(
      {
        rules: {
          latency: { type: "latency" },
          manual: { type: "manual-disconnect" },
          periodicInterval: {
            type: "periodic-disconnect",
            reconnectDelayMs: 0,
          },
          periodicReconnect: {
            type: "periodic-disconnect",
            intervalMs: 1,
          },
        },
      },
      [
        "rules.latency.delayMs",
        "rules.manual.reconnectDelayMs",
        "rules.periodicInterval.intervalMs",
        "rules.periodicReconnect.reconnectDelayMs",
      ],
    );
  });

  it("rejects invalid discriminators and directions", () => {
    expectInvalid(
      {
        rules: {
          missing: { delayMs: 0 },
          unknown: { type: "disconnect", reconnectDelayMs: 0 },
          direction: {
            type: "latency",
            direction: "sideways",
            delayMs: 0,
          },
        },
      },
      ["rules.missing.type", "rules.unknown.type", "direction"],
    );
  });

  it("rejects unknown fields at the config, rule, and match levels", () => {
    expectInvalid(
      {
        enabled: false,
        rules: {
          latency: {
            type: "latency",
            delayMs: 0,
            extraRuleField: true,
            match: {
              actions: ["Heartbeat"],
              extraMatchField: true,
            },
          },
        },
        extraConfigField: true,
      },
      ["extraConfigField", "extraRuleField", "extraMatchField"],
    );
  });

  it("requires plain objects and the rules field", () => {
    expectInvalid(null);
    expectInvalid([]);
    expectInvalid({});
    expectInvalid({ rules: [] }, ["rules"]);
    expectInvalid({ enabled: "true", rules: {} }, ["enabled"]);
    expectInvalid({ rules: { bad: "rule" } }, ["rules.bad"]);
  });

  it("enforces rule id constraints and rejects dangerous keys", () => {
    const dangerousRules = JSON.parse(
      '{"__proto__":null,"constructor":null,"prototype":null}',
    ) as unknown;

    expectValid({
      rules: {
        ["x".repeat(NETWORK_SIM_LIMITS.maxIdLength)]: null,
      },
    });
    expectInvalid({ rules: { "": null } }, ["rules"]);
    expectInvalid(
      { rules: { ["x".repeat(NETWORK_SIM_LIMITS.maxIdLength + 1)]: null } },
      ["rules"],
    );
    expectInvalid({ rules: dangerousRules }, [
      "__proto__",
      "constructor",
      "prototype",
    ]);
  });

  it("enforces match.actions constraints", () => {
    expectValid({
      rules: {
        exactLimits: {
          type: "latency",
          delayMs: 0,
          match: {
            actions: Array.from({ length: NETWORK_SIM_LIMITS.maxActions }, () =>
              "x".repeat(NETWORK_SIM_LIMITS.maxActionLength),
            ),
          },
        },
      },
    });
    expectInvalid(
      {
        rules: {
          notArray: {
            type: "latency",
            delayMs: 0,
            match: { actions: "Heartbeat" },
          },
          empty: {
            type: "latency",
            delayMs: 0,
            match: { actions: [] },
          },
          emptyAction: {
            type: "latency",
            delayMs: 0,
            match: { actions: [""] },
          },
          nonStringAction: {
            type: "latency",
            delayMs: 0,
            match: { actions: [42] },
          },
          longAction: {
            type: "latency",
            delayMs: 0,
            match: {
              actions: ["x".repeat(NETWORK_SIM_LIMITS.maxActionLength + 1)],
            },
          },
        },
      },
      [
        "notArray.match.actions",
        "empty.match.actions",
        "emptyAction.match.actions[0]",
        "nonStringAction.match.actions[0]",
        "longAction.match.actions[0]",
      ],
    );
    expectInvalid(
      {
        rules: {
          tooMany: {
            type: "latency",
            delayMs: 0,
            match: {
              actions: Array.from(
                { length: NETWORK_SIM_LIMITS.maxActions + 1 },
                () => "a",
              ),
            },
          },
        },
      },
      ["tooMany.match.actions.length"],
    );
  });

  it("accepts exactly 32 rules and rejects 33", () => {
    const makeRules = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`rule-${index}`, null]),
      );

    expectValid({ rules: makeRules(NETWORK_SIM_LIMITS.maxRulesPerLayer) });
    expectInvalid({
      rules: makeRules(NETWORK_SIM_LIMITS.maxRulesPerLayer + 1),
    });
  });

  it("accepts the maximal legal node shape with 32 rules and 64 actions each", () => {
    const rules = Object.fromEntries(
      Array.from(
        { length: NETWORK_SIM_LIMITS.maxRulesPerLayer },
        (_, ruleIndex) => [
          `rule-${ruleIndex}`,
          {
            type: "latency",
            direction: "both",
            match: {
              actions: Array.from(
                { length: NETWORK_SIM_LIMITS.maxActions },
                () => "a",
              ),
            },
            delayMs: NETWORK_SIM_LIMITS.maxDelayMs,
            jitterMs: NETWORK_SIM_LIMITS.maxDelayMs,
          },
        ],
      ),
    );

    expectValid({ enabled: true, seed: 4_294_967_295, rules });
  });

  it(
    "rejects a deeply shared DAG without expanding its serialization",
    { timeout: 1_000 },
    () => {
      let shared: Record<string, unknown> = { leaf: "x" };
      for (let depth = 0; depth < 30; depth += 1) {
        shared = { left: shared, right: shared };
      }

      expectInvalid({ rules: {}, unknown: shared }, ["snapshot nesting"]);
    },
  );

  it("re-counts shared children toward the running byte cap", () => {
    let shared: Record<string, unknown> = { leaf: "x".repeat(1_100) };
    for (let depth = 0; depth < 6; depth += 1) {
      shared = { left: shared, right: shared };
    }

    expectInvalid({ rules: {}, unknown: shared }, ["serialized"]);
  });

  it("rejects a deeply nested unique chain during the snapshot walk", () => {
    let chain: Record<string, unknown> = {};
    for (
      let depth = 0;
      depth <= NETWORK_SIM_LIMITS.maxSnapshotDepth;
      depth += 1
    ) {
      chain = { child: chain };
    }

    expectInvalid({ rules: {}, unknown: chain }, ["snapshot nesting"]);
  });

  it("rejects node-count overflow during the snapshot walk", () => {
    const nodes = Object.fromEntries(
      Array.from(
        { length: NETWORK_SIM_LIMITS.maxSnapshotNodes },
        (_, index) => [index.toString(36), {}],
      ),
    );

    expectInvalid({ rules: {}, unknown: nodes }, ["snapshot", "nodes"]);
  });

  it("rejects a very wide object before scanning its property descriptors", () => {
    // One key past the cap is enough: the proof is that no descriptor is
    // read, not how long the rejection takes (#473).
    const wide = Object.fromEntries(
      Array.from(
        { length: NETWORK_SIM_LIMITS.maxSnapshotNodes + 1 },
        (_, index) => [index.toString(36), null],
      ),
    );
    let descriptorReads = 0;
    const observedWide = new Proxy(wide, {
      getOwnPropertyDescriptor(target, key) {
        descriptorReads += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });

    expectInvalid({ rules: {}, unknown: observedWide }, ["snapshot", "nodes"]);

    expect(descriptorReads).toBe(0);
  });

  it("measures the serialized cap in UTF-8 bytes near the boundary", () => {
    const rules = Object.fromEntries(
      Array.from(
        { length: NETWORK_SIM_LIMITS.maxRulesPerLayer },
        (_, ruleIndex) => [
          `rule-${ruleIndex}`,
          {
            type: "latency",
            delayMs: 0,
            match: {
              actions: Array.from(
                { length: NETWORK_SIM_LIMITS.maxActions },
                () => "a",
              ),
            },
          },
        ],
      ),
    );
    const withinLimit = { rules };
    const actions = Object.values(rules).flatMap((rule) =>
      rule.match.actions.map(
        (_, index) => [rule.match.actions, index] as const,
      ),
    );
    const encoder = new TextEncoder();
    // JSON.stringify does not escape "界", so each one adds exactly its UTF-8
    // width to the serialized size. Tracking that count instead of
    // re-serializing the whole config per character keeps this linear — the
    // quadratic version ran past the 5 s timeout under coverage.
    const charBytes = encoder.encode("界").byteLength;
    let bytes = encoder.encode(JSON.stringify(withinLimit)).byteLength;

    outer: for (const [actionList, index] of actions) {
      while (actionList[index].length < NETWORK_SIM_LIMITS.maxActionLength) {
        if (bytes + charBytes > NETWORK_SIM_LIMITS.maxSerializedBytes) {
          break outer;
        }
        actionList[index] += "界";
        bytes += charBytes;
      }
    }

    const withinBytes = encoder.encode(JSON.stringify(withinLimit)).byteLength;
    expect(withinBytes).toBeLessThanOrEqual(
      NETWORK_SIM_LIMITS.maxSerializedBytes,
    );
    expect(NETWORK_SIM_LIMITS.maxSerializedBytes - withinBytes).toBeLessThan(3);
    expectValid(withinLimit);

    const overLimit = structuredClone(withinLimit);
    overLimit.rules["rule-0"].match.actions[0] += "界";
    expect(
      encoder.encode(JSON.stringify(overLimit)).byteLength,
    ).toBeGreaterThan(NETWORK_SIM_LIMITS.maxSerializedBytes);
    expectInvalid(overLimit, ["serialized"]);
  });
});
