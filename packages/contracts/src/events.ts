// Wire schemas + redaction for the socket.io control plane.
//
// SECURITY (Sec-2): every outbound CP-config surface goes through `redactCp`
// and the `WireCpConfig` type, which STRUCTURALLY has no `basicAuth.password`
// and strips embedded `user:pass@` credentials from `wsUrl`. `WireCpConfig` is
// the canonical wire type; the daemon's full config (with secrets) never
// reaches the wire. CLIEvents (`event`/`data`) do not carry CP config, but
// `eventToWire` still defensively deep-strips sensitive keys such as
// `password` and `AuthorizationKey` as a belt-and-suspenders guard.

import { electricalLimitSnapshotSchema } from "./methods/electricalMethods";
import { z } from "zod";
import { normalizeKeyName, redactSensitiveValue } from "./redaction";
import { OBJ_MAX_BYTES, STR_256, STR_64K, boundedObject } from "./limits";
import {
  chargerCapabilitiesSchema,
  type ReadonlyChargerCapabilities,
} from "./chargerCapabilities";
import {
  stationTopologySchema,
  type ReadonlyStationTopology,
} from "./stationTopology";
import { labelsSchema, type Labels } from "./labels";
import { tlsTrustSchema, type TlsTrustWire } from "./tlsRoot";
import { tariffCostViewSchema } from "./tariffCost";
import type { OcppSecurityProfile } from "./securityProfile";
import {
  transportConfigSchema,
  type TransportConfigWire,
} from "./transportConfig";

// ---------------------------------------------------------------------------
// Redaction helpers
// ---------------------------------------------------------------------------

/** Strip any embedded `user:pass@` credentials from a URL. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    return url.replace(/\/\/[^@/]*@/, "//");
  }
}

/** The transport settings with the proxy URL's `user:pass@` removed (#684). */
export function redactTransport(
  transport: TransportConfigWire,
): TransportConfigWire {
  const ws = transport.ws;
  if (!ws) return transport;
  // #1092: header values and a `?token=` in the path suffix are credentials as
  // often as not; the names and the shape stay visible.
  const redacted = {
    ...ws,
    ...(ws.proxy !== undefined ? { proxy: redactUrl(ws.proxy) } : {}),
    ...(ws.headers
      ? {
          headers: Object.fromEntries(
            Object.keys(ws.headers).map((name) => [name, "[redacted]"]),
          ),
        }
      : {}),
    ...(ws.pathSuffix?.includes("?")
      ? { pathSuffix: `${ws.pathSuffix.split("?")[0]}?[redacted]` }
      : {}),
  };
  return { ...transport, ws: redacted };
}

interface FullBootNotification {
  firmwareVersion?: string;
  chargePointSerialNumber?: string;
  chargeBoxSerialNumber?: string;
  meterSerialNumber?: string;
  meterType?: string;
  iccid?: string;
  imsi?: string;
}

/** Static capability profile (#618); see the `cp.create` parameter. */
export interface WireCapabilityProfile {
  disabledActions?: readonly string[];
  triggerMessageTargets?: readonly string[];
  disabledActionErrorCode?: "NotImplemented" | "NotSupported";
  statusTransitions?: "warn" | "enforce";
}

