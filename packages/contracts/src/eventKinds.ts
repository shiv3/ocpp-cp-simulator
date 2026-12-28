/** The events of a station: `evt.event` of a `kind: "cp"` push. */
export const STATION_EVENT_KINDS = [
  "connected",
  "boot_notification",
  "disconnected",
  "status_change",
  "error",
  "connector_status",
  "status_notification_suppressed",
  "transaction_started",
  "tariff_cost",
  "transaction_stopped",
  "meter_value",
  "log",
  "scenario_started",
  "scenario_completed",
  "scenario_error",
  "scenario_state_changed",
  "scenario_node_execute",
  "electrical_limit",
  "timeline_entry",
  "charging_session",
  "scenario_run_recorded",
  "scenario_wait_changed",
  "connector_availability",
  "connector_soc",
  "connector_mode",
  "connector_auto_reset",
  "connector_auto_meter",
  "connector_ev_settings",
  "connector_charging_profile",
  "connector_charging_profiles",
  "state_history_entry",
  "connector_removed",
  "heartbeat",
  "csms_call_received",
  "csms_call_completed",
  "config_changed",
] as const;
export type StationEventKind = (typeof STATION_EVENT_KINDS)[number];

/** The other pushes, by their `kind`. */
export const DAEMON_EVENT_KINDS = [
  "registry",
  "config",
  "scenario-definitions",
  "file-reload",
  "summaries",
] as const;

/** What the `events` of `events.subscribe` can name. */
export const EVENT_KINDS = [
  ...STATION_EVENT_KINDS,
  ...DAEMON_EVENT_KINDS,
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
