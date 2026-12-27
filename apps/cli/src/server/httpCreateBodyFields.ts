import * as path from "path";
import type { ChargePointInitOptions } from "../types";
import {
  isOcppVersion,
  isSoapVersion,
} from "@ocpp-cp-simulator/core/cp/domain/types/OcppVersion";
import { transportConfigSchema } from "@ocpp-cp-simulator/contracts/transportConfig";
import { labelsSchema } from "@ocpp-cp-simulator/contracts/labels";
import { modemConfigProblem } from "@ocpp-cp-simulator/core/cp/domain/modem/CellularModem";
import { stationTopologyProblem } from "@ocpp-cp-simulator/core/cp/domain/topology/stationTopologyConfig";
import {
  chargerCapabilitiesProblem,
  withDefaultConnectors,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargerCapabilities";
import {
  DISABLED_ACTION_ERROR_CODES,
  STATUS_TRANSITION_MODES,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/CapabilityProfile";
import {
  behaviorIdsSchema,
  behaviorParamsSchema,
} from "@ocpp-cp-simulator/contracts/methods";
import type { IdTagTypes } from "@ocpp-cp-simulator/core/cp/domain/auth/IdTagPool";
import {
  MAX_ID_TAGS,
  normalizeIdTagEntries,
  readIdTagPoolFile,
} from "./idTagFile";
import { reservedCpIdRejection } from "./eventScopes";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/errors";
import { normalizeSoapPath } from "../soapPath";

/**
 * Per-field-family readers for `parseCreateBody` (httpCreateBody.ts). Each
 * reads one slice of the create body, throws the same errors as before, and
 * is called in the original field order so the first error is unchanged.
 */

export type CreateBodyRecord = Record<string, unknown>;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** Whether a string parses as a `ws:` / `wss:` URL. */
function isWebSocketUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "ws:" || protocol === "wss:";
  } catch {
    return false;
  }
}

export function readIdentity(body: CreateBodyRecord): {
  cpId: string;
  wsUrl: string;
  supervisionUrls: string[] | undefined;
} {
  const cpId = body.cpId;
  if (typeof cpId !== "string" || cpId.length === 0) {
    throw new Error("cpId is required (string)");
  }
  const reserved = reservedCpIdRejection(cpId);
  if (reserved) throw new RpcFailure("invalid_params", reserved);
  // `wsUrl` may be one URL or several. Several is an OCPP-J concept — the
  // check that it is not SOAP happens below, once the version is known — and
  // the list is kept beside a single `wsUrl` rather than replacing it, so the
  // status snapshot, the persisted `charge_points.ws_url` and every log line
  // keep seeing one string.
  const rawWsUrl = body.wsUrl;
  let supervisionUrls: string[] | undefined;
  if (Array.isArray(rawWsUrl)) {
    supervisionUrls = rawWsUrl.filter(
      (u): u is string => typeof u === "string" && u.length > 0,
    );
    if (supervisionUrls.length !== rawWsUrl.length) {
      throw new Error("wsUrl entries must be non-empty strings");
    }
  }
  const wsUrl = supervisionUrls ? supervisionUrls[0] : rawWsUrl;
  if (typeof wsUrl !== "string" || wsUrl.length === 0) {
    throw new Error("wsUrl is required (string or non-empty array of strings)");
  }
  return { cpId, wsUrl, supervisionUrls };
}

export function readUrlDistribution(
  body: CreateBodyRecord,
): ChargePointInitOptions["urlDistribution"] {
  // Refused rather than defaulted: a typo like "round_robin" would otherwise
  // succeed and silently give the caller round-robin when they asked for
  // affinity, which is the opposite of the determinism affinity exists for.
  let urlDistribution: ChargePointInitOptions["urlDistribution"];
  if (Object.prototype.hasOwnProperty.call(body, "urlDistribution")) {
    if (
      body.urlDistribution !== "round-robin" &&
      body.urlDistribution !== "random" &&
      body.urlDistribution !== "cp-affinity"
    ) {
      throw new Error(
        'urlDistribution must be "round-robin", "random" or "cp-affinity"',
      );
    }
    urlDistribution = body.urlDistribution;
  }
  return urlDistribution;
}

