import { describe, expect, it } from "vitest";

import { eventEnvelopeSchema, subscribeResultSchema } from "../envelope";
import { ARRAY_MAX_ITEMS, SCENARIO_ID_MAX, STR_64K_MAX } from "../limits";

const reload = {
  kind: "file-reload",
  event: "file-reloaded",
  target: "scenario",
  path: "/a/b.json",
  cpId: "CP1",
  connectorId: 1,
  scenarioId: "s1",
  outcome: "applied",
  error: null,
};

describe("eventEnvelopeSchema", () => {
  it("a cp event carries a cpId of at most 256 characters and a strict event", () => {
    const evt = { event: "connected", data: {} };
    expect(
      eventEnvelopeSchema.safeParse({ kind: "cp", cpId: "CP1", evt }).success,
    ).toBe(true);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "cp",
        cpId: "x".repeat(257),
        evt,
      }).success,
    ).toBe(false);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "cp",
        cpId: "CP1",
        evt: { ...evt, extra: 1 },
      }).success,
    ).toBe(false);
  });

  it("a registry change is one of the four verbs", () => {
    for (const change of ["added", "removed", "updated", "reset"]) {
      expect(
        eventEnvelopeSchema.safeParse({ kind: "registry", change }).success,
      ).toBe(true);
    }
    expect(
      eventEnvelopeSchema.safeParse({ kind: "registry", change: "renamed" })
        .success,
    ).toBe(false);
  });

  it("a config envelope allows a null config (cleared)", () => {
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "config",
        event: "config-changed",
        config: null,
      }).success,
    ).toBe(true);
  });

  it("an unknown kind is refused", () => {
    expect(eventEnvelopeSchema.safeParse({ kind: "other" }).success).toBe(
      false,
    );
    expect(eventEnvelopeSchema.safeParse({}).success).toBe(false);
  });

  describe("file-reload (#314)", () => {
    it("accepts the three outcomes, a null scenario id and a null error", () => {
      for (const outcome of ["applied", "deferred", "rejected"]) {
        expect(
          eventEnvelopeSchema.safeParse({ ...reload, outcome }).success,
        ).toBe(true);
      }
      expect(
        eventEnvelopeSchema.safeParse({ ...reload, scenarioId: null }).success,
      ).toBe(true);
    });
    it("refuses an unknown outcome or target and a connector id below 1", () => {
      expect(
        eventEnvelopeSchema.safeParse({ ...reload, outcome: "ignored" })
          .success,
      ).toBe(false);
      expect(
        eventEnvelopeSchema.safeParse({ ...reload, target: "config" }).success,
      ).toBe(false);
      expect(
        eventEnvelopeSchema.safeParse({ ...reload, connectorId: 0 }).success,
      ).toBe(false);
      expect(
        eventEnvelopeSchema.safeParse({ ...reload, connectorId: null }).success,
      ).toBe(true);
    });
    it("the path and error fit as long as the inputs they come from (64 KiB)", () => {
      expect(
        eventEnvelopeSchema.safeParse({
          ...reload,
          path: "p".repeat(STR_64K_MAX),
          error: "e".repeat(STR_64K_MAX),
        }).success,
      ).toBe(true);
      expect(
        eventEnvelopeSchema.safeParse({
          ...reload,
          path: "p".repeat(STR_64K_MAX + 1),
        }).success,
      ).toBe(false);
    });
    it("a scenario id fits up to the definition cap, so a loaded one is never swallowed", () => {
      expect(
        eventEnvelopeSchema.safeParse({
          ...reload,
          scenarioId: "s".repeat(SCENARIO_ID_MAX),
        }).success,
      ).toBe(true);
      expect(
        eventEnvelopeSchema.safeParse({
          ...reload,
          scenarioId: "s".repeat(SCENARIO_ID_MAX + 1),
        }).success,
      ).toBe(false);
    });
  });

  describe("scenario-definitions-changed", () => {
    const base = {
      kind: "scenario-definitions",
      event: "scenario-definitions-changed",
      cpId: "CP1",
      connectorId: null,
      definitions: [],
    };
    it("accepts an empty list and at most 1000 definitions", () => {
      expect(eventEnvelopeSchema.safeParse(base).success).toBe(true);
      expect(
        eventEnvelopeSchema.safeParse({
          ...base,
          definitions: Array.from({ length: ARRAY_MAX_ITEMS }, () => ({})),
        }).success,
      ).toBe(true);
      expect(
        eventEnvelopeSchema.safeParse({
          ...base,
          definitions: Array.from({ length: ARRAY_MAX_ITEMS + 1 }, () => ({})),
        }).success,
      ).toBe(false);
    });
    it("refuses a definition above the serialized size cap", () => {
      expect(
        eventEnvelopeSchema.safeParse({
          ...base,
          definitions: [{ blob: "x".repeat(262_144) }],
        }).success,
      ).toBe(false);
    });
  });
});

describe("subscribeResultSchema", () => {
  it("accepts rooms plus a snapshot with no charge points", () => {
    expect(
      subscribeResultSchema.safeParse({
        subscribed: ["cp:CP1"],
        snapshot: { cps: [], perCp: {} },
      }).success,
    ).toBe(true);
  });
  it("refuses a room name over 256 characters and a missing snapshot", () => {
    expect(
      subscribeResultSchema.safeParse({
        subscribed: ["x".repeat(257)],
        snapshot: { cps: [], perCp: {} },
      }).success,
    ).toBe(false);
    expect(subscribeResultSchema.safeParse({ subscribed: [] }).success).toBe(
      false,
    );
  });
});
