import { chargerCapabilitiesSchema } from "../chargerCapabilities";
import { stationTopologySchema } from "../stationTopology";
import { z } from "zod";
import {
  ARRAY_1000,
  PER_STATION,
  CP_CREATE_MANY_MAX,
  STR_256,
  STR_1K,
  OBJ_MAX_BYTES,
  SNAPSHOT_FILE_MAX_BYTES,
  STR_64K,
  boundedObject,
} from "../limits";
import { labelsSchema } from "../labels";
import { ID_TOKEN_TYPE_VALUES } from "../transactionVocabulary";
import { modemConfigSchema } from "../modem";
import { tlsTrustSchema } from "../tlsRoot";
import { transportConfigSchema } from "../transportConfig";
import {
  CONNECTION_PROBE_DEFAULT_TIMEOUT_MS,
  CONNECTION_PROBE_MAX_TIMEOUT_MS,
} from "../connectionProbe";
import {
  CONN_POS,
  NON_EMPTY_STR,
  OBJ,
  behaviorIdsSchema,
  BEHAVIOR_PARAMS_MAX_BYTES,
  behaviorParamsSchema,
} from "./common";

/**
 * Every field `cp.create` / `cp.update` accept, described in place.
 *
 * The descriptions are here rather than at a call site because the MCP
 * `cp_create` tool builds its input schema from this object (#284). It used
 * to declare its own eight-field copy, which drifted: an agent could not
 * create a SOAP charge point at all, and `securityProfile` /
 * `authorizationKey` were silently dropped — the tool answered success and
 * the station authenticated differently from what was asked. Deriving the
 * tool from this schema is what stops the two from disagreeing again.
 */
