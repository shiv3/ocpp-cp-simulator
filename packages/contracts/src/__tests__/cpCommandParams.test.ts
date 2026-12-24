import { describe, expect, it } from "vitest";
import { METHODS } from "../methods";

type Name = keyof typeof METHODS;

const accepts = (method: Name, params: unknown): boolean =>
  METHODS[method].params.safeParse(params).success;

const message = (method: Name, params: unknown): string => {
  const r = METHODS[method].params.safeParse(params);
  return r.success ? "" : r.error.issues.map((i) => i.message).join("; ");
};

describe("commands that need a connector number", () => {
  const withConnector: Name[] = [
    "start_transaction",
    "stop_transaction",
    "ev_disconnected",
    "ev_plug_in",
    "remove_connector",
    "get_ev_settings",
    "get_auto_meter_config",
    "get_auto_traffic_config",
    "get_charging_profiles",
    "send_meter_value",
  ];
  it.each(withConnector)(
    "%s takes connector 1 and refuses 0, 1.5 and a string",
    (m) => {
      expect(accepts(m, { connector: 1 })).toBe(true);
      expect(accepts(m, { connector: 0 })).toBe(false);
      expect(accepts(m, { connector: -2 })).toBe(false);
      expect(accepts(m, { connector: 1.5 })).toBe(false);
      expect(accepts(m, { connector: "1" })).toBe(false);
      expect(accepts(m, {})).toBe(false);
    },
  );
});

describe("commands with no parameters", () => {
  it.each([
    "connect",
    "reset",
    "heartbeat",
    "stop_heartbeat",
    "get_auth_cache",
    "clear_auth_cache",
  ] as const)("%s takes an empty object", (m) => {
    expect(accepts(m, {})).toBe(true);
  });
});

describe("start_heartbeat", () => {
  it("needs a positive interval", () => {
    expect(accepts("start_heartbeat", { interval: 30 })).toBe(true);
    expect(accepts("start_heartbeat", { interval: 0.5 })).toBe(true);
    expect(accepts("start_heartbeat", { interval: 0 })).toBe(false);
    expect(accepts("start_heartbeat", { interval: -1 })).toBe(false);
    expect(accepts("start_heartbeat", {})).toBe(false);
  });
});

describe("start_transaction", () => {
  it("tagId may be left out but not empty", () => {
    expect(accepts("start_transaction", { connector: 1 })).toBe(true);
    expect(accepts("start_transaction", { connector: 1, tagId: "T" })).toBe(
      true,
    );
    expect(accepts("start_transaction", { connector: 1, tagId: "" })).toBe(
      false,
    );
  });
  it("the 2.x vocabularies are enforced", () => {
    expect(
      accepts("start_transaction", {
        connector: 1,
        triggerReason: "RemoteStart",
        chargingState: "EVConnected",
        idTokenType: "eMAID",
      }),
    ).toBe(true);
    expect(
      accepts("start_transaction", { connector: 1, triggerReason: "Nope" }),
    ).toBe(false);
    expect(
      accepts("start_transaction", { connector: 1, chargingState: "Nope" }),
    ).toBe(false);
    expect(
      accepts("start_transaction", { connector: 1, idTokenType: "Nope" }),
    ).toBe(false);
  });
});

describe("stop_transaction", () => {
  it("accepts a 1.6 reason and a 2.0.1-only one", () => {
    expect(
      accepts("stop_transaction", { connector: 1, reason: "PowerLoss" }),
    ).toBe(true);
    expect(
      accepts("stop_transaction", { connector: 1, reason: "SOCLimitReached" }),
    ).toBe(true);
  });
  it("refuses a reason of neither vocabulary", () => {
    expect(accepts("stop_transaction", { connector: 1, reason: "Whim" })).toBe(
      false,
    );
  });
});