interface FullCpConfig {
  wsUrl: string;
  centralSystemUrl?: string;
  soapCallbackUrl?: string;
  soapCallbackUrlDerived?: boolean;
  soapPath?: string;
  ocppVersion?: string;
  /** The identity towards the CSMS when it is not the cpId. */
  ocppIdentity?: string;
  connectors: number;
  vendor: string;
  model: string;
  basicAuth: { username: string; password?: string } | null;
  securityProfile?: OcppSecurityProfile;
  cpoName?: string;
  txUpdatedMeterValues?: boolean;
  inboundValidation?: "off" | "warn" | "enforce";
  reservationAuthorizeIdTag?: boolean;
  /** #1133: `","` formats OCPP 1.6 meter values with a decimal comma. */
  meterValueDecimalSeparator?: "." | ",";
  /** #1134: periodic / clock-aligned samples go out with no sampled values. */
  emptyMeterValues?: boolean;
  /** When a reconnect boots: "spec" (default), "always" or "never". */
  bootOnReconnect?: "spec" | "always" | "never";
  capabilityProfile?: WireCapabilityProfile;
  /** Reconnect policy and WebSocket client options (#609, #611). */
  transport?: TransportConfigWire;
  tlsCaPath?: string;
  /** #1144: registry roots this charge point trusts instead of the defaults. */
  tlsTrust?: TlsTrustWire;
  tlsCertPath?: string;
  tlsKeyPath?: string;
  bootNotification: FullBootNotification | null;
  labels?: Labels;
  /** Ids of the loaded behaviors this charge point runs; absent: all of them. */
  behaviors?: readonly string[];
  /** Params the selection sets on behaviors (#654), by behavior id. */
  behaviorParams?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** What the charger hardware delivers per connector (#327). */
  chargerCapabilities?: ReadonlyChargerCapabilities;
  /** How the connectors group into EVSEs (#628). */
  topology?: ReadonlyStationTopology;
}

/**
 * Map a full CP config (with secrets) to the redacted `WireCpConfig`:
 * password dropped, wsUrl credentials stripped.
 */
export function redactCp(config: FullCpConfig): WireCpConfig {
  return {
    wsUrl: redactUrl(config.wsUrl),
    centralSystemUrl: config.centralSystemUrl
      ? redactUrl(config.centralSystemUrl)
      : undefined,
    soapCallbackUrl: config.soapCallbackUrl
      ? redactUrl(config.soapCallbackUrl)
      : undefined,
    soapCallbackUrlDerived: config.soapCallbackUrlDerived,
    soapPath: config.soapPath,
    ocppVersion: config.ocppVersion,
    ocppIdentity: config.ocppIdentity,
    connectors: config.connectors,
    vendor: config.vendor,
    model: config.model,
    basicAuth: config.basicAuth
      ? { username: config.basicAuth.username }
      : null,
    securityProfile: config.securityProfile,
    cpoName: config.cpoName,
    txUpdatedMeterValues: config.txUpdatedMeterValues,
    inboundValidation: config.inboundValidation,
    reservationAuthorizeIdTag: config.reservationAuthorizeIdTag,
    meterValueDecimalSeparator: config.meterValueDecimalSeparator,
    emptyMeterValues: config.emptyMeterValues,
    bootOnReconnect: config.bootOnReconnect,
    capabilityProfile: config.capabilityProfile
      ? {
          ...(config.capabilityProfile.disabledActions
            ? { disabledActions: [...config.capabilityProfile.disabledActions] }
            : {}),
          ...(config.capabilityProfile.triggerMessageTargets
            ? {
                triggerMessageTargets: [
                  ...config.capabilityProfile.triggerMessageTargets,
                ],
              }
            : {}),
          ...(config.capabilityProfile.disabledActionErrorCode
            ? {
                disabledActionErrorCode:
                  config.capabilityProfile.disabledActionErrorCode,
              }
            : {}),
          ...(config.capabilityProfile.statusTransitions
            ? {
                statusTransitions: config.capabilityProfile.statusTransitions,
              }
            : {}),
        }
      : undefined,
    ...(config.transport
      ? { transport: redactTransport(config.transport) }
      : {}),
    tlsCaPath: config.tlsCaPath,
    ...(config.tlsTrust ? { tlsTrust: config.tlsTrust } : {}),
    tlsCertPath: config.tlsCertPath,
    tlsKeyPath: config.tlsKeyPath,
    bootNotification: config.bootNotification ?? null,
    labels: config.labels,
    behaviors: config.behaviors ? [...config.behaviors] : undefined,
    behaviorParams: config.behaviorParams,
    ...(config.topology
      ? {
          topology: {
            evses: config.topology.evses.map(({ connectors }) => ({
              connectors: connectors.map((c) => ({ ...c })),
            })),
          },
        }
      : {}),
    chargerCapabilities: config.chargerCapabilities
      ? {
          connectors: config.chargerCapabilities.connectors.map((c) => ({
            connectorId: c.connectorId,
            maxDeliveryPowerW: c.maxDeliveryPowerW,
            ...(c.dcEfficiency !== undefined
              ? { dcEfficiency: c.dcEfficiency }
              : {}),
            ...(c.meter ? { meter: structuredClone(c.meter) } : {}),
            ...(c.bidirectional
              ? { bidirectional: structuredClone(c.bidirectional) }
              : {}),
          })),
          ...(config.chargerCapabilities.mainMeter
            ? {
                mainMeter: structuredClone(
                  config.chargerCapabilities.mainMeter,
                ),
              }
            : {}),
          ...(config.chargerCapabilities.powerSharing
            ? {
                powerSharing: structuredClone(
                  config.chargerCapabilities.powerSharing,
                ),
              }
            : {}),
        }
      : undefined,
  };
}

// ---------------------------------------------------------------------------
// WireCpConfig — the ONLY outbound CP-config type (no password)
// ---------------------------------------------------------------------------

export const bootNotificationWireSchema = z
  .object({
    firmwareVersion: STR_64K.optional(),
    chargePointSerialNumber: STR_64K.optional(),
    chargeBoxSerialNumber: STR_64K.optional(),
    meterSerialNumber: STR_64K.optional(),
    meterType: STR_64K.optional(),
    iccid: STR_64K.optional(),
    imsi: STR_64K.optional(),
  })
  .strict()
  .nullable();

export const wireCpConfigSchema = z
  .object({
    wsUrl: STR_64K,
    centralSystemUrl: STR_64K.optional(),
    soapCallbackUrl: STR_64K.optional(),
    soapCallbackUrlDerived: z.boolean().optional(),
    soapPath: STR_64K.optional(),
    ocppVersion: STR_64K.optional(),
    ocppIdentity: STR_64K.optional(),
    connectors: z.number().int().min(0),
    vendor: STR_64K,
    model: STR_64K,
    basicAuth: z.object({ username: STR_64K }).strict().nullable(),
    securityProfile: z
      .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
      .optional(),
    cpoName: STR_64K.optional(),
    txUpdatedMeterValues: z.boolean().optional(),
    inboundValidation: z.enum(["off", "warn", "enforce"]).optional(),
    reservationAuthorizeIdTag: z.boolean().optional(),
    meterValueDecimalSeparator: z.enum([".", ","]).optional(),
    emptyMeterValues: z.boolean().optional(),
    bootOnReconnect: z.enum(["spec", "always", "never"]).optional(),
    capabilityProfile: z
      .object({
        disabledActions: z.array(STR_256).optional(),
        triggerMessageTargets: z.array(STR_256).optional(),
        disabledActionErrorCode: z
          .enum(["NotImplemented", "NotSupported"])
          .optional(),
        statusTransitions: z.enum(["warn", "enforce"]).optional(),
      })
      .optional(),
    transport: transportConfigSchema.optional(),
    tlsCaPath: STR_64K.optional(),
    tlsTrust: tlsTrustSchema.optional(),
    tlsCertPath: STR_64K.optional(),
    tlsKeyPath: STR_64K.optional(),
    bootNotification: bootNotificationWireSchema,
    labels: labelsSchema.optional(),
    behaviors: z.array(STR_256).optional(),
    behaviorParams: z.record(STR_256, boundedObject(16_384)).optional(),
    chargerCapabilities: chargerCapabilitiesSchema.optional(),
    topology: stationTopologySchema.optional(),
  })
  .strict();
export type WireCpConfig = z.infer<typeof wireCpConfigSchema>;

// ---------------------------------------------------------------------------
// WireSimulatorConfig — persisted simulator config reads (no password)
// ---------------------------------------------------------------------------

const wireSimulatorBootNotificationSchema = z
  .object({
    chargePointVendor: STR_64K,
    chargePointModel: STR_64K,
    chargePointSerialNumber: STR_64K.optional(),
    chargeBoxSerialNumber: STR_64K.optional(),
    firmwareVersion: STR_64K.optional(),
    iccid: STR_64K.optional(),
    imsi: STR_64K.optional(),
    meterType: STR_64K.optional(),
    meterSerialNumber: STR_64K.optional(),
  })
  .strict()
  .nullable();

const wireBasicAuthSettingsSchema = z
  .object({
    enabled: z.boolean(),
    username: STR_64K,
  })
  .strict();

const simulatorConfigBaseSchema = z
  .object({
    wsURL: STR_64K,
    ChargePointID: STR_64K,
    connectorNumber: z.number().int().min(0),
    tagID: STR_64K,
    ocppVersion: STR_64K,
    // #550: browser local mode has one shared config, so the per-charge-point
    // #347 option is shared there too. Absent means off.
    txUpdatedMeterValues: z.boolean().optional(),
    basicAuthSettings: wireBasicAuthSettingsSchema,
    autoMeterValueSetting: z
      .object({
        enabled: z.boolean(),
        interval: z.number(),
        value: z.number(),
      })
      .strict(),
    Experimental: z
      .object({
        ChargePointIDs: z
          .array(
            z
              .object({
                ChargePointID: STR_64K,
                ConnectorNumber: z.number().int().min(0),
              })
              .strict(),
          )
          .max(1_000),
        TagIDs: z.array(STR_64K).max(1_000),
      })
      .strict()
      .nullable(),
    BootNotification: wireSimulatorBootNotificationSchema,
  })
  .strict();

export const wireSimulatorConfigSchema = simulatorConfigBaseSchema;
export type WireSimulatorConfig = z.infer<typeof wireSimulatorConfigSchema>;

export const simulatorConfigInputSchema = simulatorConfigBaseSchema.extend({
  basicAuthSettings: wireBasicAuthSettingsSchema
    .extend({ password: STR_64K.optional() })
    .strict(),
  BootNotification: boundedObject(OBJ_MAX_BYTES)
    .nullable()
    .pipe(wireSimulatorBootNotificationSchema),
});
export type SimulatorConfigInput = z.infer<typeof simulatorConfigInputSchema>;

interface FullSimulatorConfig extends SimulatorConfigInput {
  basicAuthSettings: SimulatorConfigInput["basicAuthSettings"] & {
    password?: string;
  };
}

export function redactSimulatorConfig(
  config: FullSimulatorConfig,
): WireSimulatorConfig {
  return {
    ...config,
    wsURL: redactUrl(config.wsURL),
    basicAuthSettings: {
      enabled: config.basicAuthSettings.enabled,
      username: config.basicAuthSettings.username,
    },
  };
}

// ---------------------------------------------------------------------------
// Status (per-CP snapshot) — config redacted via WireCpConfig
// ---------------------------------------------------------------------------

/**
 * What the vehicle behavior of a connector wants (#835), as status surfaces
 * show it: the phase, the demand and the objective of its `VehicleSnapshot`.
 * `requestedPowerW` is `null` when the vehicle sets no limit of its own (the
 * domain's `Infinity`, which JSON cannot carry). Present only while a behavior
 * is set and a cable is connected. As of the snapshot: a demand that changes
 * without a status change is read fresh by the next status call.
 */
export const vehicleStatusWireSchema = z
  .object({
    phase: z.enum(["waiting", "charging", "suspended", "complete", "departed"]),
    readyToCharge: z.boolean(),
    requestedPowerW: z.number().finite().min(0).nullable(),
    stopRequested: z.boolean(),
    reason: STR_256.optional(),
    objective: z
      .object({
        status: z.enum(["none", "pending", "met", "unmet"]),
        remainingSoc: z.number().finite().optional(),
        remainingWh: z.number().finite().optional(),
      })
      .strict(),
  })
  .strict();

export type VehicleStatusWire = z.infer<typeof vehicleStatusWireSchema>;

/**
 * What feeds a connector's energy register now, as the operating point has it
 * (the record `Power.Active.Import` is reported from), so that a reader need
 * not derive the power from two register readings and its own clock. Present
 * while a transaction runs, and on a connector whose register integrates the
 * reported power.
 */
export const meteringWireSchema = z
  .object({
    /** The active import power now, in watts. */
    powerW: z.number().finite().min(0),
    /** The register at the start of the running transaction (Wh); null
     *  without one. */
    meterStartWh: z.number().finite().nullable(),
    /** `meter.energyFromPower`: the register integrates the reported power
     *  and no auto-meter curve moves it. */
    energyFromPower: z.boolean(),
  })
  .strict();

export type MeteringWire = z.infer<typeof meteringWireSchema>;

export const connectorStatusWireSchema = z
  .object({
    id: z.number().int().min(0),
    status: STR_64K,
    availability: STR_64K,
    meterValue: z.number(),
    transactionId: z.number().nullable(),
    soc: z.number().nullable(),
    mode: STR_64K,
    autoResetToAvailable: z.boolean(),
    autoMeterValueConfig: z.record(z.string(), z.unknown()).nullable(),
    evSettings: z.record(z.string(), z.unknown()).nullable(),
    chargingProfile: z.record(z.string(), z.unknown()).nullable(),
    chargingProfiles: z.array(z.record(z.string(), z.unknown())).max(1_000),
    transactionStartTime: z.string().nullable(),
    transactionTagId: z.string().nullable(),
    transactionBatteryCapacityKwh: z.number().nullable(),
    // #453: absent from a daemon that predates the cable model.
    evConnection: z
      .enum(["disconnected", "connected-ready", "connected-not-ready"])
      .optional(),
    // 2.x block I: absent when the CSMS sent no tariff or cost.
    tariffCost: tariffCostViewSchema.optional(),
    // #931: only while an external electrical limit is active.
    electricalLimit: electricalLimitSnapshotSchema.optional(),
    // #835: absent without a vehicle behavior (and from an older daemon).
    vehicle: vehicleStatusWireSchema.optional(),
    // Absent outside a transaction (unless the register integrates the
    // power), and from an older daemon.
    metering: meteringWireSchema.optional(),
  })
  .strict();

/**
 * The cellular modem and SIM as read surfaces show them (#928): identifiers
 * are masked to their last four characters, never the full ICCID / IMSI.
 */
const cellularLinkWireSchema = z
  .object({
    networkInterface: z.enum(["ethernet", "wifi", "cellular"]),
    available: z.boolean(),
    reasons: z
      .array(
        z.enum([
          "modem_absent",
          "sim_missing",
          "subscription_suspended",
          "sim_network_blocked",
        ]),
      )
      .max(8),
    upstreamBytesPerSecond: z.number().nullable(),
    downstreamBytesPerSecond: z.number().nullable(),
    policies: z
      .array(
        z
          .object({
            id: STR_64K,
            by: z.enum(["simId", "iccid", "operator"]),
            service: z.enum(["online", "blocked"]),
          })
          .strict(),
      )
      .max(200),
    enforced: z.boolean(),
  })
  .strict();

export const modemWireSchema = z
  .object({
    slot: z.enum(["no_modem", "empty", "inserted"]),
    reporting: z.enum(["none", "iccid", "iccid-and-imsi"]),
    networkInterface: z.enum(["ethernet", "wifi", "cellular"]),
    /** #930: whether the link may be up, why not, and the effective caps. */
    link: cellularLinkWireSchema.optional(),
    sim: z
      .object({
        simId: STR_64K,
        iccid: STR_64K.nullable(),
        imsi: STR_64K.nullable(),
        operator: STR_64K.nullable(),
        subscription: z.enum(["active", "suspended"]),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type ModemWire = z.infer<typeof modemWireSchema>;

/**
 * One OCPP 2.x display message the station stores (O01-O06): the
 * `MessageInfoType` as the CSMS set it, and whether it is on the display
 * now (after its `startDateTime`, O01.FR.06).
 */
export const displayMessageWireSchema = z
  .object({
    displayed: z.boolean(),
    message: z.record(z.string(), z.unknown()),
  })
  .strict();
export type DisplayMessageWire = z.infer<typeof displayMessageWireSchema>;

export const statusWireSchema = z
  .object({
    id: STR_64K,
    status: STR_64K,
    error: STR_64K,
    connectors: z.array(connectorStatusWireSchema).max(1_000),
    heartbeat: z
      .object({
        intervalSeconds: z.number(),
        lastSentAt: z.string().nullable(),
      })
      .strict()
      .optional(),
    networkSim: z
      .object({
        enabled: z.boolean(),
        manualRuleIds: z.array(STR_64K).max(1000),
      })
      .strict()
      .nullable()
      .optional(),
    config: wireCpConfigSchema.optional(),
    /** #928: absent when the station has no modem model. */
    modem: modemWireSchema.optional(),
    /** OCPP 2.x: the stored display messages; absent when there are none. */
    displayMessages: z.array(displayMessageWireSchema).max(1_000).optional(),
  })
  .strict();
export type StatusWire = z.infer<typeof statusWireSchema>;

interface FullStatus {
  id: string;
  status: string;
  error: string;
  // Passed straight through (validated separately by statusWireSchema), so we
  // accept any connector shape — the daemon's ConnectorStatus has no index
  // signature and would otherwise not be assignable to Record<string, unknown>.
  connectors: ReadonlyArray<unknown>;
  heartbeat?: { intervalSeconds: number; lastSentAt: string | null };
  networkSim?: { enabled: boolean; manualRuleIds: string[] } | null;
  config?: FullCpConfig;
  modem?: ModemWire;
  displayMessages?: DisplayMessageWire[];
}

/** Map `service.getStatus()` → wire status with the embedded config redacted. */
export function statusToWire(status: FullStatus): StatusWire {
  return {
    id: status.id,
    status: status.status,
    error: status.error,
    connectors: status.connectors as StatusWire["connectors"],
    heartbeat: status.heartbeat,
    networkSim: status.networkSim,
    config: status.config ? redactCp(status.config) : undefined,
    ...(status.modem ? { modem: status.modem } : {}),
    ...(status.displayMessages?.length
      ? { displayMessages: status.displayMessages }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// CpListItem + registry cp push
// ---------------------------------------------------------------------------

export const cpListItemSchema = wireCpConfigSchema.extend({
  cpId: STR_64K,
  status: STR_64K,
  networkSim: z
    .object({
      enabled: z.boolean(),
      manualRuleIds: z.array(STR_64K).max(1000),
    })
    .strict()
    .nullable()
    .optional(),
});
export type CpListItem = z.infer<typeof cpListItemSchema>;

interface FullCp {
  id: string;
  status: string;
  config: FullCpConfig;
  networkSim?: { enabled: boolean; manualRuleIds: string[] } | null;
}

/** The ONLY constructor for a registry `cp` push payload (structurally redacted). */
export function registryCpToWire(cp: FullCp): CpListItem {
  return {
    ...redactCp(cp.config),
    cpId: cp.id,
    status: cp.status,
    networkSim: cp.networkSim,
  };
}

// ---------------------------------------------------------------------------
// CLIEvent wire form
// ---------------------------------------------------------------------------

export const cliEventWireSchema = z
  .object({
    event: z.string().max(128),
    data: z.unknown(),
    /** When it happened on the stations' clock, ISO 8601 UTC. Sent by a
     *  daemon on a simulated clock (scaled or stepped); absent on the
     *  platform clock, where the receiver's own clock says the same. */
    timestamp: z.string().optional(),
  })
  .strict();
export type CliEventWire = z.infer<typeof cliEventWireSchema>;

const URL_WITH_CREDS = /^[a-zA-Z][\w+.-]*:\/\/[^@/]*@/;
const TLS_MATERIAL_KEY_NAMES = new Set([
  "ca",
  "cert",
  "certificate",
  "key",
  "passphrase",
  "privatekey",
]);

/**
 * Defensively redact event data: drop sensitive keys AND strip embedded
 * `user:pass@` credentials from any URL-shaped string value. CLIEvents do not
 * carry CP config today, so this is belt-and-suspenders (B-1).
 */
function deepRedact(value: unknown): unknown {
  const withoutSecrets = redactSensitiveValue(value);
  if (typeof withoutSecrets === "string") {
    return URL_WITH_CREDS.test(withoutSecrets)
      ? redactUrl(withoutSecrets)
      : withoutSecrets;
  }
  if (Array.isArray(withoutSecrets)) return withoutSecrets.map(deepRedact);
  if (withoutSecrets && typeof withoutSecrets === "object") {
    return Object.fromEntries(
      Object.entries(withoutSecrets as Record<string, unknown>).map(
        ([k, v]) => [
          k,
          normalizeKeyName(k) === "tls" ? redactTlsMaterial(v) : deepRedact(v),
        ],
      ),
    );
  }
  return withoutSecrets;
}

function redactTlsMaterial(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactTlsMaterial);
  if (!value || typeof value !== "object") return deepRedact(value);

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !TLS_MATERIAL_KEY_NAMES.has(normalizeKeyName(key)))
      .map(([key, nested]) => [key, redactTlsMaterial(nested)]),
  );
}

/** Bound + defensively redact a CLIEvent for the wire. */
export function eventToWire(evt: {
  event: string;
  data: unknown;
  timestamp?: string;
}): CliEventWire {
  return {
    event: evt.event,
    data: deepRedact(evt.data),
    timestamp: evt.timestamp,
  };
}