export const cpParamsBaseSchema = z.object({
  // ≤ 256, the cap of the rpc envelope and of the CP event envelope: a longer
  // id was created but could not be addressed, and each of its events failed
  // the envelope's parse (SPEC-10).
  cpId: NON_EMPTY_STR.max(256).describe("Charge point identifier"),
  wsUrl: z
    .union([STR_64K, ARRAY_1000(STR_64K).min(1)])
    .describe(
      "CSMS endpoint: ws(s):// for OCPP-J, http(s):// for the SOAP versions. OCPP-J may pass several, and urlDistribution picks between them",
    ),
  idTagPool: z
    .object({
      tags: ARRAY_1000(
        z.union([
          STR_256.min(1),
          z
            .object({
              idToken: STR_256.min(1),
              type: z.enum(ID_TOKEN_TYPE_VALUES).optional(),
            })
            .strict(),
        ]),
      )
        .min(1)
        .optional()
        .describe(
          "Inline idTags: a string, or { idToken, type? } where type is the OCPP 2.x IdToken.type presented for that token (1.6 uses the string only)",
        ),
      file: STR_1K.optional().describe(
        "Path to a JSON file holding an array of idTags (strings or { idToken, type? } objects), resolved at creation and re-read on change only when the daemon runs with --watch",
      ),
      distribution: z
        .enum(["round-robin", "random", "connector-affinity"])
        .optional()
        .describe(
          '"round-robin" (default), "random" (seeded by the cpId, so a run replays), or "connector-affinity" (a connector always presents the same tag)',
        ),
    })
    .refine((v) => (v.tags === undefined) !== (v.file === undefined), {
      message: "idTagPool needs exactly one of tags or file",
    })
    .optional()
    .describe(
      "idTags this charge point draws from when a call names none. An explicit tagId always wins",
    ),
  urlDistribution: z
    .enum(["round-robin", "random", "cp-affinity"])
    .optional()
    .describe(
      'How a multi-URL charge point picks one: "round-robin" (default) moves on every attempt, "random" draws from a seeded stream, "cp-affinity" hashes the cpId to a primary and stays on it until it fails repeatedly',
    ),
  centralSystemUrl: STR_64K.optional().describe(
    "SOAP only: the Central System service URL, when it differs from wsUrl",
  ),
  soapCallbackUrl: STR_64K.optional().describe(
    "SOAP only: the full public URL the CSMS calls back on, e.g. http://host:9700/ocpp/soap/<cpId>/ChargePointService",
  ),
  soapPath: STR_64K.optional().describe(
    "SOAP only: path prefix this daemon serves the ChargePointService under (default /ocpp/soap)",
  ),
  ocppIdentity: z
    .string()
    .min(1)
    .max(48)
    .regex(/^[A-Za-z0-9._~-]+$/)
    .optional()
    .describe(
      "The identity this station uses towards its CSMS (URL path segment, Basic username, SOAP chargeBoxIdentity, ChargePointIdentity) when it differs from cpId, the process-wide key. Lets two stations of one process use the same identity on two CSMSs. Absent: cpId is the identity",
    ),
  ocppVersion: STR_64K.optional().describe(
    'OCPP version: "OCPP-1.6J" (default), "OCPP-2.0.1", "OCPP-2.1", "OCPP-1.2", "OCPP-1.5", or "OCPP-1.6S"',
  ),
  connectors: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Number of connectors"),
  vendor: STR_64K.optional().describe("Vendor name"),
  model: STR_64K.optional().describe("Model name"),
  securityProfile: z
    .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
    .optional()
    .describe(
      "OCPP 1.6 security profile. 0 leaves transport/auth as configured; 1 adds AuthorizationKey Basic Auth and keeps the configured scheme; 2/3 require wss://. Profiles 1 and 2 need authorizationKey",
    ),
  authorizationKey: STR_64K.optional().describe(
    "AuthorizationKey used as the Basic Auth password for security profiles 1 and 2 (the username is the cpId)",
  ),
  cpoName: STR_64K.optional().describe(
    "CPO name used when generating certificate signing requests",
  ),
  transport: transportConfigSchema
    .optional()
    .describe(
      "Transport settings of this charge point. transport.reconnect sets the reconnect policy (max attempts, fixed or exponential, base and max delay, jitter) and the BootNotification retry limit; omitted fields keep the built-in behaviour",
    ),
  txUpdatedMeterValues: z
    .boolean()
    .optional()
    .describe(
      "OCPP 2.x only: send the periodic meter samples taken during a transaction as TransactionEvent(Updated, MeterValuePeriodic) instead of MeterValues. Defaults to true; false restores the standalone MeterValues",
    ),
  inboundValidation: z
    .enum(["off", "warn", "enforce"])
    .optional()
    .describe(
      "OCPP 1.6J only: what to do with an inbound CALL whose payload breaks the request schema. off skips the check, warn (default) logs and traces the violation and runs the handler, enforce answers a CALLERROR (FormationViolation, OccurenceConstraintViolation, PropertyConstraintViolation or TypeConstraintViolation)",
    ),
  reservationAuthorizeIdTag: z
    .boolean()
    .optional()
    .describe(
      "OCPP 1.6 only: authorize the idTag of a ReserveNow (local rules, then Authorize.req) before accepting it; a tag that is not Accepted answers Rejected. Defaults to false",
    ),
  meterValueDecimalSeparator: z
    .enum([".", ","])
    .optional()
    .describe(
      'OCPP 1.6 only (JSON and SOAP): the decimal separator of every SampledValue.value the station sends (MeterValues, StopTransaction.transactionData). "." (default) is the wire as before; "," sends "112,5" instead of "112.5", as some field charge points do (#1133). Refused (invalid_params) for OCPP 2.x, where the value is a JSON number, and for OCPP 1.2 / 1.5. cp.update without it keeps the current value',
    ),
  bootOnReconnect: z
    .enum(["spec", "always", "never"])
    .optional()
    .describe(
      'When an automatic reconnect sends a BootNotification. "spec" (default): not while the boot data, the identity and the CSMS URL are those of the last Accepted boot (OCPP-J 1.6 section 5.4, 2.0.1 Part 4 section 5.4); a first connection, a reboot, an unanswered, Pending or Rejected last boot, changed data and a TriggerMessage still boot. "always": every connect boots, as many real stations do (on 2.x the key BootOnReconnect=true is the same). "never": no automatic reconnect boots, whatever changed (breaks the spec; for negative tests). SOAP stations always boot at connect. cp.update without it keeps the current value',
    ),
  emptyMeterValues: z
    .boolean()
    .optional()
    .describe(
      "Negative testing (#1134): the periodic and clock-aligned meter samples of a running transaction go out with an empty sampledValue list (1.6 MeterValues; 2.x MeterValues or TransactionEvent.meterValue). Deliberately non-conformant (sampledValue has minItems 1): the frame is sent and the outbound schema warning logged. Refused for OCPP 1.2 / 1.5. Defaults to false; cp.update without it keeps the current value",
    ),
  capabilityProfile: z
    .object({
      disabledActions: z
        .array(STR_256)
        .max(256)
        .optional()
        .describe(
          "CSMS->CP actions this charge point does not implement (e.g. GetCompositeSchedule, ReserveNow). An inbound CALL for one is answered with CALLERROR NotImplemented. On OCPP 2.x a one-to-one action also matches its 1.6 spelling (RemoteStartTransaction for RequestStartTransaction); a folded pair does not (ExtendedTriggerMessage does not disable TriggerMessage)",
        ),
      triggerMessageTargets: z
        .array(STR_256)
        .max(256)
        .optional()
        .describe(
          "The message types TriggerMessage / ExtendedTriggerMessage may request; any other target is answered NotImplemented. On OCPP 2.x the 1.6 spellings DiagnosticsStatusNotification and SignChargePointCertificate also stand for LogStatusNotification and SignChargingStationCertificate. [] supports none. Omit to leave the targets as they are",
        ),
      disabledActionErrorCode: z
        .enum(["NotImplemented", "NotSupported"])
        .optional()
        .describe(
          "The CALLERROR code a disabled action is answered with (OCPP-J 1.6 section 4.2.3): NotImplemented (default, the action is not known) or NotSupported (the action is recognized but not supported)",
        ),
      statusTransitions: z
        .enum(["warn", "enforce"])
        .optional()
        .describe(
          "OCPP 1.6J only: a connector status change the OCPP 1.6 section 4.9 transition table does not list. warn (default) logs it and sends the StatusNotification; enforce changes the connector but does not send the StatusNotification (event statusNotificationSuppressed), unless the change was requested with allowInvalidTransition",
        ),
    })
    .strict()
    .optional()
    .describe(
      "Static capability profile (#618): declare the charge point as lacking features. A scenario inbound policy or response override keeps precedence. Not accepted for the OCPP SOAP versions (their calls bypass the inbound gate). Omit for current behavior",
    ),
  tlsCaPath: STR_64K.optional().describe(
    "Path to a PEM CA bundle verifying the CSMS certificate. Omit to use the system trust store; passing one REPLACES the default roots",
  ),
  tlsTrust: tlsTrustSchema
    .optional()
    .describe(
      'TLS trust anchors from the shared registry (tls_root.import) instead of a file: { mode: "default" } is the runtime\'s own roots (what omitting it does); { mode: "custom-only", rootFingerprints: [...] } verifies the CSMS against exactly those roots, with no fallback to the defaults. Not combinable with tlsCaPath or tls.ca (invalid_params); an unknown fingerprint or an empty custom-only list is invalid_params. cp.update without it keeps the current choice; send { mode: "default" } to go back. Bun and Node only',
    ),
  tlsCertPath: STR_64K.optional().describe(
    "Path to the PEM client certificate for security profile 3 mutual TLS",
  ),
  tlsKeyPath: STR_64K.optional().describe(
    "Path to the PEM client private key for security profile 3 mutual TLS",
  ),
  tls: z
    .object({
      ca: STR_64K.optional().describe("CA bundle, inline PEM"),
      cert: STR_64K.optional().describe("Client certificate, inline PEM"),
      key: STR_64K.optional().describe("Client private key, inline PEM"),
      rejectUnauthorized: z
        .boolean()
        .optional()
        .describe(
          "Defaults to true. Setting it false disables certificate verification and logs a warning; local development only",
        ),
      serverName: STR_64K.optional().describe("SNI server name override"),
    })
    .optional()
    .describe("Inline TLS material, as an alternative to the tls*Path fields"),
  bootNotification: OBJ()
    .nullable()
    .optional()
    .describe(
      "Overrides for the BootNotification payload: the flat keys (firmwareVersion, chargePointSerialNumber, chargeBoxSerialNumber, meterSerialNumber, meterType, iccid, imsi) or the 2.x shape chargingStation { firmwareVersion, serialNumber, modem { iccid, imsi } }. A flat key wins. The vendor and the model are `vendor` and `model`",
    ),
  // Honoured by `createCp` and `updateCp` since long before it was declared:
  // both read it straight off the raw params, so it worked over socket.io yet
  // appeared in no schema, which is why the MCP tool had to re-add it by hand.
  // On the shared base rather than on `cp.create` alone, so `list_methods`
  // advertises it for `cp.update` too — that method honours it as a reconnect.
  autoConnect: z
    .boolean()
    .optional()
    .describe(
      "Connect to the CSMS immediately after the call (cp.update reconnects)",
    ),
  seedDefaultScenario: z
    .boolean()
    .optional()
    .describe(
      "cp.create only. Defaults to true: every connector of a new station is seeded with the built-in Essential CP Behavior scenario, which plugs a vehicle in on connect and takes over the meter of the first remote start. false creates a station that does only what the caller tells it (an empty bay)",
    ),
  // #446. On cp.update an omitted map keeps the current labels and a given one
  // replaces it whole; cp.labels.set changes them without rebuilding the CP.
  labels: labelsSchema.optional(),
  behaviors: behaviorIdsSchema.optional(),
  behaviorParams: behaviorParamsSchema.optional(),
  modem: modemConfigSchema
    .optional()
    .describe(
      "Cellular modem and SIM (#928). Omit for no modem model: the BootNotification keeps its static iccid/imsi. State persisted for the id (--state-db) wins over this initial state, so cp.update does not reset a swapped card; use the modem.* methods to change it",
    ),
  topology: stationTopologySchema
    .optional()
    .describe(
      "How the connectors group into EVSEs (#628): evses[].connectors[], each with an optional connectorType. The connectors listed must be exactly `connectors`; connector ids run across the list. Omit for one connector per EVSE; cp.update keeps the current value when omitted",
    ),
  chargerCapabilities: chargerCapabilitiesSchema
    .optional()
    .describe(
      "What the charger hardware delivers per connector (#327). The cap narrows the offered and accepted power and the energy register together, whatever the vehicle and the CSMS allow. A connector not listed is uncapped. Omit for no cap; cp.update keeps the current value when omitted",
    ),
});