describe("transaction_event", () => {
  it("needs a trigger reason", () => {
    expect(accepts("transaction_event", { connector: 1 })).toBe(false);
    expect(
      accepts("transaction_event", {
        connector: 1,
        triggerReason: "MeterValuePeriodic",
      }),
    ).toBe(true);
  });
  it("the meter reading context is from the vocabulary", () => {
    expect(
      accepts("transaction_event", {
        connector: 1,
        triggerReason: "Trigger",
        meterValues: true,
        context: "Transaction.End",
      }),
    ).toBe(true);
    expect(
      accepts("transaction_event", {
        connector: 1,
        triggerReason: "Trigger",
        context: "End",
      }),
    ).toBe(false);
  });
});

describe("authorize and data_transfer", () => {
  it("authorize's tagId may not be empty", () => {
    expect(accepts("authorize", {})).toBe(true);
    expect(accepts("authorize", { tagId: "T" })).toBe(true);
    expect(accepts("authorize", { tagId: "" })).toBe(false);
  });
  it("data_transfer needs a vendor id; data is a string or an object", () => {
    expect(accepts("data_transfer", {})).toBe(false);
    expect(accepts("data_transfer", { vendorId: "" })).toBe(false);
    expect(accepts("data_transfer", { vendorId: "V" })).toBe(true);
    expect(accepts("data_transfer", { vendorId: "V", data: "text" })).toBe(
      true,
    );
    expect(accepts("data_transfer", { vendorId: "V", data: { a: 1 } })).toBe(
      true,
    );
    expect(accepts("data_transfer", { vendorId: "V", data: 5 })).toBe(false);
    expect(accepts("data_transfer", { vendorId: "V", data: [1] })).toBe(false);
  });
});

describe("send_ocpp_call, send_ocpp_send and send_raw_frame", () => {
  it("send_ocpp_call needs an action and an object payload at most", () => {
    expect(accepts("send_ocpp_call", { action: "Heartbeat" })).toBe(true);
    expect(accepts("send_ocpp_call", { action: "" })).toBe(false);
    expect(accepts("send_ocpp_call", { action: "X", payload: { a: 1 } })).toBe(
      true,
    );
    expect(accepts("send_ocpp_call", { action: "X", payload: "str" })).toBe(
      false,
    );
    expect(
      accepts("send_ocpp_call", { action: "X", skipValidation: "yes" }),
    ).toBe(false);
  });
  it("send_ocpp_send needs an action", () => {
    expect(accepts("send_ocpp_send", {})).toBe(false);
    expect(
      accepts("send_ocpp_send", { action: "NotifyPeriodicEventStream" }),
    ).toBe(true);
  });
  it("send_raw_frame takes any string, even invalid JSON, and bounds the waits", () => {
    expect(accepts("send_raw_frame", { frame: "not json" })).toBe(true);
    expect(accepts("send_raw_frame", { frame: "" })).toBe(true);
    expect(accepts("send_raw_frame", {})).toBe(false);
    expect(
      accepts("send_raw_frame", { frame: "x", waitMs: 25_000, collectMs: 0 }),
    ).toBe(true);
    expect(accepts("send_raw_frame", { frame: "x", waitMs: 25_001 })).toBe(
      false,
    );
    expect(accepts("send_raw_frame", { frame: "x", collectMs: -1 })).toBe(
      false,
    );
    expect(accepts("send_raw_frame", { frame: "x", waitMs: 1.5 })).toBe(false);
  });
});

describe("wait_for", () => {
  it("needs exactly one of event and scenario", () => {
    expect(accepts("wait_for", {})).toBe(false);
    expect(message("wait_for", {})).toContain(
      "exactly one of event or scenario",
    );
    expect(accepts("wait_for", { event: "connected" })).toBe(true);
    expect(
      accepts("wait_for", {
        scenario: { connector: 1, scenarioId: "s", state: "completed" },
      }),
    ).toBe(true);
    expect(
      accepts("wait_for", {
        event: "connected",
        scenario: { connector: 1, scenarioId: "s", state: "completed" },
      }),
    ).toBe(false);
  });
  it("match goes with event only", () => {
    expect(accepts("wait_for", { event: "e", match: { a: 1 } })).toBe(true);
    expect(
      accepts("wait_for", {
        scenario: { connector: 1, scenarioId: "s", state: "idle" },
        match: { a: 1 },
      }),
    ).toBe(false);
  });
  it("the timeout is 1..25000 ms", () => {
    expect(accepts("wait_for", { event: "e", timeoutMs: 1 })).toBe(true);
    expect(accepts("wait_for", { event: "e", timeoutMs: 25_000 })).toBe(true);
    expect(accepts("wait_for", { event: "e", timeoutMs: 0 })).toBe(false);
    expect(accepts("wait_for", { event: "e", timeoutMs: 25_001 })).toBe(false);
  });
});