export function readTransport(
  body: CreateBodyRecord,
): ChargePointInitOptions["transport"] {
  // #609: refused rather than defaulted, like urlDistribution — a typo in a
  // reconnect field must not silently leave the default policy in place.
  let transport: ChargePointInitOptions["transport"];
  if (Object.prototype.hasOwnProperty.call(body, "transport")) {
    const parsedTransport = transportConfigSchema.safeParse(body.transport);
    if (!parsedTransport.success) {
      const issue = parsedTransport.error.issues[0];
      throw new Error(
        `transport is invalid: ${issue.path.join(".") || "(root)"}: ${issue.message}`,
      );
    }
    transport = parsedTransport.data;
  }
  return transport;
}

export function readEndpoint(
  body: CreateBodyRecord,
  wsUrl: string,
): {
  centralSystemUrl: string;
  soapCallbackUrl: string | undefined;
  soapPath: string | undefined;
} {
  const centralSystemUrl =
    typeof body.centralSystemUrl === "string" &&
    body.centralSystemUrl.length > 0
      ? body.centralSystemUrl
      : wsUrl;
  const soapCallbackUrl =
    typeof body.soapCallbackUrl === "string" && body.soapCallbackUrl.length > 0
      ? body.soapCallbackUrl
      : undefined;
  const soapPath =
    typeof body.soapPath === "string" && body.soapPath.startsWith("/")
      ? normalizeSoapPath(body.soapPath)
      : undefined;
  return { centralSystemUrl, soapCallbackUrl, soapPath };
}

export function readConnectors(body: CreateBodyRecord): number {
  const connectors =
    typeof body.connectors === "number" && Number.isInteger(body.connectors)
      ? body.connectors
      : 1;
  if (connectors < 1) {
    throw new Error("connectors must be >= 1");
  }
  return connectors;
}

export function readVendorModel(body: CreateBodyRecord): {
  vendor: string;
  model: string;
} {
  const vendor =
    typeof body.vendor === "string" ? body.vendor : "Server-Vendor";
  const model = typeof body.model === "string" ? body.model : "Server-Model";
  return { vendor, model };
}

export function readOcppVersion(body: CreateBodyRecord): string {
  let ocppVersion = "OCPP-1.6J";
  if (Object.prototype.hasOwnProperty.call(body, "ocppVersion")) {
    if (typeof body.ocppVersion !== "string") {
      throw new Error("ocppVersion must be a string");
    }
    if (isOcppVersion(body.ocppVersion)) {
      ocppVersion = body.ocppVersion;
    } else {
      throw new Error("ocppVersion must be a supported OCPP version");
    }
  }
  return ocppVersion;
}

export function checkSoapConsistency(
  ocppVersion: string,
  opts: {
    readonly soapCallbackUrlDerivable?: boolean;
  },
  soapCallbackUrl: string | undefined,
  supervisionUrls: string[] | undefined,
  transport: ChargePointInitOptions["transport"],
): void {
  if (
    isSoapVersion(ocppVersion) &&
    !soapCallbackUrl &&
    !opts.soapCallbackUrlDerivable
  ) {
    throw new Error("soapCallbackUrl is required for OCPP SOAP versions");
  }
  // A SOAP charge point has no reconnect loop to rotate — it posts to the
  // Central System service and the CSMS calls back on one advertised address —
  // so a list would be accepted and then quietly ignored. Refuse it instead.
  if (isSoapVersion(ocppVersion) && supervisionUrls) {
    throw new Error(
      "wsUrl must be a single URL for the OCPP SOAP versions; several supervision URLs are an OCPP-J feature",
    );
  }
  // #611: same reasoning — the SOAP versions have no WebSocket to configure.
  if (transport?.ws && isSoapVersion(ocppVersion)) {
    throw new Error(
      "transport.ws applies to the OCPP-J WebSocket; the SOAP versions have none",
    );
  }
  // Every entry is checked here, not just the first. A later member is only
  // touched at reconnect time, where `buildOcppWebSocketUrl` calls `new URL()`
  // synchronously inside a `setTimeout` callback — a malformed one throws
  // there, uncaught, and takes the daemon down instead of failing over.
  for (const url of supervisionUrls ?? []) {
    if (!isWebSocketUrl(url)) {
      throw new Error(
        `wsUrl entry "${url}" is not a ws:// or wss:// URL; every supervision URL must be usable, since a later one is only reached on reconnect`,
      );
    }
  }
}

