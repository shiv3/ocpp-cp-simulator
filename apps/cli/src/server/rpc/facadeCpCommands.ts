import type { RpcCall } from "@ocpp-cp-simulator/contracts/index";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import type { FileReloadManager } from "../FileReloadManager";
import type { RegistryChargePointService } from "../RegistryChargePointService";
import { dispatchConfigCommand } from "./facade/config";
import { dispatchLifecycleCommand } from "./facade/lifecycle";
import { dispatchNetworkCommand } from "./facade/network";
import { dispatchPowerCommand } from "./facade/power";
import { dispatchScenarioCommand } from "./facade/scenario";
import type { FacadeDispatchResult } from "./facade/shared";
import { dispatchTransactionCommand } from "./facade/transactions";

export type { FacadeDispatchResult } from "./facade/shared";

export async function dispatchFacadeCpCommand(
  chargePointService: RegistryChargePointService,
  call: RpcCall,
  id: string,
  /** Null unless the daemon runs with `--watch` (#314). */
  fileReload: FileReloadManager | null = null,
  /** The `--state-db`, when there is one. Separate from `fileReload` on
   *  purpose: a `watched_scenario_files` row is a fact about stored state, so
   *  invalidating it must not depend on this daemon happening to watch (#314). */
  database: Database | null = null,
): Promise<FacadeDispatchResult> {
  switch (call.method) {
    case "connect":
    case "disconnect":
    case "reset":
    case "status":
    case "heartbeat":
    case "start_heartbeat":
    case "stop_heartbeat":
      return dispatchLifecycleCommand(chargePointService, call, id);
    case "start_transaction":
    case "stop_transaction":
    case "transaction_event":
    case "authorize":
      return dispatchTransactionCommand(chargePointService, call, id);
    case "data_transfer":
    case "send_ocpp_call":
    case "send_ocpp_send":
    case "wait_for":
    case "wait_quiet":
    case "send_raw_frame":
    case "set_response_override":
    case "clear_response_overrides":
    case "send_call_result_error":
    case "get_15118_ev_certificate":
    case "get_auth_cache":
    case "seed_auth_cache":
    case "clear_auth_cache":
    case "diagnostics_status_notification":
    case "firmware_status_notification":
    case "log_status_notification":
    case "security_event_notification":
    case "sign_certificate":
      return dispatchNetworkCommand(chargePointService, call, id);
    case "update_connector_status":
    case "ev_disconnected":
    case "ev_plug_in":
    case "ev_ready":
    case "set_meter_value":
    case "send_meter_value":
    case "remove_connector":
    case "set_ev_settings":
    case "get_ev_settings":
    case "set_auto_traffic_config":
    case "get_auto_traffic_config":
    case "set_auto_meter_config":
    case "get_auto_meter_config":
    case "set_auto_reset_to_available":
    case "set_mode":
    case "set_soc":
    case "set_soc_meter_sync":
      return dispatchPowerCommand(chargePointService, call, id);
    case "get_charging_profiles":
    case "get_state_history":
      return dispatchConfigCommand(chargePointService, call, id);
    case "list_scenario_templates":
    case "load_scenario_template":
    case "load_scenario":
    case "list_scenarios":
    case "run_scenario":
    case "scenario_status":
    case "scenario_report":
    case "get_scenario":
    case "stop_scenario":
    case "scenario_reset":
    case "step_scenario":
    case "extend_scenario_wait":
    case "retry_scenario_wait":
    case "continue_scenario_wait":
    case "stop_all_scenarios":
    case "remove_scenario":
    case "run_scenario_file":
    case "run_scenario_template":
      return dispatchScenarioCommand(chargePointService, call, id, {
        fileReload,
        database,
      });
    default:
      return { handled: false };
  }
}
