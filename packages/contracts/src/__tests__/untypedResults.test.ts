import { describe, expect, it } from "vitest";
import { z } from "zod";

import { METHODS } from "../methods";

/**
 * Ratchet on untyped results (ARCH-09): the methods whose `result` schema is
 * `ANY` (`z.unknown()`). The server parses every result against its schema,
 * so an untyped result is neither validated nor documented by the contract.
 *
 * The list may only shrink. Typing a result: remove its id here in the same
 * PR, together with a test of the handler's real output (a schema that is
 * too narrow turns a valid answer into `internal`). Adding a method with an
 * untyped result: give it a schema instead; adding it here needs a reason in
 * the PR.
 */
const UNTYPED_RESULTS: readonly string[] = [
  "authorize",
  "connect",
  "continue_scenario_wait",
  "cp.create",
  "cp.delete",
  "cp.update",
  "data_transfer",
  "diagnostics_status_notification",
  "disconnect",
  "ev_disconnected",
  "ev_plug_in",
  "ev_ready",
  "ev_settings.apply_default",
  "events.unsubscribe",
  "extend_scenario_wait",
  "firmware_status_notification",
  "get_auto_meter_config",
  "get_auto_traffic_config",
  "get_charging_profiles",
  "get_ev_settings",
  "get_scenario",
  "get_state_history",
  "heartbeat",
  "list_scenario_templates",
  "list_scenarios",
  "load_scenario",
  "load_scenario_template",
  "log_status_notification",
  "logs.clear",
  "logs.get",
  "modem.command",
  "modem.get",
  "network_sim.cellular.get",
  "network_sim.cellular.save",
  "network_sim.cellular.status",
  "network_sim.cp.get",
  "network_sim.cp.save",
  "network_sim.disconnect.trigger",
  "network_sim.global.get",
  "network_sim.global.save",
  "power.loss",
  "power.restore",
  "remove_connector",
  "remove_scenario",
  "reset",
  "retry_scenario_wait",
  "run_scenario",
  "run_scenario_file",
  "run_scenario_template",
  "scenario_report",
  "scenario_reset",
  "scenario_status",
  "security_event_notification",
  "send_meter_value",
  "server.shutdown",
  "set_auto_meter_config",
  "set_auto_reset_to_available",
  "set_auto_traffic_config",
  "set_ev_settings",
  "set_meter_value",
  "set_mode",
  "set_soc",
  "set_soc_meter_sync",
  "sign_certificate",
  "start_heartbeat",
  "start_transaction",
  "state.reset",
  "step_scenario",
  "stop_all_scenarios",
  "stop_heartbeat",
  "stop_scenario",
  "stop_transaction",
  "transaction_event",
  "update_connector_status",
];

function untypedMethods(): string[] {
  return Object.entries(METHODS as Record<string, { result: z.ZodTypeAny }>)
    .filter(
      ([, def]) =>
        def.result instanceof z.ZodUnknown || def.result instanceof z.ZodAny,
    )
    .map(([id]) => id)
    .sort();
}

describe("untyped method results (ratchet)", () => {
  it("adds no new method with an untyped result", () => {
    const allowed = new Set(UNTYPED_RESULTS);
    const added = untypedMethods().filter((id) => !allowed.has(id));
    expect(
      added,
      "type these results instead of declaring `result: ANY`",
    ).toEqual([]);
  });

  it("lists only methods that are still untyped (remove typed ones)", () => {
    const untyped = new Set(untypedMethods());
    const stale = UNTYPED_RESULTS.filter((id) => !untyped.has(id));
    expect(
      stale,
      "these results are typed or gone now: remove them from UNTYPED_RESULTS",
    ).toEqual([]);
  });

  it("keeps the list sorted and free of duplicates", () => {
    expect([...new Set(UNTYPED_RESULTS)].sort()).toEqual(UNTYPED_RESULTS);
  });
});
