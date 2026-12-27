import { z } from "zod";
import { ARRAY_1000, PER_STATION, STR_256, STR_64K } from "../limits";

/** Largest OECS document `blueprint.import_oecs` takes, in UTF-16 units. */
export const OECS_DOCUMENT_MAX_CHARS = 524_288;
import {
  cpListItemSchema,
  simulatorConfigInputSchema,
  wireSimulatorConfigSchema,
} from "../events";
import { subscribeParamsSchema, subscribeResultSchema } from "../envelope";
import { connectionProbeResultSchema } from "../connectionProbe";
import { storedLogsInfoSchema } from "../storedLogsInfo";
import {
  tlsRootFingerprintSchema,
  tlsRootImportParamsSchema,
  tlsRootImportResultSchema,
  tlsRootSchema,
} from "../tlsRoot";
import { labelsSchema } from "../labels";
import {
  STATION_OPTION_PATHS,
  stationOptionsSchema,
  stationOptionsViewSchema,
} from "../stationOptions";
import { CHARGING_SESSION_OUTCOMES } from "../chargingSession";
import { SCENARIO_RUN_EXECUTION_STATES, SCENARIO_VERDICTS } from "../scenario";
import {
  TIMELINE_DEFAULT_CAPACITY,
  TIMELINE_FORMAT_VERSION,
  TIMELINE_KINDS,
} from "../timeline";
import {
  CONN_POS,
  CONN_DEF,
  EMPTY,
  STOP_ON_CLOSE,
  NON_EMPTY_STR,
  ANY,
  SCENARIO_RUNS_PAGE_MAX,
  CHARGING_SESSIONS_PAGE_MAX,
  ISO_INSTANT,
  chargingSessionSchema,
  CONFIG_KEY_SET_STATUSES,
  configKeyInfoSchema,
  variableMonitorSchema,
  timelineEntrySchema,
  OBJ,
  SCENARIO_OBJ,
} from "../schemas/common";
import {
  scenarioTemplateInfoSchema,
  connectorSettingsParamsSchema,
  createParamsSchema,
  cpListParamsSchema,
  cpProbeParamsSchema,
  cpSnapshotExportParamsSchema,
  cpSnapshotImportParamsSchema,
  cpLabelsSetParamsSchema,
  cpBehaviorsSetParamsSchema,
  behaviorListResultSchema,
  behaviorReloadParamsSchema,
  behaviorReloadResultSchema,
  cpBulkParamsSchema,
  cpBulkResultSchema,
  cpScenarioRunParamsSchema,
  cpNetworkSimSaveParamsSchema,
  cpScenarioRunResultSchema,
  updateParamsSchema,
} from "../schemas/cp";
import {
  blueprintSchema,
  fleetTemplateSchema,
  fleetCreateParamsSchema,
  fleetCreateResultSchema,
  serverInfoSchema,
  createManyFromBlueprintSchema,
} from "../schemas/fleet";

