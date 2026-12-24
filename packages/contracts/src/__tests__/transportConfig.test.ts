import { describe, expect, it } from "vitest";

import {
  reconnectConfigSchema,
  transportConfigSchema,
  wsClientConfigSchema,
} from "../transportConfig";

const ok = (
  schema: { safeParse: (v: unknown) => { success: boolean } },
  v: unknown,
) => schema.safeParse(v).success;

describe("transportConfigSchema", () => {
  it("accepts an empty object and each section alone", () => {
    expect(ok(transportConfigSchema, {})).toBe(true);
    expect(ok(transportConfigSchema, { reconnect: {} })).toBe(true);
    expect(ok(transportConfigSchema, { ws: {} })).toBe(true);
  });
  it("refuses unknown keys at every level (strict)", () => {
    expect(ok(transportConfigSchema, { other: 1 })).toBe(false);
    expect(ok(transportConfigSchema, { reconnect: { nope: 1 } })).toBe(false);
    expect(ok(transportConfigSchema, { ws: { nope: 1 } })).toBe(false);
  });
});

describe("reconnectConfigSchema", () => {
  it.each([-1, 0, 5])(
    "maxAttempts %p is allowed (-1 unlimited, 0 none)",
    (n) => {
      expect(ok(reconnectConfigSchema, { maxAttempts: n })).toBe(true);
    },
  );
  it.each([-2, 1.5, "3"])("maxAttempts %p is refused", (n) => {
    expect(ok(reconnectConfigSchema, { maxAttempts: n })).toBe(false);
    expect(ok(reconnectConfigSchema, { bootRetryLimit: n })).toBe(false);
  });
  it("mode is exponential or fixed", () => {
    expect(ok(reconnectConfigSchema, { mode: "fixed" })).toBe(true);
    expect(ok(reconnectConfigSchema, { mode: "linear" })).toBe(false);
  });
  it("delays are 0 up to the largest setTimeout value", () => {
    for (const key of ["baseDelayMs", "maxDelayMs", "jitterMs"]) {
      expect(ok(reconnectConfigSchema, { [key]: 0 })).toBe(true);
      expect(ok(reconnectConfigSchema, { [key]: 2_147_483_647 })).toBe(true);
      expect(ok(reconnectConfigSchema, { [key]: -1 })).toBe(false);
      expect(ok(reconnectConfigSchema, { [key]: 2_147_483_648 })).toBe(false);
    }
  });
  it("maxDelayMs below baseDelayMs is refused, equal is fine, either alone is fine", () => {
    expect(
      ok(reconnectConfigSchema, { baseDelayMs: 100, maxDelayMs: 50 }),
    ).toBe(false);
    expect(
      ok(reconnectConfigSchema, { baseDelayMs: 100, maxDelayMs: 100 }),
    ).toBe(true);
    expect(ok(reconnectConfigSchema, { baseDelayMs: 100 })).toBe(true);
    expect(ok(reconnectConfigSchema, { maxDelayMs: 1 })).toBe(true);
  });
  it("the refinement message names both fields", () => {
    const result = reconnectConfigSchema.safeParse({
      baseDelayMs: 9,
      maxDelayMs: 1,
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain(
      "maxDelayMs must be >= baseDelayMs",
    );
  });
});

describe("wsClientConfigSchema", () => {
  it("handshakeTimeoutMs must be above 0", () => {
    expect(ok(wsClientConfigSchema, { handshakeTimeoutMs: 1 })).toBe(true);
    expect(ok(wsClientConfigSchema, { handshakeTimeoutMs: 0 })).toBe(false);
    expect(
      ok(wsClientConfigSchema, { handshakeTimeoutMs: 2_147_483_648 }),
    ).toBe(false);
  });
  it("maxPayloadBytes is a positive integer", () => {
    expect(ok(wsClientConfigSchema, { maxPayloadBytes: 1024 })).toBe(true);
    expect(ok(wsClientConfigSchema, { maxPayloadBytes: 0 })).toBe(false);
    expect(ok(wsClientConfigSchema, { maxPayloadBytes: 1.5 })).toBe(false);
  });
  it.each([
    ["http://proxy:3128", true],
    ["https://proxy.example", true],
    ["socks5://proxy", false],
    ["proxy:3128", false],
    ["http://", false],
    ["http:// bad", false],
  ])("proxy %p -> %p", (proxy, valid) => {
    expect(ok(wsClientConfigSchema, { proxy })).toBe(valid);
  });
  it("subprotocols: up to 16 non-empty entries of at most 64 characters, [] offers none", () => {
    expect(ok(wsClientConfigSchema, { subprotocols: [] })).toBe(true);
    expect(ok(wsClientConfigSchema, { subprotocols: [""] })).toBe(false);
    expect(ok(wsClientConfigSchema, { subprotocols: ["x".repeat(65)] })).toBe(
      false,
    );
    expect(
      ok(wsClientConfigSchema, {
        subprotocols: Array.from({ length: 17 }, () => "a"),
      }),
    ).toBe(false);
  });
  it("headers: names 1-256 characters, values up to 4096", () => {
    expect(ok(wsClientConfigSchema, { headers: { "X-A": "v" } })).toBe(true);
    expect(ok(wsClientConfigSchema, { headers: { "": "v" } })).toBe(false);
    expect(ok(wsClientConfigSchema, { headers: { a: "x".repeat(4097) } })).toBe(
      false,
    );
  });
  it("chargePointIdEncoding is uri-component or raw", () => {
    expect(ok(wsClientConfigSchema, { chargePointIdEncoding: "raw" })).toBe(
      true,
    );
    expect(ok(wsClientConfigSchema, { chargePointIdEncoding: "base64" })).toBe(
      false,
    );
  });
  it("pingIntervalSeconds is an integer from 0 (none) up to the timer limit", () => {
    expect(ok(wsClientConfigSchema, { pingIntervalSeconds: 0 })).toBe(true);
    expect(ok(wsClientConfigSchema, { pingIntervalSeconds: 2_147_483 })).toBe(
      true,
    );
    expect(ok(wsClientConfigSchema, { pingIntervalSeconds: 2_147_484 })).toBe(
      false,
    );
    expect(ok(wsClientConfigSchema, { pingIntervalSeconds: 1.5 })).toBe(false);
    expect(ok(wsClientConfigSchema, { pingIntervalSeconds: -1 })).toBe(false);
  });
  it("localAddress is 1-255 characters", () => {
    expect(ok(wsClientConfigSchema, { localAddress: "10.0.0.1" })).toBe(true);
    expect(ok(wsClientConfigSchema, { localAddress: "" })).toBe(false);
  });
});
