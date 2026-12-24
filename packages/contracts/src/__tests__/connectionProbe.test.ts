import { describe, expect, it } from "vitest";

import {
  CONNECTION_PROBE_CODES,
  CONNECTION_PROBE_DEFAULT_TIMEOUT_MS,
  CONNECTION_PROBE_MAX_TIMEOUT_MS,
  CONNECTION_PROBE_STAGES,
  connectionProbeResultSchema,
} from "../connectionProbe";
import { RPC_TIMEOUT_MS } from "../limits";

const valid = {
  ok: true,
  code: "ok",
  stage: "open",
  url: "ws://host/ocpp/CP1",
  message: "connected",
  offeredSubprotocols: ["ocpp1.6"],
  durationMs: 12,
  warnings: [],
};

describe("connection probe vocabulary", () => {
  it("ok is the only success code and open the final stage", () => {
    expect(CONNECTION_PROBE_CODES[0]).toBe("ok");
    expect(CONNECTION_PROBE_CODES.filter((c) => c === "ok")).toHaveLength(1);
    expect(CONNECTION_PROBE_STAGES.at(-1)).toBe("open");
  });
  it("codes and stages have no duplicates", () => {
    expect(new Set(CONNECTION_PROBE_CODES).size).toBe(
      CONNECTION_PROBE_CODES.length,
    );
    expect(new Set(CONNECTION_PROBE_STAGES).size).toBe(
      CONNECTION_PROBE_STAGES.length,
    );
  });
  it("the default budget is below the maximum, which is inside the RPC deadline", () => {
    expect(CONNECTION_PROBE_DEFAULT_TIMEOUT_MS).toBeLessThan(
      CONNECTION_PROBE_MAX_TIMEOUT_MS,
    );
    expect(CONNECTION_PROBE_MAX_TIMEOUT_MS).toBeLessThan(RPC_TIMEOUT_MS);
  });
});

describe("connectionProbeResultSchema", () => {
  it("accepts a complete success and the optional fields of a refusal", () => {
    expect(connectionProbeResultSchema.safeParse(valid).success).toBe(true);
    expect(
      connectionProbeResultSchema.safeParse({
        ...valid,
        ok: false,
        code: "credentials_refused",
        stage: "upgrade",
        httpStatus: 401,
        hint: "check the password",
        location: "wss://other/x",
        subprotocol: "ocpp1.6",
      }).success,
    ).toBe(true);
  });
  it.each([
    "ok",
    "code",
    "stage",
    "url",
    "message",
    "offeredSubprotocols",
    "durationMs",
    "warnings",
  ])("requires %s", (key) => {
    const rest: Record<string, unknown> = { ...valid };
    delete rest[key];
    expect(connectionProbeResultSchema.safeParse(rest).success).toBe(false);
  });
  it("refuses a code or stage outside the vocabulary", () => {
    expect(
      connectionProbeResultSchema.safeParse({ ...valid, code: "weird" })
        .success,
    ).toBe(false);
    expect(
      connectionProbeResultSchema.safeParse({ ...valid, stage: "weird" })
        .success,
    ).toBe(false);
  });
  it("refuses a negative duration, a fractional status and more than 64 subprotocols", () => {
    expect(
      connectionProbeResultSchema.safeParse({ ...valid, durationMs: -1 })
        .success,
    ).toBe(false);
    expect(
      connectionProbeResultSchema.safeParse({ ...valid, httpStatus: 401.5 })
        .success,
    ).toBe(false);
    expect(
      connectionProbeResultSchema.safeParse({
        ...valid,
        offeredSubprotocols: Array.from({ length: 65 }, () => "a"),
      }).success,
    ).toBe(false);
  });
  it("refuses a subprotocol longer than 256 characters", () => {
    expect(
      connectionProbeResultSchema.safeParse({
        ...valid,
        subprotocol: "x".repeat(257),
      }).success,
    ).toBe(false);
  });
});