export const DAEMON_METHODS = {
  "cp.list": {
    params: cpListParamsSchema,
    result: PER_STATION(cpListItemSchema),
  },
  "cp.create": { params: createParamsSchema, result: ANY },
  // #1132: one WebSocket handshake as the station would open it, then closed.
  // No OCPP message is sent and nothing is created; a refused connection is
  // the verdict (`ok: false`), not an error.
  "cp.probe": {
    params: cpProbeParamsSchema,
    result: connectionProbeResultSchema,
  },
  // Partial success is the result, not an error: one unreachable CSMS URL must
  // not roll back the charge points that came up fine, so failures are
  // reported per id instead of thrown.
  // The result carries the built-ins as well as the stored ones, so the cap
  // has to leave room for them — `blueprint.save` enforces the matching
  // ceiling on stored blueprints rather than letting the list outgrow this.
  "blueprint.list": { params: EMPTY, result: ARRAY_1000(blueprintSchema) },
  "blueprint.save": {
    params: z.object({ blueprint: blueprintSchema }),
    result: z.object({ id: STR_256 }),
  },
  "blueprint.delete": {
    // `.min(1)` like `blueprintSchema.id`: an empty id names no blueprint.
    params: z.object({ id: STR_256.min(1) }),
    result: z.object({ ok: z.literal(true) }),
  },
  // #1143: the daemon's shared TLS root registry. Public CA certificates only.
  "tls_root.list": { params: EMPTY, result: ARRAY_1000(tlsRootSchema) },
  "tls_root.import": {
    params: tlsRootImportParamsSchema,
    result: tlsRootImportResultSchema,
  },
  "tls_root.delete": {
    params: z.object({ fingerprint: tlsRootFingerprintSchema }),
    result: z.object({ ok: z.literal(true) }),
  },
  // #331: one OECS charger model document, converted and stored as a
  // blueprint. The caller passes the document text; the daemon never fetches
  // it, and hashes the text's UTF-8 bytes for the provenance.
  "blueprint.import_oecs": {
    params: z.object({
      document: z
        .string()
        .min(1)
        .max(OECS_DOCUMENT_MAX_CHARS)
        .describe("The OECS document as JSON text, exactly as read"),
      ocppVersion: z
        .enum(["OCPP-1.6J", "OCPP-1.6S", "OCPP-2.0.1", "OCPP-2.1"])
        .optional()
        .describe("Required when the document declares several"),
      id: STR_256.min(1).optional(),
      name: STR_256.min(1).optional(),
      uri: z
        .string()
        .max(1_024)
        .optional()
        .describe("Where the document came from; informative only"),
      overwrite: z
        .boolean()
        .optional()
        .describe("Replace a stored blueprint with the same id"),
    }),
    result: z.object({
      id: STR_256,
      replaced: z.boolean(),
      warnings: z
        .array(z.object({ pointer: z.string().max(1_024), message: STR_64K }))
        .max(100),
      unmapped: ARRAY_1000(z.string().max(1_024)),
    }),
  },
  "cp.create_many": {
    params: createManyFromBlueprintSchema,
    result: z.object({
      created: ARRAY_1000(STR_64K),
      failed: ARRAY_1000(z.object({ cpId: STR_64K, reason: STR_64K })),
    }),
  },
  "fleet.template.list": {
    params: EMPTY,
    result: ARRAY_1000(fleetTemplateSchema),
  },
  "fleet.template.get": {
    params: z.object({ id: STR_256.min(1) }),
    result: fleetTemplateSchema,
  },
  "fleet.template.save": {
    params: z.object({ template: fleetTemplateSchema }),
    result: z.object({ id: STR_256 }),
  },
  "fleet.template.delete": {
    params: z.object({ id: STR_256.min(1) }),
    result: z.object({ ok: z.literal(true) }),
  },
  // Partial success is the result, like `cp.create_many`.
  "fleet.create": {
    params: fleetCreateParamsSchema,
    result: fleetCreateResultSchema,
  },
  "cp.update": { params: updateParamsSchema, result: ANY },
  // #1085: the state of a station as one versioned file, and back. The file is
  // checked on import (version, topology, schema), not by this schema, so a
  // refusal answers with its own message.
  "cp.snapshot.export": {
    params: cpSnapshotExportParamsSchema,
    result: z.object({ file: z.record(z.string(), z.unknown()) }),
  },
  "cp.snapshot.import": {
    params: cpSnapshotImportParamsSchema,
    result: z.object({
      cpId: STR_64K,
      missingSecrets: ARRAY_1000(STR_256),
      notRestored: ARRAY_1000(STR_256),
      droppedOpenSessions: ARRAY_1000(z.number().int()),
      appliedAvailability: ARRAY_1000(z.number().int()),
      droppedMessages: z.number().int(),
      lapsedReservations: z.number().int(),
      droppedProfiles: z.number().int(),
    }),
  },
  "cp.delete": {
    params: z.object({ cpId: NON_EMPTY_STR, ...STOP_ON_CLOSE }),
    result: ANY,
  },
  "cp.labels.set": {
    params: cpLabelsSetParamsSchema,
    result: z.object({ cpId: STR_64K }),
  },
  "cp.behaviors.set": {
    params: cpBehaviorsSetParamsSchema,
    result: z.object({
      cpId: STR_64K,
      /** The ids the charge point runs now. */
      behaviors: ARRAY_1000(STR_256),
    }),
  },
  "behavior.list": {
    params: z.object({}).strict(),
    result: behaviorListResultSchema,
  },
  "behavior.reload": {
    params: behaviorReloadParamsSchema,
    result: behaviorReloadResultSchema,
  },
  // #470: partial success is the result, like `cp.create_many`: every
  // selected id is in `matched`, then in exactly one of the other two.
  "cp.bulk": { params: cpBulkParamsSchema, result: cpBulkResultSchema },
  // #486: `cp.bulk`'s selector, a scenario template instead of an action.
  "cp.scenario.run": {
    params: cpScenarioRunParamsSchema,
    result: cpScenarioRunResultSchema,
  },
  // #487: `network_sim.cp.save` on a selector; `cp.bulk`'s result.
  "cp.network_sim.save": {
    params: cpNetworkSimSaveParamsSchema,
    result: cpBulkResultSchema,
  },
  // `limit` selects the NEWEST n entries (tail), not the oldest -- it used to
  // be the oldest, which made the parameter useless on a charge point that had
  // been up for days. `offset` pages backwards from the newest; `order`
  // controls the direction of the returned window ("asc" = oldest first).
  "logs.get": {
    params: z.object({
      cpId: NON_EMPTY_STR,
      limit: z.number().int().positive().optional(),
      offset: z.number().int().min(0).optional(),
      order: z.enum(["asc", "desc"]).optional(),
    }),
    result: ANY,
  },
  // What `logs.get` cannot tell, being a plain list: whether lines are missing
  // before the first one. Ask after `logs.get`, so the count is never too low.
  "logs.info": {
    params: z.object({ cpId: NON_EMPTY_STR }),
    result: storedLogsInfoSchema,
  },
  "logs.clear": { params: z.object({ cpId: NON_EMPTY_STR }), result: ANY },
  "state.reset": { params: EMPTY, result: ANY },
  "config.get": {
    params: EMPTY,
    result: wireSimulatorConfigSchema.nullable(),
  },
  "config.save": {
    params: z.object({ config: simulatorConfigInputSchema.nullable() }),
    result: z.object({ ok: z.literal(true) }),
  },
  "scenario.templates": {
    params: EMPTY,
    result: ARRAY_1000(scenarioTemplateInfoSchema),
  },
  // #388: the daemon's finished runs across charge points, newest first by
  // start time. Summaries only — `scenario_report` returns one run's full
  // report. Every filter is an exact match; `total` counts the filtered runs
  // before paging.
  "scenario.runs.list": {
    params: z.object({
      runId: NON_EMPTY_STR.optional(),
      cpId: NON_EMPTY_STR.optional(),
      connectorId: CONN_POS.optional(),
      scenarioId: NON_EMPTY_STR.optional(),
      verdict: z.enum(SCENARIO_VERDICTS).optional(),
      executionState: z.enum(SCENARIO_RUN_EXECUTION_STATES).optional(),
      limit: z.number().int().min(1).max(SCENARIO_RUNS_PAGE_MAX).optional(),
      offset: z.number().int().min(0).optional(),
    }),
    result: z.object({
      runs: z.array(ANY).max(SCENARIO_RUNS_PAGE_MAX),
      total: z.number().int().min(0),
    }),
  },
  // #448: a charge point's operational timeline, windowed like `logs.get`
  // (`limit` = newest N, `offset` pages back, `order` of the window). Every
  // filter is an exact match; `total` counts the filtered entries before
  // windowing. Kinds and correlation rules: docs/concepts/operational-timeline.md.
  "timeline.get": {
    params: z.object({
      cpId: NON_EMPTY_STR,
      connectorId: CONN_POS.optional(),
      runId: NON_EMPTY_STR.optional(),
      incidentId: NON_EMPTY_STR.optional(),
      kinds: z
        .array(z.enum(TIMELINE_KINDS))
        .min(1)
        .max(TIMELINE_KINDS.length)
        .optional(),
      limit: z.number().int().min(1).max(TIMELINE_DEFAULT_CAPACITY).optional(),
      offset: z.number().int().min(0).optional(),
      order: z.enum(["asc", "desc"]).optional(),
    }),
    result: z.object({
      version: z.literal(TIMELINE_FORMAT_VERSION),
      entries: z.array(timelineEntrySchema).max(TIMELINE_DEFAULT_CAPACITY),
      total: z.number().int().min(0),
    }),
  },
  // #489: `cpId` omitted lists across every charge point (like
  // `scenario.runs.list`), newest start first, ties by record order. `labels`
  // narrows a fleet-wide listing to a selector (`{}` = all, as in `cp.list`);
  // `startedFrom` (inclusive) / `startedTo` (exclusive) bound the start time.
  "sessions.list": {
    params: z.object({
      cpId: NON_EMPTY_STR.optional(),
      labels: labelsSchema.optional(),
      startedFrom: ISO_INSTANT.optional(),
      startedTo: ISO_INSTANT.optional(),
      connectorId: CONN_POS.optional(),
      outcomes: z
        .array(z.enum(CHARGING_SESSION_OUTCOMES))
        .min(1)
        .max(CHARGING_SESSION_OUTCOMES.length)
        .optional(),
      limit: z.number().int().min(1).max(CHARGING_SESSIONS_PAGE_MAX).optional(),
      offset: z.number().int().min(0).optional(),
      order: z.enum(["asc", "desc"]).optional(),
    }),
    result: z.object({
      sessions: z.array(chargingSessionSchema).max(CHARGING_SESSIONS_PAGE_MAX),
      total: z.number().int().min(0),
    }),
  },
  // #612: a running charge point's OCPP configuration keys (1.6 keys; for 2.x
  // the keys the Device Model registry registers). `cp.config_keys.set` fails
  // with `not_found` for a key the charge point does not have and
  // `invalid_params` for a read-only key or a value the key refuses.
  "cp.config_keys.get": {
    params: z.object({
      cpId: NON_EMPTY_STR,
      /** Key names; absent or empty lists every key. */
      keys: z.array(STR_256.min(1)).max(1000).optional(),
    }),
    result: z.object({
      keys: z.array(configKeyInfoSchema).max(5000),
      unknown: z.array(STR_256).max(1000),
    }),
  },
  "cp.config_keys.set": {
    params: z.object({
      cpId: NON_EMPTY_STR,
      key: STR_256.min(1),
      /** The value as ChangeConfiguration carries it; a list is comma-separated. */
      value: STR_64K,
    }),
    result: z.object({
      key: STR_256,
      status: z.enum(CONFIG_KEY_SET_STATUSES),
    }),
  },
  // Station options of a running charge point (see `stationOptionsSchema`).
  // `cp.options.set` writes the runtime layer: `set` gives values, `remove`
  // names options whose runtime value goes (back to the layer below).
  // `invalid_params` for a value the station's version refuses (a decimal
  // comma on 2.x), `not_found` for an unknown cpId. Every option is read when
  // a decision is made, so a write is in force at once.
  "cp.options.get": {
    params: z.object({ cpId: NON_EMPTY_STR }),
    result: stationOptionsViewSchema,
  },
  "cp.options.set": {
    params: z.object({
      cpId: NON_EMPTY_STR,
      set: stationOptionsSchema.optional(),
      remove: z.array(z.enum(STATION_OPTION_PATHS)).max(10).optional(),
    }),
    result: stationOptionsViewSchema.extend({
      /** The options this call wrote or removed, by dotted path. */
      changed: z.array(z.enum(STATION_OPTION_PATHS)),
    }),
  },
  // #1156: a running charge point's installed variable monitors (OCPP 2.x
  // block N), monitoring level and base. Read-only; `supported` is false on a
  // 1.6 station. `not_found` for an unknown charge point.
  "cp.monitors.get": {
    params: z.object({ cpId: NON_EMPTY_STR }),
    result: z.object({
      supported: z.boolean(),
      level: z.number().int().min(0).max(9),
      base: z.enum(["All", "FactoryDefault", "HardWiredOnly"]),
      monitors: z.array(variableMonitorSchema).max(5000),
    }),
  },
  "scenario.definitions.list": {
    params: z.object({ cpId: STR_64K, connectorId: CONN_DEF }),
    result: ARRAY_1000(SCENARIO_OBJ()),
  },
  "scenario.definitions.save": {
    params: z.object({
      cpId: STR_64K,
      connectorId: CONN_DEF,
      definition: SCENARIO_OBJ(),
    }),
    result: SCENARIO_OBJ(),
  },
  "scenario.definitions.replace": {
    params: z.object({
      cpId: STR_64K,
      connectorId: CONN_DEF,
      definitions: ARRAY_1000(SCENARIO_OBJ()),
    }),
    result: ARRAY_1000(SCENARIO_OBJ()),
  },
  "scenario.definitions.delete": {
    params: z.object({
      cpId: STR_64K,
      connectorId: CONN_DEF,
      definitionId: STR_64K,
    }),
    result: z.object({ ok: z.literal(true) }),
  },
  "connector_settings.auto_meter.get": {
    params: connectorSettingsParamsSchema,
    result: OBJ().nullable(),
  },
  "connector_settings.auto_meter.save": {
    params: connectorSettingsParamsSchema.extend({ config: OBJ() }),
    result: z.object({ ok: z.literal(true) }),
  },
  "connector_settings.auto_traffic.get": {
    params: connectorSettingsParamsSchema,
    result: OBJ().nullable(),
  },
  "connector_settings.auto_traffic.save": {
    params: connectorSettingsParamsSchema.extend({ config: OBJ() }),
    result: z.object({ ok: z.literal(true) }),
  },
  "connector_settings.soc_meter_sync.get": {
    params: connectorSettingsParamsSchema,
    result: z.boolean(),
  },
  "connector_settings.soc_meter_sync.save": {
    params: connectorSettingsParamsSchema.extend({ enabled: z.boolean() }),
    result: z.object({ ok: z.literal(true) }),
  },
  // Daemon-wide (not per-CP): pushes Default EV Settings onto every
  // connector of every registered CP, unless a connector currently has an
  // explicit/scenario override active (#105). Distinct from the per-CP
  // `set_ev_settings`, which always marks an override. `settings` may be
  // partial: it is merged onto the built-in defaults, so an omitted field
  // reads back as its default (#333).
  "ev_settings.apply_default": {
    params: z.object({ settings: OBJ() }),
    result: ANY,
  },
  "server.shutdown": { params: EMPTY, result: ANY },
  // Daemon-wide facts a client needs before it can shape a request: the
  // SOAP public base (`--soap-public-base-url` or the `--soap-tunnel`
  // origin) that `cp.create` derives a missing callback URL from (#183).
  "server.info": { params: EMPTY, result: serverInfoSchema },
  "events.subscribe": {
    params: subscribeParamsSchema,
    result: subscribeResultSchema,
  },
  "events.unsubscribe": { params: z.object({ scope: STR_64K }), result: ANY },
} satisfies Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;
