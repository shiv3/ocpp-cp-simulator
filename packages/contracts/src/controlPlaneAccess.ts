// Control-plane authorization vocabulary (#979): which permission every RPC
// method, event subscription scope and HTTP route needs.
//
// Not to be confused with `authorization.ts`, the OCPP Authorization Cache
// (CSMS-facing idTag authorization). This file is about who may drive the
// daemon, and nothing here changes OCPP behaviour.
//
// Data only. The check itself (`authorize*`) and the principal live on the
// daemon (`apps/cli/src/server/authz.ts`); the web console may read this table
// later for permission-aware UI, which is cosmetic, never the boundary.

import type { METHODS } from "./methods";

/** Every granular permission. Append only: the ids may end up in tokens and
 *  role configuration. */
export const CONTROL_PERMISSIONS = [
  /** Read charge points, their status, settings, timelines and sessions. */
  "cp:read",
  /** Drive existing charge points: connect, transactions, EV, OCPP sends. */
  "cp:operate",
  /** Create, change and delete charge points, blueprints, fleets, profiles. */
  "cp:write",
  "scenario:read",
  /** Load and run scenarios and control running ones. */
  "scenario:execute",
  /** Save, replace and delete stored scenario definitions. */
  "scenario:write",
  "logs:read",
  /** Clear stored logs. */
  "logs:manage",
  "config:read",
  "config:write",
  /** Write OCPP configuration keys, which include credentials. */
  "secrets:manage",
  /** Install or reload user-supplied behavior code (`--allow-behavior-code`). */
  "behavior:code",
  /** Daemon-wide destructive operations: shutdown, global reset. */
  "server:manage",
  /** Receive every charge point's events through the `"*"` room. */
  "events:all",
  /** Read `GET /metrics`. */
  "metrics:read",
] as const;
export type ControlPermission = (typeof CONTROL_PERMISSIONS)[number];

/**
 * Required by entries every authenticated principal may use (reading the
 * daemon version, leaving a room). Still needs a principal: an
 * unauthenticated caller has none and is refused.
 */
export const ANY_PRINCIPAL = "any-principal" as const;
export type AccessRequirement = ControlPermission | typeof ANY_PRINCIPAL;

type RpcMethodName = keyof typeof METHODS;

/**
 * The permission each RPC method needs. Typed over every method key, so a new
 * method without an entry does not compile; a test checks the same at
 * runtime and that no entry names a method that no longer exists.
 */