export function readIdTagPool(body: CreateBodyRecord): {
  idTags: readonly string[] | undefined;
  idTagTypes: IdTagTypes | undefined;
  idTagFile: string | undefined;
  idTagDistribution: ChargePointInitOptions["idTagDistribution"];
} {
  // The `file` form is resolved here, so what the charge point stores and
  // persists is always the list itself, and a bad path fails the create rather
  // than the first transaction. The path is kept alongside it (#314): without
  // `--watch` nothing re-reads it, but the daemon cannot re-establish a watch
  // for a charge point restored from `--state-db` unless it knows where the
  // list came from.
  let idTags: readonly string[] | undefined;
  let idTagTypes: IdTagTypes | undefined;
  let idTagFile: string | undefined;
  let idTagDistribution: ChargePointInitOptions["idTagDistribution"];
  if (isRecord(body.idTagPool)) {
    const pool = body.idTagPool;
    if (
      pool.distribution === "round-robin" ||
      pool.distribution === "random" ||
      pool.distribution === "connector-affinity"
    ) {
      idTagDistribution = pool.distribution;
    } else if (pool.distribution !== undefined) {
      throw new Error(
        'idTagPool.distribution must be "round-robin", "random" or "connector-affinity"',
      );
    }
    if (Array.isArray(pool.tags)) {
      // A string, or `{ idToken, type? }`, mixed freely.
      const content = normalizeIdTagEntries(pool.tags, "idTagPool.tags");
      idTags = content.tags;
      idTagTypes = content.types;
    } else if (typeof pool.file === "string" && pool.file.length > 0) {
      // Resolved against the process CWD here, once, and persisted absolute:
      // the read below already resolves it that way, so storing the caller's
      // relative string would have a `--state-db` daemon restarted from another
      // directory re-resolve it somewhere else and watch the wrong file — or
      // nothing at all — while reporting the pool as file-backed.
      const resolvedFile = path.resolve(pool.file);
      const content = readIdTagPoolFile(resolvedFile);
      idTags = content.tags;
      idTagTypes = content.types;
      idTagFile = resolvedFile;
    }
    if (!idTags || idTags.length === 0) {
      throw new Error("idTagPool needs a non-empty tags array or a file");
    }
    if (idTags.length > MAX_ID_TAGS) {
      throw new Error(`idTagPool holds at most ${MAX_ID_TAGS} tags`);
    }
  }

  return { idTags, idTagTypes, idTagFile, idTagDistribution };
}

export function readSecurity(body: CreateBodyRecord): {
  basicAuth: ChargePointInitOptions["basicAuth"];
  securityProfile: ChargePointInitOptions["securityProfile"];
} {
  let basicAuth: ChargePointInitOptions["basicAuth"] = null;
  if (isRecord(body.basicAuth)) {
    const username = body.basicAuth.username;
    const password = body.basicAuth.password;
    if (typeof username === "string" && typeof password === "string") {
      basicAuth = { username, password };
    }
  }
  let securityProfile: ChargePointInitOptions["securityProfile"];
  if (Object.prototype.hasOwnProperty.call(body, "securityProfile")) {
    const value = body.securityProfile;
    if (value === 0 || value === 1 || value === 2 || value === 3) {
      securityProfile = value;
    } else {
      throw new Error("securityProfile must be 0, 1, 2, or 3");
    }
  }
  return { basicAuth, securityProfile };
}

