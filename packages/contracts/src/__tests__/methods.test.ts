import { describe, expect, it } from "vitest";

import { EXPLICIT_METHODS, METHODS } from "../methods";
import { isRpcMethod } from "../index";
import { STATIONS_MAX } from "../limits";

// The authoritative jsonMode command ids (the `case "..."` labels in
// apps/cli/src/jsonMode.ts), kept HARD-CODED here on purpose (Step 3c): a runtime
// parse of the switch would be fragile. `set_soc_meter_sync` is included
// because Task 3 adds it to jsonMode. `get_composite_schedule` is intentionally
// ABSENT — it is a CSMS-originated INBOUND OCPP request, not an outbound
// simulator command.
const JSONMODE_COMMAND_IDS = [
  "connect",
  "disconnect",
  "reset",
  "status",
  "start_transaction",
  "stop_transaction",
  "transaction_event",
  "ev_disconnected",
  "ev_plug_in",
  "ev_ready",
  "set_meter_value",
  "send_meter_value",
  "heartbeat",
  "diagnostics_status_notification",
  "firmware_status_notification",
  "log_status_notification",
  "security_event_notification",
  "sign_certificate",
  "get_15118_ev_certificate",
  "start_heartbeat",
  "stop_heartbeat",
  "authorize",
  "data_transfer",
  "send_ocpp_call",
  "send_ocpp_send",
  "send_raw_frame",
  "wait_for",
  "wait_quiet",
  "set_response_override",
  "clear_response_overrides",
  "send_call_result_error",
  "get_auth_cache",
  "seed_auth_cache",
  "clear_auth_cache",
  "update_connector_status",
  "list_scenario_templates",
  "load_scenario_template",
  "load_scenario",
  "list_scenarios",
  "run_scenario",
  "scenario_status",
  "scenario_report",
  "get_scenario",
  "stop_scenario",
  "scenario_reset",
  "step_scenario",
  "extend_scenario_wait",
  "retry_scenario_wait",
  "continue_scenario_wait",
  "stop_all_scenarios",
  "remove_scenario",
  "run_scenario_file",
  "run_scenario_template",
  "set_ev_settings",
  "get_ev_settings",
  "set_auto_meter_config",
  "get_auto_meter_config",
  "set_auto_traffic_config",
  "get_auto_traffic_config",
  "set_auto_reset_to_available",
  "set_mode",
  "set_soc",
  "set_soc_meter_sync",
  "get_charging_profiles",
  "remove_connector",
  "get_state_history",
] as const;

describe("method table coverage (Step 3c)", () => {
  it("covers every jsonMode command id", () => {
    for (const id of JSONMODE_COMMAND_IDS) {
      expect(
        METHODS[id as keyof typeof METHODS],
        `missing method ${id}`,
      ).toBeDefined();
    }
  });

  it("includes all explicit non-jsonMode ops", () => {
    for (const id of EXPLICIT_METHODS) {
      expect(METHODS[id]).toBeDefined();
    }
  });

  // Structural invariants instead of a pinned length: adding a method must
  // not require bumping a number in this file.
  it("lists each explicit op once, and none of them is a jsonMode id", () => {
    expect(new Set(EXPLICIT_METHODS).size).toBe(EXPLICIT_METHODS.length);
    expect(new Set(JSONMODE_COMMAND_IDS).size).toBe(
      JSONMODE_COMMAND_IDS.length,
    );
    const jsonMode = new Set<string>(JSONMODE_COMMAND_IDS);
    expect(EXPLICIT_METHODS.filter((id) => jsonMode.has(id))).toEqual([]);
  });

  it("contains exactly the jsonMode ids + the explicit ops (no drift)", () => {
    const keys = Object.keys(METHODS).sort();
    const expected = [...JSONMODE_COMMAND_IDS, ...EXPLICIT_METHODS].sort();
    expect(keys).toEqual(expected);
  });

  it("excludes get_composite_schedule (inbound-only, not a command)", () => {
    expect(
      (METHODS as Record<string, unknown>).get_composite_schedule,
    ).toBeUndefined();
    expect(isRpcMethod("get_composite_schedule")).toBe(false);
  });

  it("includes set_soc_meter_sync (Comp-1)", () => {
    expect(METHODS.set_soc_meter_sync).toBeDefined();
    expect(isRpcMethod("set_soc_meter_sync")).toBe(true);
  });

  it("includes scenario definition persistence ops", () => {
    expect(METHODS["scenario.definitions.list"]).toBeDefined();
    expect(METHODS["scenario.definitions.save"]).toBeDefined();
    expect(METHODS["scenario.definitions.replace"]).toBeDefined();
    expect(METHODS["scenario.definitions.delete"]).toBeDefined();
    expect(isRpcMethod("scenario.definitions.list")).toBe(true);
  });

  it("includes connector settings persistence ops", () => {
    expect(METHODS["connector_settings.auto_meter.get"]).toBeDefined();
    expect(METHODS["connector_settings.auto_meter.save"]).toBeDefined();
    expect(METHODS["connector_settings.soc_meter_sync.get"]).toBeDefined();
    expect(METHODS["connector_settings.soc_meter_sync.save"]).toBeDefined();
    expect(isRpcMethod("connector_settings.auto_meter.get")).toBe(true);
  });

  it("includes the daemon-wide default EV settings op (#105)", () => {
    expect(METHODS["ev_settings.apply_default"]).toBeDefined();
    expect(isRpcMethod("ev_settings.apply_default")).toBe(true);
    expect(
      METHODS["ev_settings.apply_default"].params.safeParse({
        settings: { targetSoc: 80 },
      }).success,
    ).toBe(true);
  });
});