export const METHOD_PERMISSIONS: Record<RpcMethodName, AccessRequirement> = {
  // CP lifecycle and OCPP traffic
  connect: "cp:operate",
  disconnect: "cp:operate",
  reset: "cp:operate",
  status: "cp:read",
  heartbeat: "cp:operate",
  start_heartbeat: "cp:operate",
  stop_heartbeat: "cp:operate",
  start_transaction: "cp:operate",
  stop_transaction: "cp:operate",
  transaction_event: "cp:operate",
  authorize: "cp:operate",
  data_transfer: "cp:operate",
  send_ocpp_call: "cp:operate",
  send_ocpp_send: "cp:operate",
  send_raw_frame: "cp:operate",
  wait_for: "cp:read",
  wait_quiet: "cp:read",
  set_response_override: "cp:operate",
  clear_response_overrides: "cp:operate",
  send_call_result_error: "cp:operate",
  get_auth_cache: "cp:read",
  seed_auth_cache: "cp:operate",
  clear_auth_cache: "cp:operate",
  diagnostics_status_notification: "cp:operate",
  firmware_status_notification: "cp:operate",
  log_status_notification: "cp:operate",
  security_event_notification: "cp:operate",
  sign_certificate: "cp:operate",
  get_15118_ev_certificate: "cp:operate",
  // Connectors, EV and meter
  update_connector_status: "cp:operate",
  ev_disconnected: "cp:operate",
  ev_plug_in: "cp:operate",
  ev_ready: "cp:operate",
  set_meter_value: "cp:operate",
  send_meter_value: "cp:operate",
  remove_connector: "cp:write",
  set_ev_settings: "cp:operate",
  get_ev_settings: "cp:read",
  set_auto_meter_config: "cp:operate",
  get_auto_meter_config: "cp:read",
  set_auto_traffic_config: "cp:operate",
  get_auto_traffic_config: "cp:read",
  set_auto_reset_to_available: "cp:operate",
  set_mode: "cp:operate",
  set_soc: "cp:operate",
  set_soc_meter_sync: "cp:operate",
  get_charging_profiles: "cp:read",
  get_state_history: "cp:read",
  // Scenarios on one charge point
  list_scenario_templates: "scenario:read",
  load_scenario_template: "scenario:execute",
  load_scenario: "scenario:execute",
  list_scenarios: "scenario:read",
  run_scenario: "scenario:execute",
  run_scenario_file: "scenario:execute",
  run_scenario_template: "scenario:execute",
  scenario_status: "scenario:read",
  scenario_report: "scenario:read",
  get_scenario: "scenario:read",
  stop_scenario: "scenario:execute",
  scenario_reset: "scenario:execute",
  step_scenario: "scenario:execute",
  extend_scenario_wait: "scenario:execute",
  retry_scenario_wait: "scenario:execute",
  continue_scenario_wait: "scenario:execute",
  stop_all_scenarios: "scenario:execute",
  remove_scenario: "scenario:execute",
  // Modem, network simulation, power
  "modem.get": "cp:read",
  "modem.command": "cp:operate",
  "network_sim.global.get": "config:read",
  "network_sim.global.save": "config:write",
  "network_sim.cp.get": "cp:read",
  "network_sim.cp.save": "cp:write",
  "network_sim.cellular.get": "cp:read",
  "network_sim.cellular.save": "cp:write",
  "network_sim.cellular.status": "cp:read",
  "network_sim.disconnect.trigger": "cp:operate",
  "power.loss": "cp:operate",
  "power.restore": "cp:operate",
  // Registry, blueprints and fleets
  "cp.list": "cp:read",
  "cp.create": "cp:write",
  // The daemon opens a connection to a caller-chosen URL.
  "cp.probe": "cp:write",
  "blueprint.list": "cp:read",
  "blueprint.save": "cp:write",
  "blueprint.delete": "cp:write",
  // Converts and stores a blueprint, as blueprint.save does (#331).
  "blueprint.import_oecs": "cp:write",
  "cp.create_many": "cp:write",
  "fleet.template.list": "cp:read",
  "fleet.template.get": "cp:read",
  "fleet.template.save": "cp:write",
  "fleet.template.delete": "cp:write",
  "fleet.create": "cp:write",
  "cp.update": "cp:write",
  "cp.delete": "cp:write",
  "cp.labels.set": "cp:write",
  "cp.behaviors.set": "behavior:code",
  "behavior.list": "cp:read",
  "behavior.reload": "behavior:code",
  "cp.bulk": "cp:operate",
  "cp.scenario.run": "scenario:execute",
  "cp.network_sim.save": "cp:write",
  // Daemon-wide
  "logs.get": "logs:read",
  "logs.info": "logs:read",
  "logs.clear": "logs:manage",
  "state.reset": "server:manage",
  "config.get": "config:read",
  "config.save": "config:write",
  "scenario.templates": "scenario:read",
  "scenario.runs.list": "scenario:read",
  "timeline.get": "cp:read",
  "sessions.list": "cp:read",
  // #1085: a station's state as a file. Exporting it with `includeSecrets`
  // also needs `secrets:manage` (see PARAM_PERMISSIONS). Importing replaces the
  // station's state, and the file may carry its credentials, so it needs
  // `secrets:manage`, like writing a configuration key.
  "cp.snapshot.export": "cp:read",
  "cp.snapshot.import": "secrets:manage",
  "cp.config_keys.get": "cp:read",
  "cp.config_keys.set": "secrets:manage",
  "cp.options.get": "cp:read",
  "cp.options.set": "cp:write",
  "scenario.definitions.list": "scenario:read",
  "scenario.definitions.save": "scenario:write",
  "scenario.definitions.replace": "scenario:write",
  "scenario.definitions.delete": "scenario:write",
  "connector_settings.auto_meter.get": "cp:read",
  "connector_settings.auto_meter.save": "cp:write",
  "connector_settings.auto_traffic.get": "cp:read",
  "connector_settings.auto_traffic.save": "cp:write",
  "connector_settings.soc_meter_sync.get": "cp:read",
  "connector_settings.soc_meter_sync.save": "cp:write",
  "ev_settings.apply_default": "cp:write",
  "server.shutdown": "server:manage",
  "server.info": ANY_PRINCIPAL,
  // Joining a room is decided per scope (EVENT_SCOPE_PERMISSIONS); leaving
  // one never reveals anything.
  "events.subscribe": ANY_PRINCIPAL,
  "events.unsubscribe": ANY_PRINCIPAL,
  // Saved vehicle profiles and the catalog import (spends the daemon's key)
  "vehicle_profiles.list": "cp:read",
  "vehicle_profiles.save": "cp:write",
  "vehicle_profiles.delete": "cp:write",
  "vehicle_catalog.list_makes": "cp:write",
  "vehicle_catalog.search_models": "cp:write",
  "vehicle_catalog.list_variants": "cp:write",
  "vehicle_catalog.get_variant": "cp:write",
  // External electrical limits (#931): the lease a site energy system sets,
  // renews and clears on a station.
  "electrical.limit.set": "cp:operate",
  "electrical.limit.renew": "cp:operate",
  "electrical.limit.clear": "cp:operate",
  "electrical.limit.get": "cp:read",
  "electrical.snapshot": "cp:read",
  // The shared TLS root registry (#1143). Importing or deleting a root
  // changes which servers every station trusts, so it needs the permission
  // of writing a credential, not the one of installing a certificate.
  "tls_root.list": "cp:read",
  "tls_root.import": "secrets:manage",
  "tls_root.delete": "secrets:manage",
  // Stateful hardware faults (#1154) and the monitors of a station (#1156).
  "fault.raise": "cp:operate",
  "fault.clear": "cp:operate",
  "fault.list": "cp:read",
  "cp.monitors.get": "cp:read",
  // The shared simulated clock: reading it is a station fact, moving it
  // changes the time of every station of the daemon.
  "clock.get": "cp:read",
  "clock.set": "server:manage",
  "clock.advance": "server:manage",
  "clock.settle": "server:manage",
};