export const scenarioTemplateInfoSchema = z.object({
  id: STR_64K,
  name: STR_64K,
  description: STR_64K,
  targetType: z.enum(["chargePoint", "connector"]).optional(),
  ocppVersions: z.array(STR_64K).optional(),
  tags: z.array(STR_64K).optional(),
  specRefs: z.array(STR_64K).optional(),
  csmsExpectations: z
    .object({
      calls: z
        .array(
          z.object({
            action: STR_64K,
            node: STR_64K.optional(),
            example: z.record(z.string(), z.unknown()).optional(),
            expectedStatus: STR_64K.optional(),
            optional: z.boolean().optional(),
            note: STR_64K.optional(),
          }),
        )
        .optional(),
      answers: z
        .array(
          z.object({
            action: STR_64K,
            when: z.record(z.string(), z.unknown()).optional(),
            respond: z.record(z.string(), z.unknown()),
            note: STR_64K.optional(),
          }),
        )
        .optional(),
      simulatorSteps: z
        .array(
          z.object({
            command: STR_64K,
            params: z.record(z.string(), z.unknown()).optional(),
            node: STR_64K.optional(),
            note: STR_64K.optional(),
          }),
        )
        .optional(),
      note: STR_64K.optional(),
    })
    .optional(),
  assertions: z
    .array(z.object({ id: STR_64K, type: STR_64K, description: STR_64K }))
    .optional(),
});

