import { describe, expect, it } from "vitest";
import {
  MAX_TIMER_MS,
  NETWORK_SIM_LIMITS,
  validateLayerConfig,
} from "../config";
import { expectInvalid, expectValid } from "./configKit";

describe("validateLayerConfig", () => {
  it("parses a complete config into null-prototype objects", () => {
    const config = expectValid({
      enabled: true,
      seed: 4_294_967_295,
      rules: {
        latency: {
          type: "latency",
          direction: "both",
          match: { actions: ["BootNotification"] },
          delayMs: 120_000,
          jitterMs: 0,
        },
        manual: {
          type: "manual-disconnect",
          reconnectDelayMs: 120_000,
        },
        periodic: {
          type: "periodic-disconnect",
          intervalMs: MAX_TIMER_MS,
          intervalJitterMs: MAX_TIMER_MS,
          reconnectDelayMs: 0,
        },
        removed: null,
      },
    });

    expect(Object.getPrototypeOf(config)).toBeNull();
    expect(Object.getPrototypeOf(config.rules)).toBeNull();
    expect(Object.getPrototypeOf(config.rules.latency)).toBeNull();
    const latency = config.rules.latency;
    expect(latency?.type).toBe("latency");
    if (latency?.type === "latency") {
      expect(Object.getPrototypeOf(latency.match)).toBeNull();
    }
  });

  it("accepts every numeric lower and upper bound", () => {
    expectValid({
      seed: 0,
      rules: {
        latencyLower: { type: "latency", delayMs: 0, jitterMs: 0 },
        latencyUpper: {
          type: "latency",
          delayMs: NETWORK_SIM_LIMITS.maxDelayMs,
          jitterMs: NETWORK_SIM_LIMITS.maxDelayMs,
        },
        manualLower: {
          type: "manual-disconnect",
          reconnectDelayMs: 0,
        },
        manualUpper: {
          type: "manual-disconnect",
          reconnectDelayMs: NETWORK_SIM_LIMITS.maxDelayMs,
        },
        periodicLower: {
          type: "periodic-disconnect",
          intervalMs: 1,
          intervalJitterMs: 0,
          reconnectDelayMs: 0,
        },
        periodicUpper: {
          type: "periodic-disconnect",
          intervalMs: MAX_TIMER_MS,
          intervalJitterMs: MAX_TIMER_MS,
          reconnectDelayMs: NETWORK_SIM_LIMITS.maxDelayMs,
        },
      },
    });
    expectValid({ seed: 4_294_967_295, rules: {} });
  });

  it.each([
    ["seed below", { seed: -1, rules: {} }, "seed"],
    ["seed above", { seed: 4_294_967_296, rules: {} }, "seed"],
    [
      "delay below",
      { rules: { rule: { type: "latency", delayMs: -1 } } },
      "delayMs",
    ],
    [
      "delay above",
      { rules: { rule: { type: "latency", delayMs: 120_001 } } },
      "delayMs",
    ],
    [
      "jitter below",
      {
        rules: {
          rule: { type: "latency", delayMs: 0, jitterMs: -1 },
        },
      },
      "jitterMs",
    ],
    [
      "jitter above",
      {
        rules: {
          rule: { type: "latency", delayMs: 0, jitterMs: 120_001 },
        },
      },
      "jitterMs",
    ],
    [
      "reconnect below",
      {
        rules: {
          rule: { type: "manual-disconnect", reconnectDelayMs: -1 },
        },
      },
      "reconnectDelayMs",
    ],
    [
      "reconnect above",
      {
        rules: {
          rule: {
            type: "manual-disconnect",
            reconnectDelayMs: 120_001,
          },
        },
      },
      "reconnectDelayMs",
    ],
    [
      "interval below",
      {
        rules: {
          rule: {
            type: "periodic-disconnect",
            intervalMs: 0,
            reconnectDelayMs: 0,
          },
        },
      },
      "intervalMs",
    ],
    [
      "interval above",
      {
        rules: {
          rule: {
            type: "periodic-disconnect",
            intervalMs: MAX_TIMER_MS + 1,
            reconnectDelayMs: 0,
          },
        },
      },
      "intervalMs",
    ],
    [
      "interval jitter below",
      {
        rules: {
          rule: {
            type: "periodic-disconnect",
            intervalMs: 1,
            intervalJitterMs: -1,
            reconnectDelayMs: 0,
          },
        },
      },
      "intervalJitterMs",
    ],
    [
      "interval jitter above",
      {
        rules: {
          rule: {
            type: "periodic-disconnect",
            intervalMs: 1,
            intervalJitterMs: MAX_TIMER_MS + 1,
            reconnectDelayMs: 0,
          },
        },
      },
      "intervalJitterMs",
    ],
  ])("rejects the %s bound", (_name, value, path) => {
    expectInvalid(value, [path]);
  });

  it.each([
    ["NaN", Number.NaN],
    ["positive infinity", Number.POSITIVE_INFINITY],
    ["negative infinity", Number.NEGATIVE_INFINITY],
    ["a fraction", 1.5],
    ["a numeric string", "1"],
  ])("rejects %s for every numeric field", (_name, invalidNumber) => {
    expectInvalid(
      {
        seed: invalidNumber,
        rules: {
          latency: {
            type: "latency",
            delayMs: invalidNumber,
            jitterMs: invalidNumber,
          },
          manual: {
            type: "manual-disconnect",
            reconnectDelayMs: invalidNumber,
          },
          periodic: {
            type: "periodic-disconnect",
            intervalMs: invalidNumber,
            intervalJitterMs: invalidNumber,
            reconnectDelayMs: invalidNumber,
          },
        },
      },
      [
        "seed",
        "delayMs",
        "jitterMs",
        "reconnectDelayMs",
        "intervalMs",
        "intervalJitterMs",
      ],
    );
  });

  it.each([
    ["seed", { seed: -0, rules: {} }, "seed"],
    [
      "delayMs",
      { rules: { rule: { type: "latency", delayMs: -0 } } },
      "delayMs",
    ],
    [
      "jitterMs",
      {
        rules: {
          rule: { type: "latency", delayMs: 0, jitterMs: -0 },
        },
      },
      "jitterMs",
    ],
    [
      "reconnectDelayMs",
      {
        rules: {
          rule: { type: "manual-disconnect", reconnectDelayMs: -0 },
        },
      },
      "reconnectDelayMs",
    ],
    [
      "intervalMs",
      {
        rules: {
          rule: {
            type: "periodic-disconnect",
            intervalMs: -0,
            reconnectDelayMs: 0,
          },
        },
      },
      "intervalMs",
    ],
    [
      "intervalJitterMs",
      {
        rules: {
          rule: {
            type: "periodic-disconnect",
            intervalMs: 1,
            intervalJitterMs: -0,
            reconnectDelayMs: 0,
          },
        },
      },
      "intervalJitterMs",
    ],
  ])("rejects negative zero for %s", (_name, value, path) => {
    expectInvalid(value, [path]);
  });

  describe("with a polluted Object.prototype", () => {
    it("ignores inherited rule discriminators", () => {
      const typeDescriptor = Object.getOwnPropertyDescriptor(
        Object.prototype,
        "type",
      );

      try {
        Object.defineProperty(Object.prototype, "type", {
          configurable: true,
          value: "latency",
        });

        expectInvalid(JSON.parse('{"rules":{"inherited":{}}}'), [
          "inherited.type",
        ]);
      } finally {
        if (typeDescriptor === undefined) {
          delete (Object.prototype as { type?: unknown }).type;
        } else {
          Object.defineProperty(Object.prototype, "type", typeDescriptor);
        }
      }
    });

    it("ignores an inherited latency delayMs", () => {
      const delayDescriptor = Object.getOwnPropertyDescriptor(
        Object.prototype,
        "delayMs",
      );

      try {
        Object.defineProperty(Object.prototype, "delayMs", {
          configurable: true,
          value: 7,
        });

        expectInvalid(
          {
            rules: {
              inherited: { type: "latency" },
            },
          },
          ["inherited.delayMs"],
        );
      } finally {
        if (delayDescriptor === undefined) {
          delete (Object.prototype as { delayMs?: unknown }).delayMs;
        } else {
          Object.defineProperty(Object.prototype, "delayMs", delayDescriptor);
        }
      }
    });

    it("ignores inherited required disconnect fields", () => {
      const intervalDescriptor = Object.getOwnPropertyDescriptor(
        Object.prototype,
        "intervalMs",
      );
      const reconnectDescriptor = Object.getOwnPropertyDescriptor(
        Object.prototype,
        "reconnectDelayMs",
      );

      try {
        Object.defineProperty(Object.prototype, "intervalMs", {
          configurable: true,
          value: 1,
        });
        Object.defineProperty(Object.prototype, "reconnectDelayMs", {
          configurable: true,
          value: 0,
        });

        expectInvalid(
          {
            rules: {
              manual: { type: "manual-disconnect" },
              periodic: { type: "periodic-disconnect" },
            },
          },
          [
            "manual.reconnectDelayMs",
            "periodic.intervalMs",
            "periodic.reconnectDelayMs",
          ],
        );
      } finally {
        if (intervalDescriptor === undefined) {
          delete (Object.prototype as { intervalMs?: unknown }).intervalMs;
        } else {
          Object.defineProperty(
            Object.prototype,
            "intervalMs",
            intervalDescriptor,
          );
        }
        if (reconnectDescriptor === undefined) {
          delete (Object.prototype as { reconnectDelayMs?: unknown })
            .reconnectDelayMs;
        } else {
          Object.defineProperty(
            Object.prototype,
            "reconnectDelayMs",
            reconnectDescriptor,
          );
        }
      }
    });

    it("ignores inherited match actions", () => {
      const actionsDescriptor = Object.getOwnPropertyDescriptor(
        Object.prototype,
        "actions",
      );

      try {
        Object.defineProperty(Object.prototype, "actions", {
          configurable: true,
          value: ["Heartbeat"],
        });

        expectInvalid(
          {
            rules: {
              latency: {
                type: "latency",
                delayMs: 0,
                match: {},
              },
            },
          },
          ["match.actions"],
        );
      } finally {
        if (actionsDescriptor === undefined) {
          delete (Object.prototype as { actions?: unknown }).actions;
        } else {
          Object.defineProperty(Object.prototype, "actions", actionsDescriptor);
        }
      }
    });
  });

  it.each([
    [
      "latency with disconnect fields",
      {
        type: "latency",
        delayMs: 0,
        intervalMs: 1,
        intervalJitterMs: 0,
        reconnectDelayMs: 0,
      },
      ["intervalMs", "intervalJitterMs", "reconnectDelayMs"],
    ],
    [
      "manual with latency and interval fields",
      {
        type: "manual-disconnect",
        reconnectDelayMs: 0,
        delayMs: 0,
        jitterMs: 0,
        direction: "both",
        match: { actions: ["Heartbeat"] },
        intervalMs: 1,
        intervalJitterMs: 0,
      },
      [
        "delayMs",
        "jitterMs",
        "direction",
        "match",
        "intervalMs",
        "intervalJitterMs",
      ],
    ],
    [
      "periodic with latency fields",
      {
        type: "periodic-disconnect",
        intervalMs: 1,
        reconnectDelayMs: 0,
        delayMs: 0,
        jitterMs: 0,
        direction: "upstream",
        match: { actions: ["Heartbeat"] },
      },
      ["delayMs", "jitterMs", "direction", "match"],
    ],
  ])("rejects %s", (_name, rule, paths) => {
    expectInvalid({ rules: { rule } }, paths);
  });
});

describe("drop and duplicate rules (#239)", () => {
  it("accepts probability 0 to 1, direction and match", () => {
    const result = validateLayerConfig({
      rules: {
        d: {
          type: "drop",
          probability: 0.25,
          direction: "upstream",
          match: { actions: ["Heartbeat"] },
        },
        u: { type: "duplicate", probability: 1 },
      },
    });
    expect(result.ok).toBe(true);
  });

  it.each([-0.1, 1.5, Number.NaN, "0.5", undefined])(
    "rejects probability %s",
    (probability) => {
      const result = validateLayerConfig({
        rules: { d: { type: "drop", probability } },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join()).toContain("rules.d.probability");
      }
    },
  );

  it("rejects fields of other rule kinds", () => {
    const result = validateLayerConfig({
      rules: { d: { type: "duplicate", probability: 0.5, delayMs: 10 } },
    });
    expect(result.ok).toBe(false);
  });
});