export function readFlags(body: CreateBodyRecord): {
  authorizationKey: string | undefined;
  cpoName: string | undefined;
  txUpdatedMeterValues: boolean | undefined;
  inboundValidation: ChargePointInitOptions["inboundValidation"];
  reservationAuthorizeIdTag: boolean | undefined;
  meterValueDecimalSeparator: ChargePointInitOptions["meterValueDecimalSeparator"];
  emptyMeterValues: boolean | undefined;
  bootOnReconnect: ChargePointInitOptions["bootOnReconnect"];
} {
  const authorizationKey =
    typeof body.authorizationKey === "string"
      ? body.authorizationKey
      : undefined;
  const cpoName = typeof body.cpoName === "string" ? body.cpoName : undefined;
  const txUpdatedMeterValues =
    typeof body.txUpdatedMeterValues === "boolean"
      ? body.txUpdatedMeterValues
      : undefined;
  let inboundValidation: ChargePointInitOptions["inboundValidation"];
  if (Object.prototype.hasOwnProperty.call(body, "inboundValidation")) {
    if (
      body.inboundValidation !== "off" &&
      body.inboundValidation !== "warn" &&
      body.inboundValidation !== "enforce"
    ) {
      throw new Error('inboundValidation must be "off", "warn" or "enforce"');
    }
    inboundValidation = body.inboundValidation;
  }
  const reservationAuthorizeIdTag =
    typeof body.reservationAuthorizeIdTag === "boolean"
      ? body.reservationAuthorizeIdTag
      : undefined;
  let meterValueDecimalSeparator: ChargePointInitOptions["meterValueDecimalSeparator"];
  if (body.meterValueDecimalSeparator !== undefined) {
    if (
      body.meterValueDecimalSeparator !== "." &&
      body.meterValueDecimalSeparator !== ","
    ) {
      throw new Error('meterValueDecimalSeparator must be "." or ","');
    }
    meterValueDecimalSeparator = body.meterValueDecimalSeparator;
  }
  const emptyMeterValues =
    typeof body.emptyMeterValues === "boolean"
      ? body.emptyMeterValues
      : undefined;
  const bootOnReconnect = body.bootOnReconnect;
  if (
    bootOnReconnect !== undefined &&
    bootOnReconnect !== "spec" &&
    bootOnReconnect !== "always" &&
    bootOnReconnect !== "never"
  ) {
    throw new Error('bootOnReconnect must be "spec", "always" or "never"');
  }
  return {
    authorizationKey,
    cpoName,
    txUpdatedMeterValues,
    inboundValidation,
    reservationAuthorizeIdTag,
    meterValueDecimalSeparator,
    emptyMeterValues,
    bootOnReconnect,
  };
}

export function readCapabilities(body: CreateBodyRecord): {
  capabilityProfile: ChargePointInitOptions["capabilityProfile"];
  chargerCapabilities: ChargePointInitOptions["chargerCapabilities"];
  modem: ChargePointInitOptions["modem"];
} {
  const capabilityProfile = parseCapabilityProfile(body.capabilityProfile);
  let chargerCapabilities: ChargePointInitOptions["chargerCapabilities"];
  if (body.chargerCapabilities !== undefined) {
    const problem = chargerCapabilitiesProblem(body.chargerCapabilities);
    if (problem) throw new Error(problem);
    chargerCapabilities = withDefaultConnectors(
      body.chargerCapabilities as object,
    );
  }
  let modem: ChargePointInitOptions["modem"];
  if (body.modem !== undefined) {
    const problem = modemConfigProblem(body.modem);
    if (problem) throw new Error(problem);
    modem = body.modem as ChargePointInitOptions["modem"];
  }
  return { capabilityProfile, chargerCapabilities, modem };
}