export const connectorSettingsParamsSchema = z.object({
  cpId: STR_64K,
  connectorId: CONN_POS,
});

/** create CP — password is accepted here as WRITE-ONLY input. */
export const createParamsSchema = cpParamsBaseSchema.extend({
  basicAuth: z
    .object({
      username: STR_64K.describe("Basic auth username"),
      password: STR_64K.describe("Basic auth password"),
    })
    .nullable()
    .optional()
    .describe(
      "Basic auth credentials for the CSMS link. Prefer securityProfile + authorizationKey for OCPP 1.6 security profiles",
    ),
});

/**
 * `cp.probe` (#1132): everything `cp.create` accepts, so a caller can probe
 * with the very body it is about to create. Only the connection fields are
 * read (URL, id, version, Basic Auth, security profile, TLS, `transport.ws`);
 * the rest is accepted and ignored. Nothing is created.
 */
export const cpProbeParamsSchema = createParamsSchema.extend({
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(CONNECTION_PROBE_MAX_TIMEOUT_MS)
    .optional()
    .describe(
      `Handshake budget in ms (default ${CONNECTION_PROBE_DEFAULT_TIMEOUT_MS}, at most ${CONNECTION_PROBE_MAX_TIMEOUT_MS}); transport.ws.handshakeTimeoutMs is used when this is omitted`,
    ),
});

