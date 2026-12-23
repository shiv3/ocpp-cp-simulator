import { describe, it, expect } from "bun:test";
import { CLIChargePointService, type CLIEvent } from "../service";
import { REDACTED_VALUE } from "@ocpp-cp-simulator/core/cp/shared/redaction";
import { testCpInit } from "./testCpInit";

function setup() {
  const svc = new CLIChargePointService(testCpInit({ cpId: "cp-1156" }));
  const events: CLIEvent[] = [];
  svc.onEvent((ev) => {
    if (ev.event === "config_changed") events.push(ev);
  });
  return { svc, events };
}

describe("config_changed control-plane event (#1156)", () => {
  it("announces an operator write once, with the new value", () => {
    const { svc, events } = setup();
    svc.setConfigurationKey("HeartbeatInterval", "42");
    expect(events).toEqual([
      {
        event: "config_changed",
        data: { key: "HeartbeatInterval", value: "42" },
      },
    ]);
  });

  it("stays silent when the write is refused", () => {
    const { svc, events } = setup();
    expect(() => svc.setConfigurationKey("HeartbeatInterval", "abc")).toThrow();
    expect(events).toEqual([]);
  });

  it("redacts a write-only value", () => {
    const { svc, events } = setup();
    svc.setConfigurationKey("AuthorizationKey", "0123456789abcdef");
    expect(events).toEqual([
      {
        event: "config_changed",
        data: { key: "AuthorizationKey", value: REDACTED_VALUE },
      },
    ]);
  });

  it("is isolated per charge point", () => {
    const { svc, events } = setup();
    const other = new CLIChargePointService(testCpInit({ cpId: "cp-other" }));
    other.setConfigurationKey("HeartbeatInterval", "77");
    expect(events).toEqual([]);
    expect(
      svc.getConfigurationKeys(["HeartbeatInterval"]).keys[0]?.value,
    ).not.toBe("77");
  });
});