/** #628: checked against the station's own connectors. */
export function readTopology(
  body: CreateBodyRecord,
  connectors: number,
): Pick<ChargePointInitOptions, "topology"> {
  if (body.topology === undefined) return {};
  const problem = stationTopologyProblem(body.topology, connectors);
  if (problem) throw new Error(problem);
  return { topology: body.topology as ChargePointInitOptions["topology"] };
}

export function readTls(body: CreateBodyRecord): {
  tlsCaPath: string | undefined;
  tlsTrust: ChargePointInitOptions["tlsTrust"];
  tlsCertPath: string | undefined;
  tlsKeyPath: string | undefined;
  tls: ChargePointInitOptions["tls"];
} {
  const tlsCaPath =
    typeof body.tlsCaPath === "string" ? body.tlsCaPath : undefined;
  const tlsTrust = parseTlsTrust(body.tlsTrust);
  const tlsCertPath =
    typeof body.tlsCertPath === "string" ? body.tlsCertPath : undefined;
  const tlsKeyPath =
    typeof body.tlsKeyPath === "string" ? body.tlsKeyPath : undefined;
  let tls: ChargePointInitOptions["tls"];
  if (isRecord(body.tls)) {
    tls = {
      ...(typeof body.tls.ca === "string" ? { ca: body.tls.ca } : {}),
      ...(typeof body.tls.cert === "string" ? { cert: body.tls.cert } : {}),
      ...(typeof body.tls.key === "string" ? { key: body.tls.key } : {}),
      ...(typeof body.tls.rejectUnauthorized === "boolean"
        ? { rejectUnauthorized: body.tls.rejectUnauthorized }
        : {}),
      ...(typeof body.tls.serverName === "string"
        ? { serverName: body.tls.serverName }
        : {}),
    };
  }
  return { tlsCaPath, tlsTrust, tlsCertPath, tlsKeyPath, tls };
}

/** #1144: `undefined` when absent, an Error when malformed. Only the shape is
 *  checked here; the roots are resolved when the charge point is prepared. */
function parseTlsTrust(value: unknown): ChargePointInitOptions["tlsTrust"] {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("tlsTrust must be an object");
  }
  const raw = value as Record<string, unknown>;
  if (raw.mode !== "default" && raw.mode !== "custom-only") {
    throw new Error('tlsTrust.mode must be "default" or "custom-only"');
  }
  const roots = raw.rootFingerprints;
  if (roots === undefined) return { mode: raw.mode };
  if (!Array.isArray(roots) || roots.some((r) => typeof r !== "string")) {
    throw new Error("tlsTrust.rootFingerprints must be an array of strings");
  }
  return { mode: raw.mode, rootFingerprints: roots as string[] };
}

/**
 * The boot fields a caller may set: the flat keys of the 1.6 payload, or the
 * 2.x shape (`chargingStation.firmwareVersion`, `chargingStation.serialNumber`,
 * `chargingStation.modem.iccid` / `imsi`). A flat key wins when both name the
 * same field. The vendor and the model come from `vendor` / `model`.
 */
export function readBootNotification(
  body: CreateBodyRecord,
): ChargePointInitOptions["bootNotification"] {
  const bn = isRecord(body.bootNotification) ? body.bootNotification : null;
  if (!bn) return undefined;
  const station = isRecord(bn.chargingStation) ? bn.chargingStation : {};
  const modem = isRecord(station.modem) ? station.modem : {};
  const text = (...candidates: unknown[]): string | undefined =>
    candidates.find((v): v is string => typeof v === "string");
  const fields = {
    firmwareVersion: text(bn.firmwareVersion, station.firmwareVersion),
    chargePointSerialNumber: text(
      bn.chargePointSerialNumber,
      station.serialNumber,
    ),
    chargeBoxSerialNumber: text(bn.chargeBoxSerialNumber),
    meterSerialNumber: text(bn.meterSerialNumber),
    meterType: text(bn.meterType),
    iccid: text(bn.iccid, modem.iccid),
    imsi: text(bn.imsi, modem.imsi),
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined),
  ) as NonNullable<ChargePointInitOptions["bootNotification"]>;
}