/**
 * `{n}` / `{n:0W}` — the only substitution `idPattern` performs. Deliberately
 * not a template language: one index placeholder, optionally zero-padded to a
 * fixed width, is what generated station ids need, and anything richer becomes
 * a parser to maintain and a surface to escape.
 *
 * The width is capped at two digits on purpose. An unbounded one lets a
 * schema-valid `{n:065537}` expand past `STR_64K` — the charge point would be
 * created (`parseCreateBody` only asks that the id be non-empty) and then the
 * result validation would fail, reporting an internal error over a side effect
 * that already happened. It also invites a padStart allocation chosen by the
 * caller. 99 characters of zero-padding is far past any real station id.
 */
export const ID_PATTERN_PLACEHOLDER = /\{n(?::0(\d{1,2}))?\}/;

/**
 * Per-station values. Row i belongs to the i-th station of a batch;
 * `{v:key}` in an expandable field takes `row[key]`. Rows travel inline: the
 * daemon never reads a file named in params (the CLI reads the file and sends
 * the rows).
 */
export const STATION_VALUE_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
export const stationValuesSchema = z
  .array(z.record(z.string().regex(STATION_VALUE_KEY), STR_1K))
  .max(CP_CREATE_MANY_MAX);

/** Fields shared by `cp.create_many` and a fleet template range member. */
export const stationFieldShape = {
  stationValues: stationValuesSchema
    .optional()
    .describe(
      "One object of string values per station (row i for the i-th station; count must not exceed the number of rows). Reference a value as {v:key} in wsUrl, basicAuth.username/password, authorizationKey, vendor, model, soapCallbackUrl or a string of bootNotification",
    ),
  expandStationFields: z
    .boolean()
    .optional()
    .describe(
      "Expand {n} / {n:0W} (and {v:key} when stationValues is given) in wsUrl, basicAuth.username/password, authorizationKey, vendor, model and the strings of bootNotification, per station. Implied by stationValues. Default false: those fields are sent as written",
    ),
};

/**
 * Bulk creation. Derived from `createParamsSchema` rather than restating it —
 * the same rule #284 established for the MCP tool. `cpId` is dropped because
 * `idPattern` generates it; everything else, SOAP and security fields
 * included, is shared by every charge point in the batch.
 */
export const createManyParamsSchema = createParamsSchema
  .omit({ cpId: true })
  .extend({
    count: z
      .number()
      .int()
      .min(1)
      .max(CP_CREATE_MANY_MAX)
      .describe(`How many charge points to create (1..${CP_CREATE_MANY_MAX})`),
    idPattern: STR_64K.refine((v) => ID_PATTERN_PLACEHOLDER.test(v), {
      message:
        "idPattern must contain {n} or {n:0W} with W at most 2 digits, e.g. CP{n:03}",
    }).describe(
      'Charge point id template. "{n}" is the index; "{n:03}" zero-pads it to width 3, so CP{n:03} yields CP001, CP002, …',
    ),
    startIndex: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("First index substituted into idPattern (default 1)"),
    ...stationFieldShape,
  });

/**
 * Whether a string carries an index placeholder. Used to refuse a batch whose
 * SOAP callback URL would be identical for every charge point in it.
 */
export function hasIdPatternPlaceholder(value: string): boolean {
  return ID_PATTERN_PLACEHOLDER.test(value);
}