describe("wait_quiet", () => {
  it("takes no parameters, or bounded ones", () => {
    expect(accepts("wait_quiet", {})).toBe(true);
    expect(accepts("wait_quiet", { quietMs: 60_000, timeoutMs: 25_000 })).toBe(
      true,
    );
    expect(accepts("wait_quiet", { quietMs: 0 })).toBe(false);
    expect(accepts("wait_quiet", { quietMs: 60_001 })).toBe(false);
    expect(accepts("wait_quiet", { timeoutMs: 25_001 })).toBe(false);
  });
});

describe("set_response_override", () => {
  it("needs an action and a known mode", () => {
    expect(
      accepts("set_response_override", {
        action: "Reset",
        mode: "status",
        status: "Rejected",
      }),
    ).toBe(true);
    expect(accepts("set_response_override", { action: "Reset" })).toBe(false);
    expect(accepts("set_response_override", { mode: "status" })).toBe(false);
    expect(
      accepts("set_response_override", { action: "Reset", mode: "mystery" }),
    ).toBe(false);
  });
  it("accepts every documented mode", () => {
    for (const mode of [
      "status",
      "callError",
      "callResult",
      "raw",
      "callResultError",
      "delay",
      "noAnswer",
    ]) {
      expect(accepts("set_response_override", { action: "Reset", mode })).toBe(
        true,
      );
    }
  });
  it("times is a whole number of at least 1; the delay is bounded", () => {
    expect(
      accepts("set_response_override", {
        action: "A",
        mode: "delay",
        times: 1,
        delayMs: 600_000,
      }),
    ).toBe(true);
    expect(
      accepts("set_response_override", {
        action: "A",
        mode: "delay",
        times: 0,
      }),
    ).toBe(false);
    expect(
      accepts("set_response_override", {
        action: "A",
        mode: "delay",
        delayMs: 600_001,
      }),
    ).toBe(false);
    expect(
      accepts("set_response_override", {
        action: "A",
        mode: "delay",
        delayMs: -1,
      }),
    ).toBe(false);
  });
  it("a callResult payload may be any JSON value", () => {
    for (const payload of [null, 1, "x", [1], { a: 1 }]) {
      expect(
        accepts("set_response_override", {
          action: "A",
          mode: "callResult",
          payload,
        }),
      ).toBe(true);
    }
  });
});

describe("clear_response_overrides and send_call_result_error", () => {
  it("clear takes an optional non-empty action", () => {
    expect(accepts("clear_response_overrides", {})).toBe(true);
    expect(accepts("clear_response_overrides", { action: "Reset" })).toBe(true);
    expect(accepts("clear_response_overrides", { action: "" })).toBe(false);
  });
  it("send_call_result_error needs a message id", () => {
    expect(accepts("send_call_result_error", {})).toBe(false);
    expect(accepts("send_call_result_error", { messageId: "" })).toBe(false);
    expect(
      accepts("send_call_result_error", {
        messageId: "m1",
        errorCode: "InternalError",
      }),
    ).toBe(true);
  });
});

describe("seed_auth_cache", () => {
  it("needs at least one entry", () => {
    expect(accepts("seed_auth_cache", { entries: [] })).toBe(false);
    expect(
      accepts("seed_auth_cache", {
        entries: [{ idToken: "A", status: "Accepted" }],
      }),
    ).toBe(true);
  });
  it("refuses two spellings of one identifier", () => {
    expect(
      message("seed_auth_cache", {
        entries: [
          { idToken: "Tag", status: "Accepted" },
          { idToken: "TAG", status: "Blocked" },
        ],
      }),
    ).toContain("each idToken may appear once");
  });
});