export function readBehaviors(body: CreateBodyRecord): {
  behaviors: string[] | undefined;
  behaviorParams: ChargePointInitOptions["behaviorParams"];
} {
  // #446. Absent stays absent so `cp.update` keeps the current labels; a
  // given map (`{}` included) replaces them.
  let behaviors: string[] | undefined;
  if (body.behaviors !== undefined) {
    // Ids only. A string that is not a loaded id fails later, in the
    // registry, with the loaded ids named; it is never read as code or a path.
    const parsed = behaviorIdsSchema.safeParse(body.behaviors);
    if (!parsed.success) {
      throw new Error("behaviors must be an array of behavior ids");
    }
    behaviors = parsed.data;
  }
  let behaviorParams: ChargePointInitOptions["behaviorParams"];
  if (body.behaviorParams !== undefined) {
    // JSON only, bounded; the registry checks each entry against the schema of
    // the behavior it names.
    const parsed = behaviorParamsSchema.safeParse(body.behaviorParams);
    if (!parsed.success) {
      throw new Error(
        "behaviorParams must be an object of behavior id to a JSON object of params",
      );
    }
    behaviorParams = parsed.data as ChargePointInitOptions["behaviorParams"];
  }
  return { behaviors, behaviorParams };
}

export function readLabels(
  body: CreateBodyRecord,
): ChargePointInitOptions["labels"] {
  let labels: ChargePointInitOptions["labels"];
  if (body.labels !== undefined) {
    const parsed = labelsSchema.safeParse(body.labels);
    if (!parsed.success) throw new Error("labels must be a valid label map");
    labels = parsed.data;
  }
  return labels;
}

/** The separate wire identity: `undefined` when absent, an Error when malformed. */
export function readOcppIdentity(body: CreateBodyRecord): string | undefined {
  if (body.ocppIdentity === undefined) return undefined;
  if (
    typeof body.ocppIdentity !== "string" ||
    !/^[A-Za-z0-9._~-]{1,48}$/.test(body.ocppIdentity)
  ) {
    throw new Error(
      "ocppIdentity must be 1-48 characters of letters, digits, '.', '_', '~' or '-'",
    );
  }
  return body.ocppIdentity;
}

/** #618: `undefined` when absent, an Error when malformed. */
function parseCapabilityProfile(
  value: unknown,
): ChargePointInitOptions["capabilityProfile"] {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("capabilityProfile must be an object");
  }
  const raw = value as Record<string, unknown>;
  const names = (key: string): string[] | undefined => {
    const list = raw[key];
    if (list === undefined) return undefined;
    if (!Array.isArray(list) || list.some((v) => typeof v !== "string")) {
      throw new Error(`capabilityProfile.${key} must be an array of strings`);
    }
    return list as string[];
  };
  const oneOf = <T extends string>(
    key: string,
    allowed: readonly T[],
  ): T | undefined => {
    const v = raw[key];
    if (v === undefined) return undefined;
    if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
      throw new Error(
        `capabilityProfile.${key} must be one of ${allowed.join(", ")}`,
      );
    }
    return v as T;
  };
  const disabledActions = names("disabledActions");
  const triggerMessageTargets = names("triggerMessageTargets");
  const disabledActionErrorCode = oneOf(
    "disabledActionErrorCode",
    DISABLED_ACTION_ERROR_CODES,
  );
  const statusTransitions = oneOf("statusTransitions", STATUS_TRANSITION_MODES);
  return {
    ...(disabledActions ? { disabledActions } : {}),
    ...(triggerMessageTargets ? { triggerMessageTargets } : {}),
    ...(disabledActionErrorCode ? { disabledActionErrorCode } : {}),
    ...(statusTransitions ? { statusTransitions } : {}),
  };
}