/**
 * Longest generated charge point id.
 *
 * The pad-width cap alone does not bound the result: a pattern may repeat the
 * placeholder, and `"{n:99}".repeat(1000)` is 6 KB of schema-valid input that
 * expands to a 99 KB id. `parseCreateBody` only asks that an id be non-empty,
 * so the charge point would be registered and only then would the result fail
 * to validate — an internal error reported over a side effect that already
 * happened, times `count`. 256 matches the `cpId` cap the rpc envelope already
 * enforces.
 */
export const MAX_GENERATED_CP_ID_LENGTH = 256;

/** Expand `idPattern` for one index. Shared by the server and its tests. */
export function expandIdPattern(pattern: string, index: number): string {
  return pattern.replace(
    new RegExp(ID_PATTERN_PLACEHOLDER, "g"),
    (_match, width: string | undefined) =>
      width === undefined
        ? String(index)
        : String(index).padStart(Number(width), "0"),
  );
}

/** `{v:key}`: one value of the station's `stationValues` row. */
const STATION_VALUE_PLACEHOLDER = /\{v:([A-Za-z0-9_.-]{1,64})\}/;

/** A `{v:key}` whose key the station's row does not have. Carries no value. */
export class StationValueError extends Error {
  constructor(readonly key: string) {
    super(`stationValues has no key "${key}" for this station`);
  }
}

/**
 * Expand `{n}` / `{n:0W}` like {@link expandIdPattern} and, when `values` is
 * given, `{v:key}` from that row. A `{v:..}` is left as written without a row,
 * and a substituted value is never scanned again for placeholders.
 */
export function expandStationTemplate(
  template: string,
  index: number,
  values?: Readonly<Record<string, string>>,
): string {
  if (values === undefined) return expandIdPattern(template, index);
  // split with one capture group: even slots are literal text, odd are keys.
  const parts = template.split(new RegExp(STATION_VALUE_PLACEHOLDER, "g"));
  return parts
    .map((part, i) => {
      if (i % 2 === 0) return expandIdPattern(part, index);
      const value = Object.hasOwn(values, part) ? values[part] : undefined;
      if (value === undefined) throw new StationValueError(part);
      return value;
    })
    .join("");
}

/**
 * `cp.list` selector (#446): when `labels` is given, only the charge points
 * carrying every one of those `key: value` pairs are returned.
 */
export const cpListParamsSchema = z
  .object({
    labels: labelsSchema
      .optional()
      .describe(
        "Only return charge points carrying every one of these label pairs (exact, case-sensitive match)",
      ),
  })
  .strict();

/**
 * `cp.labels.set` (#446): replaces a charge point's labels in place. Unlike
 * `cp.update` it does not rebuild the charge point, so its connection and any
 * running transaction survive a relabel.
 */
export const cpLabelsSetParamsSchema = z.object({
  cpId: NON_EMPTY_STR.describe("Charge point identifier"),
  labels: labelsSchema.describe(
    "The complete new label map; {} removes every label",
  ),
});

/**
 * `cp.snapshot.export` (#1085): the station's state as one snapshot file.
 * Secrets are left out unless `includeSecrets`.
 */
export const cpSnapshotExportParamsSchema = z.object({
  cpId: NON_EMPTY_STR.describe("Charge point identifier"),
  includeSecrets: z
    .boolean()
    .optional()
    .describe(
      "Put the values of secret settings (AuthorizationKey, a SIM's iccid and imsi, ...) into the file. Off: they are left out and listed in the snapshot's `withheld`. idTags are never left out",
    ),
});

/**
 * `cp.snapshot.import` (#1085): write a snapshot file into an existing,
 * disconnected station. The station must be new (hold no stored state) unless
 * `replace`; everything is checked before anything changes.
 */