describe("update_connector_status", () => {
  it("allows connector 0 and refuses a status outside the vocabulary", () => {
    expect(
      accepts("update_connector_status", { connector: 0, status: "Available" }),
    ).toBe(true);
    expect(
      accepts("update_connector_status", {
        connector: -1,
        status: "Available",
      }),
    ).toBe(false);
    expect(
      accepts("update_connector_status", { connector: 1, status: "Busy" }),
    ).toBe(false);
  });
  it("the timestamp must be a date string", () => {
    expect(
      accepts("update_connector_status", {
        connector: 1,
        status: "Faulted",
        timestamp: "2026-12-24T00:00:00Z",
      }),
    ).toBe(true);
    expect(
      message("update_connector_status", {
        connector: 1,
        status: "Faulted",
        timestamp: "yesterday",
      }),
    ).toContain("timestamp must be a date string");
  });
});

describe("connector setters", () => {
  it("ev_ready needs a boolean", () => {
    expect(accepts("ev_ready", { connector: 1, ready: true })).toBe(true);
    expect(accepts("ev_ready", { connector: 1 })).toBe(false);
    expect(accepts("ev_ready", { connector: 1, ready: "yes" })).toBe(false);
  });
  it("set_meter_value is a whole number from 0", () => {
    expect(accepts("set_meter_value", { connector: 1, value: 0 })).toBe(true);
    expect(accepts("set_meter_value", { connector: 1, value: -1 })).toBe(false);
    expect(accepts("set_meter_value", { connector: 1, value: 1.5 })).toBe(
      false,
    );
  });
  it("set_mode is manual or scenario", () => {
    expect(accepts("set_mode", { connector: 1, mode: "manual" })).toBe(true);
    expect(accepts("set_mode", { connector: 1, mode: "scenario" })).toBe(true);
    expect(accepts("set_mode", { connector: 1, mode: "auto" })).toBe(false);
  });
  it("set_soc is a number or null", () => {
    expect(accepts("set_soc", { connector: 1, soc: 50 })).toBe(true);
    expect(accepts("set_soc", { connector: 1, soc: null })).toBe(true);
    expect(accepts("set_soc", { connector: 1 })).toBe(false);
    expect(accepts("set_soc", { connector: 1, soc: "50" })).toBe(false);
  });
  it.each([
    "set_ev_settings",
    "set_auto_meter_config",
    "set_auto_traffic_config",
  ] as const)("%s takes an object under its key", (m) => {
    const key = m === "set_ev_settings" ? "settings" : "config";
    expect(accepts(m, { connector: 1, [key]: { a: 1 } })).toBe(true);
    expect(accepts(m, { connector: 1, [key]: "x" })).toBe(false);
    expect(accepts(m, { connector: 1 })).toBe(false);
  });
  it("set_auto_reset_to_available and set_soc_meter_sync need a boolean", () => {
    expect(
      accepts("set_auto_reset_to_available", { connector: 1, enabled: false }),
    ).toBe(true);
    expect(accepts("set_auto_reset_to_available", { connector: 1 })).toBe(
      false,
    );
    expect(accepts("set_soc_meter_sync", { connector: 1, enabled: 1 })).toBe(
      false,
    );
  });
  it("get_state_history options are optional", () => {
    expect(accepts("get_state_history", {})).toBe(true);
    expect(accepts("get_state_history", { options: { limit: 5 } })).toBe(true);
    expect(accepts("get_state_history", { options: "x" })).toBe(false);
  });
});

describe("disconnect", () => {
  it("takes the opt-in stop of the transactions", () => {
    expect(accepts("disconnect", {})).toBe(true);
    expect(
      accepts("disconnect", { stopTransactions: true, reason: "PowerLoss" }),
    ).toBe(true);
    expect(accepts("disconnect", { stopTransactions: "yes" })).toBe(false);
    expect(accepts("disconnect", { reason: "Whim" })).toBe(false);
  });
});
