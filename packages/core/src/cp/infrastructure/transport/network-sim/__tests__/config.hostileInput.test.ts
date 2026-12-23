import { describe, expect, it } from "vitest";
import { NETWORK_SIM_LIMITS, validateLayerConfig } from "../config";
import { expectInvalid } from "./configKit";

describe("validateLayerConfig", () => {
  it("rejects a stateful own rules getter without invoking it", () => {
    let reads = 0;
    const oversizedRules = Object.fromEntries(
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
                () => "x".repeat(NETWORK_SIM_LIMITS.maxActionLength),
              ),
            },
          },
        ],
      ),
    );
    const config = {
      get rules() {
        reads += 1;
        return reads === 1 ? {} : oversizedRules;
      },
    };

    expectInvalid(config, ["config.rules"]);
    expect(reads).toBe(0);
  });

  it("does not let an own toJSON getter shrink the measured size", () => {
    let reads = 0;
    const oversized = {
      rules: Object.fromEntries(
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
                  () => "x".repeat(NETWORK_SIM_LIMITS.maxActionLength),
                ),
              },
            },
          ],
        ),
      ),
    };
    Object.defineProperty(oversized, "toJSON", {
      configurable: true,
      get() {
        reads += 1;
        Reflect.deleteProperty(oversized, "toJSON");
        return () => ({});
      },
    });

    expectInvalid(oversized, ["config.toJSON"]);
    expect(reads).toBe(0);
  });

  it("rejects an accessor anywhere in the config without invoking it", () => {
    let invoked = false;
    const config = {
      rules: {
        latency: {
          type: "latency",
          delayMs: 0,
          match: {
            get actions() {
              invoked = true;
              return ["Heartbeat"];
            },
          },
        },
      },
    };

    expectInvalid(config, ["config.rules.latency.match.actions"]);
    expect(invoked).toBe(false);
  });

  it("rejects a nested accessor hidden beneath a non-enumerable property", () => {
    let invoked = false;
    const hidden = {
      get nested() {
        invoked = true;
        return {};
      },
    };
    const config = { rules: {} };
    Object.defineProperty(config, "hidden", {
      configurable: true,
      enumerable: false,
      value: hidden,
    });

    expectInvalid(config, ["config.hidden"]);
    expect(invoked).toBe(false);
  });

  it("rejects an accessor beneath a symbol-keyed property", () => {
    let invoked = false;
    const hidden = {
      get nested() {
        invoked = true;
        return {};
      },
    };
    const config = { rules: {} };
    Object.defineProperty(config, Symbol("hidden"), {
      configurable: true,
      enumerable: true,
      value: hidden,
    });

    expectInvalid(config, ["Symbol(hidden)"]);
    expect(invoked).toBe(false);
  });

  it("rejects a setter-only own property", () => {
    const config = {};
    Object.defineProperty(config, "rules", {
      configurable: true,
      enumerable: true,
      set(_value: unknown) {},
    });

    expectInvalid(config, ["config.rules"]);
  });

  it("rejects accessors at every config nesting level without invoking them", () => {
    const cases = [
      {
        path: "config.rules",
        makeValue: (markInvoked: () => void) => ({
          get rules() {
            markInvoked();
            return {};
          },
        }),
      },
      {
        path: "config.rules.latency",
        makeValue: (markInvoked: () => void) => ({
          rules: {
            get latency() {
              markInvoked();
              return null;
            },
          },
        }),
      },
      {
        path: "config.rules.latency.delayMs",
        makeValue: (markInvoked: () => void) => ({
          rules: {
            latency: {
              type: "latency",
              get delayMs() {
                markInvoked();
                return 0;
              },
            },
          },
        }),
      },
      {
        path: "config.rules.latency.match.actions",
        makeValue: (markInvoked: () => void) => ({
          rules: {
            latency: {
              type: "latency",
              delayMs: 0,
              match: {
                get actions() {
                  markInvoked();
                  return ["Heartbeat"];
                },
              },
            },
          },
        }),
      },
      {
        path: "config.rules.latency.match.actions[0]",
        makeValue: (markInvoked: () => void) => {
          const actions = ["Heartbeat"];
          Object.defineProperty(actions, "0", {
            configurable: true,
            enumerable: true,
            get() {
              markInvoked();
              return "Heartbeat";
            },
          });
          return {
            rules: {
              latency: {
                type: "latency",
                delayMs: 0,
                match: { actions },
              },
            },
          };
        },
      },
    ];

    for (const { path, makeValue } of cases) {
      let invoked = false;
      expectInvalid(
        makeValue(() => {
          invoked = true;
        }),
        [path],
      );
      expect(invoked).toBe(false);
    }
  });

  it("rejects sparse match.actions arrays", () => {
    const actions = ["Heartbeat"];
    delete actions[0];

    expectInvalid(
      {
        rules: {
          latency: {
            type: "latency",
            delayMs: 0,
            match: { actions },
          },
        },
      },
      ["actions[0]"],
    );
  });

  it("rejects huge match.actions lengths before allocation", () => {
    const actions: string[] = [];
    actions.length = 1_000_000_000;

    expectInvalid(
      {
        rules: {
          latency: {
            type: "latency",
            delayMs: 0,
            match: { actions },
          },
        },
      },
      ["actions.length"],
    );
  });

  it("does not observe inherited numeric getters for array holes", () => {
    const indexDescriptor = Object.getOwnPropertyDescriptor(
      Object.prototype,
      "0",
    );
    let observed = false;
    let result: ReturnType<typeof validateLayerConfig>;

    try {
      Object.defineProperty(Object.prototype, "0", {
        configurable: true,
        get() {
          observed = true;
          return "inherited";
        },
        set(this: object, value: unknown) {
          Object.defineProperty(this, "0", {
            configurable: true,
            enumerable: true,
            value,
            writable: true,
          });
        },
      });
      const actions = ["Heartbeat"];
      delete actions[0];
      result = validateLayerConfig({
        rules: {
          latency: {
            type: "latency",
            delayMs: 0,
            match: { actions },
          },
        },
      });
    } finally {
      if (indexDescriptor === undefined) {
        delete (Object.prototype as { 0?: unknown })[0];
      } else {
        Object.defineProperty(Object.prototype, "0", indexDescriptor);
      }
    }

    expect(result!.ok).toBe(false);
    expect(observed).toBe(false);
  });

  it("does not let an inherited toJSON bypass the serialized-size cap", () => {
    const toJSONDescriptor = Object.getOwnPropertyDescriptor(
      Object.prototype,
      "toJSON",
    );
    const oversized = {
      rules: Object.fromEntries(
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
                  () => "x".repeat(NETWORK_SIM_LIMITS.maxActionLength),
                ),
              },
            },
          ],
        ),
      ),
    };

    expect(
      new TextEncoder().encode(JSON.stringify(oversized)).byteLength,
    ).toBeGreaterThan(NETWORK_SIM_LIMITS.maxSerializedBytes);

    try {
      Object.defineProperty(Object.prototype, "toJSON", {
        configurable: true,
        value: () => ({}),
      });
      expectInvalid(oversized, ["serialized"]);
    } finally {
      if (toJSONDescriptor === undefined) {
        delete (Object.prototype as { toJSON?: unknown }).toJSON;
      } else {
        Object.defineProperty(Object.prototype, "toJSON", toJSONDescriptor);
      }
    }
  });

  it("rejects bigint before a polluted BigInt.toJSON can materialize data", () => {
    const toJSONDescriptor = Object.getOwnPropertyDescriptor(
      BigInt.prototype,
      "toJSON",
    );
    let materializations = 0;

    try {
      Object.defineProperty(BigInt.prototype, "toJSON", {
        configurable: true,
        value: () => {
          materializations += 1;
          return "x".repeat(90_000);
        },
      });

      expectInvalid({ rules: {}, seed: 1n }, ["seed", "bigint"]);
      expect(materializations).toBe(0);
    } finally {
      if (toJSONDescriptor === undefined) {
        Reflect.deleteProperty(BigInt.prototype, "toJSON");
      } else {
        Object.defineProperty(BigInt.prototype, "toJSON", toJSONDescriptor);
      }
    }
  });

  it("rejects bigint in a rule field during the snapshot walk", () => {
    expectInvalid(
      {
        rules: {
          latency: {
            type: "latency",
            delayMs: 1n,
          },
        },
      },
      ["config.rules.latency.delayMs", "bigint"],
    );
  });

  it("rejects an undefined value instead of silently omitting it", () => {
    expectInvalid(
      {
        rules: {
          latency: {
            type: "latency",
            delayMs: undefined,
          },
        },
      },
      ["config.rules.latency.delayMs", "undefined"],
    );
  });

  it("rejects values that cannot be serialized", () => {
    const cyclic: { rules: object; self?: unknown } = { rules: {} };
    cyclic.self = cyclic;

    expectInvalid(cyclic, ["serialized"]);
    expectInvalid({ seed: 1n, rules: {} }, ["serialized", "seed"]);
  });

  it("collects all errors and never returns a partial config", () => {
    const result = validateLayerConfig({
      enabled: "yes",
      seed: -1,
      rules: {
        "": {
          type: "latency",
          delayMs: 120_001,
          match: { actions: [] },
          extra: true,
        },
        manual: {
          type: "manual-disconnect",
          reconnectDelayMs: -1,
          intervalMs: 1,
        },
      },
      unknown: true,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      for (const path of [
        "enabled",
        "seed",
        "unknown",
        "rules",
        "delayMs",
        "match.actions",
        "extra",
        "reconnectDelayMs",
        "intervalMs",
      ]) {
        expect(result.errors.some((error) => error.includes(path))).toBe(true);
      }
      expect("config" in result).toBe(false);
    }
  });
});