/**
 * Methods whose requirement also depends on their params: the permission here
 * is needed in addition to the one in METHOD_PERMISSIONS, when `applies` says
 * so. Keep the list short; a method belongs here only when one of its params
 * makes the call do something a lower permission must not.
 */
export const PARAM_PERMISSIONS: Partial<
  Record<
    RpcMethodName,
    {
      readonly needs: ControlPermission;
      readonly applies: (params: Record<string, unknown>) => boolean;
    }
  >
> = {
  // The exported file then carries the station's credentials.
  "cp.snapshot.export": {
    needs: "secrets:manage",
    applies: (params) =>
      params.includeSecrets !== undefined && params.includeSecrets !== false,
  },
};

/** The fixed `events.subscribe` scopes; any other accepted scope is a cpId. */
export const FIXED_EVENT_SCOPES = [
  "*",
  "registry",
  "config",
  "scenario-definitions",
  "file-reload",
  "transactions",
  "summaries",
] as const;
export type FixedEventScope = (typeof FIXED_EVENT_SCOPES)[number];

/** The kinds of subscription scope: each fixed one, and one room per CP. */
export type EventScopeKind = FixedEventScope | "cp";

/**
 * What joining each kind of room needs. `"*"` delivers every charge point's
 * events, so it has its own permission rather than riding on `cp:read`.
 */
export const EVENT_SCOPE_PERMISSIONS: Record<
  EventScopeKind,
  ControlPermission
> = {
  "*": "events:all",
  registry: "cp:read",
  config: "config:read",
  "scenario-definitions": "scenario:read",
  "file-reload": "config:read",
  transactions: "events:all",
  summaries: "cp:read",
  cp: "cp:read",
};

export function eventScopeKind(scope: string): EventScopeKind {
  return (FIXED_EVENT_SCOPES as readonly string[]).includes(scope)
    ? (scope as FixedEventScope)
    : "cp";
}

/**
 * The daemon's HTTP routes and what each needs past the network gate and
 * Basic Auth. `public` routes carry no control-plane data; `ocpp` is the
 * CSMS→CP SOAP callback, which is OCPP-side and guarded by the route's
 * charge-point checks, not by a control-plane principal. `/mcp` is
 * authorized per call (every tool goes through the RPC dispatch).
 */
export const HTTP_ROUTE_ACCESS = {
  health: "public",
  static: "public",
  "soap-callback": "ocpp",
  mcp: "per-call",
  metrics: "metrics:read",
} as const satisfies Record<
  string,
  "public" | "ocpp" | "per-call" | ControlPermission
>;
export type HttpRoute = keyof typeof HTTP_ROUTE_ACCESS;

/**
 * Provisional role presets from the #979 proposal. Nothing maps a principal
 * to them yet (every principal the daemon builds today has every
 * permission); they exist so the boundary can be tested with a narrower
 * principal and are open for the maintainers to change.
 */
const VIEWER: readonly ControlPermission[] = [
  "cp:read",
  "scenario:read",
  "logs:read",
  "config:read",
];
const OPERATOR: readonly ControlPermission[] = [
  ...VIEWER,
  "cp:operate",
  "scenario:execute",
];
const EDITOR: readonly ControlPermission[] = [
  ...OPERATOR,
  "cp:write",
  "scenario:write",
  "config:write",
];
export const ROLE_PRESETS = {
  viewer: VIEWER,
  operator: OPERATOR,
  editor: EDITOR,
  admin: CONTROL_PERMISSIONS,
} as const satisfies Record<string, readonly ControlPermission[]>;
export type RolePreset = keyof typeof ROLE_PRESETS;