export const cpSnapshotImportParamsSchema = z.object({
  cpId: NON_EMPTY_STR.describe(
    "Charge point to import into; it must exist (cp.create) with the file's OCPP version and connectors",
  ),
  file: boundedObject(SNAPSHOT_FILE_MAX_BYTES).describe(
    "The snapshot file, as cp.snapshot.export returned it",
  ),
  replace: z
    .boolean()
    .optional()
    .describe(
      "Replace everything the file covers, rows it has nothing for included. Off: refused when the station already holds a stored state",
    ),
  keepOpenSession: z
    .boolean()
    .optional()
    .describe(
      "Keep a transaction that is open in the file, and go on where it was: with the vehicle, the time of the next sample and the register of the file. Off (default): the connector comes back idle, so no other station's transaction is continued here",
    ),
  keepWaitingMessages: z
    .boolean()
    .optional()
    .describe(
      "Keep the messages waiting for the CSMS and send them on the next connection. Off (default): they are dropped",
    ),
  keepReservations: z
    .boolean()
    .optional()
    .describe(
      "Keep the reservations of the file and go on with them: the connectors stay Reserved, and a reservation ends at its expiry time on the station's clock. A reservation that has expired by then is gone (and reported as after a connection loss). Off (default): the station has none, as after a restart",
    ),
  keepChargingProfiles: z
    .boolean()
    .optional()
    .describe(
      "Keep the charging profiles of the file and apply them as they were installed (a profile that is over by the station's clock is left out; a TxProfile is put back only on a connector whose open session is restored, so it needs keepOpenSession, and is left out otherwise). Off (default): the station has none, as after a restart",
    ),
  keepConnection: z
    .boolean()
    .optional()
    .describe(
      "Go on with the connection of the file. A station that was connected connects again at once, as after a loss of the network (whether it sends a BootNotification is its bootOnReconnect rule; the address it is configured with now counts as the same CSMS). One that waited for a reconnect makes the next attempt when it was due, with the attempts it had counted. A BootNotification that was to be sent again goes out when it was due. Off (default): the station stays disconnected and boots at its next connect, as after a restart",
    ),
});

/**
 * `cp.behaviors.set`: change which loaded behaviors a charge point runs, in
 * place (no rebuild, the connection stays). `null` goes back to "every loaded
 * behavior". Only ids; see {@link behaviorIdsSchema}.
 */
export const cpBehaviorsSetParamsSchema = z
  .object({
    cpId: NON_EMPTY_STR.describe("Charge point identifier"),
    behaviors: behaviorIdsSchema
      .nullable()
      .describe(
        "The behavior ids to run; [] runs none, null runs every loaded behavior",
      ),
    behaviorParams: behaviorParamsSchema
      .optional()
      .describe(
        "Params for the behaviors, by id (built-in default.* ids included). The whole selection is replaced: omitted means no params, every behavior runs with its defaults",
      ),
  })
  .strict();

/**
 * What `behavior.list` says about a behavior's params: the schema (a closed
 * JSON Schema subset, see docs/concepts/charger-engine.md) and the defaults
 * that apply when nothing is set.
 */
export const behaviorParamsInfoSchema = z.object({
  schema: boundedObject(BEHAVIOR_PARAMS_MAX_BYTES),
  defaults: boundedObject(BEHAVIOR_PARAMS_MAX_BYTES),
});

/** The library `--behavior` loaded: ids and where each came from. */
export const behaviorListResultSchema = z.object({
  behaviors: ARRAY_1000(
    z.object({
      id: STR_256,
      /** The file it was loaded from, as given on the command line. */
      file: STR_64K.nullable(),
      /** Its params schema and defaults, when it declares params (#654). */
      params: behaviorParamsInfoSchema.optional(),
    }),
  ),
  /** Whether `--watch-behaviors` is on. */
  watching: z.boolean(),
  /**
   * The built-in behaviors every station has, and the CSMS actions each
   * answers: the actions `mode: "extend"` is possible for.
   */
  defaults: ARRAY_1000(
    z.object({
      id: STR_256,
      actions: ARRAY_1000(STR_256),
      /** Its params schema and defaults, when it declares params (#654). */
      params: behaviorParamsInfoSchema.optional(),
    }),
  ),
});

/**
 * `behavior.reload` takes no parameters on purpose: it re-reads the files
 * given on the command line and nothing else, so no path and no code can come
 * from the caller.
 */
export const behaviorReloadParamsSchema = z.object({}).strict();

export const behaviorReloadResultSchema = z.object({
  files: ARRAY_1000(
    z.object({
      file: STR_64K,
      ids: ARRAY_1000(STR_256),
      ok: z.boolean(),
      /** The bundle equals the one in use: nothing was replaced. */
      unchanged: z.boolean(),
      error: STR_64K.optional(),
      /** Charge points now running the new version. */
      applied: z.number().int().min(0),
      /** Charge points that kept the old version, with the reason. */
      failures: ARRAY_1000(STR_64K),
    }),
  ),
});