describe("connector-0 per-command rule (PB3)", () => {
  it("update_connector_status accepts connector 0", () => {
    expect(
      METHODS.update_connector_status.params.safeParse({
        connector: 0,
        status: "Available",
      }).success,
    ).toBe(true);
  });

  it("update_connector_status preserves status notification option params", () => {
    const parsed = METHODS.update_connector_status.params.safeParse({
      connector: 1,
      status: "Faulted",
      errorCode: "EVCommunicationError",
      info: "pilot lost",
      vendorErrorCode: "E-42",
      vendorId: "Vendor",
      timestamp: "2026-01-02T03:04:05.000Z",
      suppressChargingStateTransactionEvent: true,
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).toMatchObject({
      connector: 1,
      status: "Faulted",
      errorCode: "EVCommunicationError",
      info: "pilot lost",
      vendorErrorCode: "E-42",
      vendorId: "Vendor",
      timestamp: "2026-01-02T03:04:05.000Z",
      suppressChargingStateTransactionEvent: true,
    });
  });

  it("other connector commands reject connector 0", () => {
    expect(
      METHODS.start_transaction.params.safeParse({ connector: 0, tagId: "T" })
        .success,
    ).toBe(false);
    expect(
      METHODS.set_meter_value.params.safeParse({ connector: 0, value: 1 })
        .success,
    ).toBe(false);
    expect(
      METHODS.run_scenario.params.safeParse({ connector: 0, scenarioId: "s" })
        .success,
    ).toBe(false);
  });

  it("start_transaction and authorize accept an IdToken type (#599)", () => {
    expect(
      METHODS.start_transaction.params.safeParse({
        connector: 1,
        tagId: "T",
        idTokenType: "KeyCode",
      }).success,
    ).toBe(true);
    expect(
      METHODS.authorize.params.safeParse({ tagId: "T", idTokenType: "Central" })
        .success,
    ).toBe(true);
    expect(
      METHODS.start_transaction.params.safeParse({
        connector: 1,
        idTokenType: "RFID",
      }).success,
    ).toBe(false);
  });

  it("connector commands accept connector >= 1", () => {
    expect(
      METHODS.start_transaction.params.safeParse({ connector: 1, tagId: "T" })
        .success,
    ).toBe(true);
  });
});

describe("DoS limits (Sec-4)", () => {
  it("rejects an oversized string param", () => {
    expect(
      METHODS.start_transaction.params.safeParse({
        connector: 1,
        tagId: "a".repeat(70_000),
      }).success,
    ).toBe(false);
  });

  it("cp.list result caps the array at the stations of one daemon", () => {
    const item = {
      wsUrl: "ws://h",
      connectors: 1,
      vendor: "v",
      model: "m",
      basicAuth: null,
      bootNotification: null,
      cpId: "c",
      status: "Available",
    };
    expect(
      METHODS["cp.list"].result.safeParse(new Array(STATIONS_MAX).fill(item))
        .success,
    ).toBe(true);
    expect(
      METHODS["cp.list"].result.safeParse(
        new Array(STATIONS_MAX + 1).fill(item),
      ).success,
    ).toBe(false);
  });
});

describe("charge-point labels (#446)", () => {
  const labels = { site: "oberkirch-01", env: "lab" };

  it.each(["cp.create", "cp.update"] as const)(
    "%s accepts and keeps labels",
    (method) => {
      const parsed = METHODS[method].params.parse({
        cpId: "CP",
        wsUrl: "ws://h",
        labels,
      });
      expect(parsed.labels).toEqual(labels);
    },
  );

  it("cp.create_many and blueprints accept labels", () => {
    expect(
      METHODS["cp.create_many"].params.safeParse({
        wsUrl: "ws://h",
        count: 2,
        labels,
      }).success,
    ).toBe(true);
    expect(
      METHODS["blueprint.save"].params.safeParse({
        blueprint: { id: "b", name: "B", params: { labels } },
      }).success,
    ).toBe(true);
  });

  it("cp.list accepts no params or a label selector, and refuses a typo", () => {
    const params = METHODS["cp.list"].params;
    expect(params.parse({})).toEqual({});
    expect(params.parse({ labels })).toEqual({ labels });
    expect(params.safeParse({ label: labels }).success).toBe(false);
    expect(params.safeParse({ labels: { "a b": "x" } }).success).toBe(false);
  });

  it("cp.labels.set requires the complete map", () => {
    const params = METHODS["cp.labels.set"].params;
    expect(params.safeParse({ cpId: "CP", labels }).success).toBe(true);
    expect(params.safeParse({ cpId: "CP", labels: {} }).success).toBe(true);
    expect(params.safeParse({ cpId: "CP" }).success).toBe(false);
  });
});

describe("txUpdatedMeterValues (#347)", () => {
  it.each(["cp.create", "cp.update"] as const)(
    "%s keeps a boolean and refuses anything else",
    (method) => {
      const params = METHODS[method].params;
      const base = { cpId: "CP", wsUrl: "ws://h" };
      expect(
        params.parse({ ...base, txUpdatedMeterValues: true })
          .txUpdatedMeterValues,
      ).toBe(true);
      expect(params.parse(base).txUpdatedMeterValues).toBeUndefined();
      expect(
        params.safeParse({ ...base, txUpdatedMeterValues: "true" }).success,
      ).toBe(false);
    },
  );

  it("cp.create_many carries it to every charge point", () => {
    const parsed = METHODS["cp.create_many"].params.parse({
      wsUrl: "ws://h",
      count: 2,
      txUpdatedMeterValues: true,
    }) as { txUpdatedMeterValues?: boolean };
    expect(parsed.txUpdatedMeterValues).toBe(true);
  });
});

describe("cp.bulk (#470)", () => {
  const params = METHODS["cp.bulk"].params;

  it.each(["connect", "disconnect", "reset"] as const)(
    "accepts %s on a non-empty selector",
    (action) => {
      expect(params.parse({ labels: { site: "s1" }, action })).toEqual({
        labels: { site: "s1" },
        action,
      });
    },
  );

  it("refuses an empty or missing selector rather than acting on every charge point", () => {
    expect(params.safeParse({ labels: {}, action: "reset" }).success).toBe(
      false,
    );
    expect(params.safeParse({ action: "reset" }).success).toBe(false);
  });

  it("refuses an unknown action, a missing one and an unknown field", () => {
    const labels = { site: "s1" };
    expect(params.safeParse({ labels, action: "delete" }).success).toBe(false);
    expect(params.safeParse({ labels }).success).toBe(false);
    expect(
      params.safeParse({ labels, action: "reset", cpId: "CP" }).success,
    ).toBe(false);
  });

  it("reports every matched, succeeded and failed id", () => {
    const result = METHODS["cp.bulk"].result;
    expect(
      result.safeParse({
        matched: ["A", "B"],
        succeeded: ["A"],
        failed: [{ cpId: "B", reason: "Connection timeout" }],
      }).success,
    ).toBe(true);
  });
});

describe("cp.scenario.run (#486)", () => {
  const params = METHODS["cp.scenario.run"].params;
  const labels = { site: "s1" };

  it("accepts a selector, a connector, a template and the run options", () => {
    expect(
      params.safeParse({
        labels,
        connector: 1,
        templateId: "basic-charge",
        evSettings: { maxPower: 7000 },
        strict: true,
        once: true,
      }).success,
    ).toBe(true);
  });

  it("refuses an empty or missing selector", () => {
    const rest = { connector: 1, templateId: "t" };
    expect(params.safeParse({ labels: {}, ...rest }).success).toBe(false);
    expect(params.safeParse(rest).success).toBe(false);
  });

  it("refuses a missing template or connector, a bad connector and unknown fields", () => {
    expect(params.safeParse({ labels, connector: 1 }).success).toBe(false);
    expect(params.safeParse({ labels, templateId: "t" }).success).toBe(false);
    expect(
      params.safeParse({ labels, connector: 0, templateId: "t" }).success,
    ).toBe(false);
    expect(
      params.safeParse({ labels, connector: 1, templateId: "t", cpId: "A" })
        .success,
    ).toBe(false);
  });

  it("reports the scenario id of every started run", () => {
    expect(
      METHODS["cp.scenario.run"].result.safeParse({
        matched: ["A", "B"],
        started: [{ cpId: "A", scenarioId: "s-1" }],
        failed: [{ cpId: "B", reason: "unknown template" }],
      }).success,
    ).toBe(true);
  });
});

describe("sessions.list fleet-wide (#489)", () => {
  const params = METHODS["sessions.list"].params;

  it("accepts no cpId, a selector and a start-time range", () => {
    expect(params.safeParse({}).success).toBe(true);
    expect(
      params.safeParse({
        labels: { site: "s1" },
        outcomes: ["failed"],
        startedFrom: "2026-11-08T00:00:00Z",
        startedTo: "2026-11-08T09:00:00+09:00",
      }).success,
    ).toBe(true);
  });

  it("refuses an empty cpId and an instant without a zone", () => {
    expect(params.safeParse({ cpId: "" }).success).toBe(false);
    expect(params.safeParse({ startedFrom: "2026-11-08" }).success).toBe(false);
    expect(params.safeParse({ startedTo: "2026-11-08T00:00:00" }).success).toBe(
      false,
    );
  });
});

describe("behavior assignment", () => {
  it.each(["cp.create", "cp.update"] as const)(
    "%s takes behavior ids",
    (method) => {
      const parsed = METHODS[method].params.parse({
        cpId: "CP",
        wsUrl: "ws://h",
        behaviors: ["a", "b"],
      });
      expect(parsed.behaviors).toEqual(["a", "b"]);
      expect(
        METHODS[method].params.safeParse({
          cpId: "CP",
          wsUrl: "ws://h",
          behaviors: [""],
        }).success,
      ).toBe(false);
      expect(
        METHODS[method].params.safeParse({
          cpId: "CP",
          wsUrl: "ws://h",
          behaviors: "export default {}",
        }).success,
      ).toBe(false);
    },
  );

  it("cp.create_many and blueprints take them", () => {
    expect(
      METHODS["cp.create_many"].params.safeParse({
        wsUrl: "ws://h",
        count: 2,
        behaviors: ["a"],
      }).success,
    ).toBe(true);
    expect(
      METHODS["blueprint.save"].params.safeParse({
        blueprint: { id: "b", name: "b", params: { behaviors: ["a"] } },
      }).success,
    ).toBe(true);
  });

  it("cp.behaviors.set takes ids or null and nothing else", () => {
    const schema = METHODS["cp.behaviors.set"].params;
    expect(schema.safeParse({ cpId: "C", behaviors: ["a"] }).success).toBe(
      true,
    );
    expect(schema.safeParse({ cpId: "C", behaviors: [] }).success).toBe(true);
    expect(schema.safeParse({ cpId: "C", behaviors: null }).success).toBe(true);
    expect(schema.safeParse({ cpId: "C" }).success).toBe(false);
    expect(
      schema.safeParse({ cpId: "C", behaviors: [], source: "x" }).success,
    ).toBe(false);
  });

  it("behavior.reload and behavior.list take no parameters", () => {
    expect(METHODS["behavior.reload"].params.safeParse({}).success).toBe(true);
    for (const method of ["behavior.reload", "behavior.list"] as const) {
      expect(
        METHODS[method].params.safeParse({ file: "/tmp/x.ts" }).success,
      ).toBe(false);
      expect(
        METHODS[method].params.safeParse({ source: "export default {}" })
          .success,
      ).toBe(false);
    }
  });
});

describe("fleet templates (#445)", () => {
  const member = { cpId: "A1", blueprintId: "ac-22kw" };
  const template = (members: unknown[], extra: object = {}) => ({
    id: "t",
    name: "T",
    groups: [{ name: "g", members }],
    ...extra,
  });
  const ok = (value: unknown) =>
    METHODS["fleet.template.save"].params.safeParse({ template: value })
      .success;

  it("accepts a single id or a numbered range, never both or neither", () => {
    expect(ok(template([member]))).toBe(true);
    expect(
      ok(template([{ idPattern: "A{n:03}", count: 3, blueprintId: "b" }])),
    ).toBe(true);
    expect(ok(template([{ ...member, idPattern: "A{n}", count: 1 }]))).toBe(
      false,
    );
    expect(ok(template([{ blueprintId: "b" }]))).toBe(false);
    expect(ok(template([{ idPattern: "A{n}", blueprintId: "b" }]))).toBe(false);
    expect(ok(template([{ idPattern: "A", count: 2, blueprintId: "b" }]))).toBe(
      false,
    );
    expect(ok(template([{ ...member, startIndex: 3 }]))).toBe(false);
  });

  it("needs a blueprint on every member", () => {
    expect(ok(template([{ cpId: "A1" }]))).toBe(false);
  });

  it("takes the blueprint's parameter block as overrides, and labels", () => {
    expect(
      ok(
        template([
          {
            ...member,
            overrides: { vendor: "V", connectors: 2, autoConnect: true },
            labels: { role: "x" },
          },
        ]),
      ),
    ).toBe(true);
    expect(ok(template([{ ...member, labels: { "bad key": "x" } }]))).toBe(
      false,
    );
  });

  it("refuses repeated group names and more charge points than the cap", () => {
    expect(
      ok({
        id: "t",
        name: "T",
        groups: [
          { name: "g", members: [member] },
          { name: "g", members: [member] },
        ],
      }),
    ).toBe(false);
    const big = Array.from({ length: 6 }, (_, i) => ({
      idPattern: `S${i}-{n}`,
      count: 200,
      blueprintId: "b",
    }));
    expect(ok(template(big))).toBe(false);
    expect(ok(template(big.slice(0, 5)))).toBe(true);
  });

  it("requires at least one group and one member", () => {
    expect(ok({ id: "t", name: "T", groups: [] })).toBe(false);
    expect(ok(template([]))).toBe(false);
  });
});

describe("cp.network_sim.save (#487)", () => {
  const params = METHODS["cp.network_sim.save"].params;
  const labels = { site: "s1" };

  it("accepts a selector with a layer config, or null to clear", () => {
    expect(
      params.safeParse({ labels, config: { enabled: true, rules: {} } })
        .success,
    ).toBe(true);
    expect(params.safeParse({ labels, config: null }).success).toBe(true);
  });

  it("refuses an empty or missing selector, a missing config and unknown fields", () => {
    expect(params.safeParse({ labels: {}, config: null }).success).toBe(false);
    expect(params.safeParse({ config: null }).success).toBe(false);
    expect(params.safeParse({ labels }).success).toBe(false);
    expect(params.safeParse({ labels, config: null, cpId: "A" }).success).toBe(
      false,
    );
  });

  it("answers with cp.bulk's result shape", () => {
    expect(
      METHODS["cp.network_sim.save"].result.safeParse({
        matched: ["A", "S"],
        succeeded: ["A"],
        failed: [{ cpId: "S", reason: "soap_unsupported" }],
      }).success,
    ).toBe(true);
  });
});
