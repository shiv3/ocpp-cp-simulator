import { describe, expect, it } from "vitest";

import { derivedSessionId, isSessionOpen } from "../session";

describe("session", () => {
  it("is open from its start until it has a stop time", () => {
    expect(isSessionOpen(null)).toBe(false);
    expect(isSessionOpen(undefined)).toBe(false);
    expect(isSessionOpen({ stopTime: null })).toBe(true);
    expect(isSessionOpen({ stopTime: "2026-01-01T01:00:00.000Z" })).toBe(false);
  });

  it("names a session without an id after where and when it started", () => {
    const session = { connectorId: 2, startTime: "2026-01-01T00:00:00.000Z" };
    expect(derivedSessionId(session)).toBe("2@2026-01-01T00:00:00.000Z");
  });
});