/** The lifecycle actions `cp.bulk` can run on a label selector (#470). */
export const CP_BULK_ACTIONS = ["connect", "disconnect", "reset"] as const;

/**
 * `cp.bulk` (#470): one lifecycle action on every charge point carrying every
 * pair of `labels`. Unlike `cp.list`, the selector is required and must not be
 * empty: `{}` matches every charge point, and a mutating call that reaches the
 * whole fleet by leaving out a field is too easy to send by mistake.
 */
export const cpBulkParamsSchema = z
  .object({
    labels: labelsSchema
      .refine((labels) => Object.keys(labels).length > 0, {
        message: "at least one label pair is required",
      })
      .describe(
        "Act on the charge points carrying every one of these label pairs (exact, case-sensitive match). At least one pair; {} is refused",
      ),
    action: z
      .enum(CP_BULK_ACTIONS)
      .describe("Lifecycle action to run on each selected charge point"),
  })
  .strict();

export const cpBulkResultSchema = z.object({
  matched: PER_STATION(STR_64K),
  succeeded: PER_STATION(STR_64K),
  failed: PER_STATION(z.object({ cpId: STR_64K, reason: STR_64K })),
});
export type CpBulkResult = z.infer<typeof cpBulkResultSchema>;

/**
 * `cp.scenario.run` (#486): start one scenario template on every charge point
 * carrying every pair of `labels`. A method of its own (decision D07), not a
 * `cp.bulk` action: a scenario takes a connector, a template and options, and
 * folding them into `cp.bulk` would make its params a union, which the MCP
 * schema derivation avoids. The selector rule is `cp.bulk`'s.
 */
export const cpScenarioRunParamsSchema = z
  .object({
    labels: cpBulkParamsSchema.shape.labels,
    connector: CONN_POS.describe(
      "Connector the template runs on, on every selected charge point",
    ),
    templateId: NON_EMPTY_STR.describe("Scenario template identifier"),
    evSettings: OBJ()
      .optional()
      .describe("Overrides for the template's EV settings"),
    strict: z
      .boolean()
      .optional()
      .describe("Promote warning-severity assertions to failures"),
    once: z
      .boolean()
      .optional()
      .describe(
        "Run once: the instance is loaded disabled, so it does not re-arm on the next reconnect",
      ),
    maxDurationSeconds: z
      .number()
      .min(0)
      .max(86_400)
      .optional()
      .describe(
        "Upper bound on the run in seconds of the station clock; the run then ends normally (endedBy maxDuration) and its assertions are evaluated. Overrides the template's own bound; 0 removes it",
      ),
  })
  .strict();

export const cpScenarioRunResultSchema = z.object({
  matched: PER_STATION(STR_64K),
  /** One entry per charge point that started the run, with its scenario id. */
  started: PER_STATION(z.object({ cpId: STR_64K, scenarioId: STR_64K })),
  failed: PER_STATION(z.object({ cpId: STR_64K, reason: STR_64K })),
});
export type CpScenarioRunResult = z.infer<typeof cpScenarioRunResultSchema>;

/**
 * `cp.network_sim.save` (#487): `network_sim.cp.save` on every charge point
 * carrying every pair of `labels`. A one-shot fan-out like `cp.bulk`: it
 * writes the per-CP layer of the charge points that match now, and stores no
 * rule, so a charge point that gains the label later is not affected. The
 * selector rule and the result shape are `cp.bulk`'s.
 */
export const cpNetworkSimSaveParamsSchema = z
  .object({
    labels: cpBulkParamsSchema.shape.labels,
    config: boundedObject(OBJ_MAX_BYTES)
      .nullable()
      .describe(
        "Network-sim layer config to save as each selected charge point's own layer, or null to delete those layers (back to the global layer)",
      ),
  })
  .strict();

/** update CP — redacted snapshots may omit password; server preserves it. */
export const updateParamsSchema = cpParamsBaseSchema.extend({
  basicAuth: z
    .object({ username: STR_64K, password: STR_64K.optional() })
    .nullable()
    .optional(),
});
