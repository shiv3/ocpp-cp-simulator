/**
 * OECS (Open EV Charger Specification, https://github.com/ChargePi/oecs)
 * charger model -> simulator blueprint (#331).
 *
 * Pure and dependency-free: the caller reads the document, hashes the bytes it
 * read and passes both; nothing here does I/O or fetches a URL. The result is
 * materialized: the blueprint holds the values, not a reference to the
 * document, so a later change of the source does not change a simulation.
 *
 * The output follows the blueprint file shape of draft PR #969
 * (`schemaVersion`, `source` with `format: "oecs"`, the documents by SHA-256,
 * `unmapped[]`, `mapperRevision`). A build without that change still accepts
 * the blueprint through `blueprint.save` and drops the two fields.
 *
 * What is mapped, and why the rest is not, is in
 * docs/analyses/oecs-as-a-charger-model-source.md.
 */

/** Bumped whenever a mapping rule changes, so a re-import shows it. */
export const OECS_MAPPER_REVISION = "oecs-blueprint/1";

/**
 * OECS versions this mapper reads. 2.1.0 only adds `software.compatibleBackends`
 * to 2.0.0, which is not mapped. 1.x documents are refused: their schema
 * differs (no enums on currentType / model.type) and was not checked.
 */
export const SUPPORTED_OECS_VERSIONS = ["2.0.0", "2.1.0"] as const;

export type OecsOcppVersion =
  "OCPP-1.6J" | "OCPP-1.6S" | "OCPP-2.0.1" | "OCPP-2.1";

export interface OecsImportOptions {
  /** Lowercase hex SHA-256 of the bytes the document was parsed from. */
  sha256: string;
  /** Where the document came from (a path or URL); informative only. */
  uri: string;
  /** ISO 8601 date of reading; audit only, never part of the id. */
  retrievedAt: string;
  /** Required when the document declares several usable OCPP versions. */
  ocppVersion?: OecsOcppVersion;
  id?: string;
  name?: string;
}

export interface OecsProblem {
  /** RFC 6901 JSON Pointer into the document. */
  pointer: string;
  message: string;
}

export interface OecsCandidate {
  ocppVersion: OecsOcppVersion;
  pointer: string;
}

/** A blueprint in the #969 file shape. */
export interface OecsBlueprint {
  schemaVersion: 1;
  id: string;
  name: string;
  description: string;
  params: {
    vendor: string;
    model: string;
    ocppVersion: OecsOcppVersion;
    connectors: number;
    bootNotification?: { firmwareVersion?: string; meterType?: string };
    chargerCapabilities?: {
      connectors: Array<{ connectorId: number; maxDeliveryPowerW: number }>;
      powerSharing?: { totalPowerW: number; strategy: "active" };
    };
  };
  source: {
    format: "oecs";
    documents: Array<{
      id: string;
      title: string;
      publisher: string;
      uri: string;
      revision?: string;
      sha256: string;
      retrievedAt: string;
    }>;
    unmapped: Array<{ what: string; documentId: string; locator: string }>;
    mapperRevision: string;
  };
}

export type OecsImportResult =
  | {
      ok: true;
      blueprint: OecsBlueprint;
      /** Facts to read before trusting the blueprint. */
      warnings: OecsProblem[];
      /** Present document parts the blueprint does not carry. */
      unmapped: string[];
    }
  | {
      ok: false;
      errors: OecsProblem[];
      /** Set when the OCPP version has to be chosen. */
      candidates?: OecsCandidate[];
    };

/** BootNotification field lengths per selected version (OCPP 1.6 §6.2 / 2.0.1 2.13). */
const BOOT_LIMITS: Record<
  "1.6" | "2.x",
  { vendor: number; model: number; firmwareVersion: number; meterType?: number }
> = {
  "1.6": { vendor: 20, model: 20, firmwareVersion: 50, meterType: 25 },
  "2.x": { vendor: 50, model: 20, firmwareVersion: 50 },
};

/** Most `unmapped` entries the #969 provenance schema takes. */
const MAX_UNMAPPED = 500;

export function blueprintFromOecs(
  document: unknown,
  options: OecsImportOptions,
): OecsImportResult {
  const errors: OecsProblem[] = [];
  const warnings: OecsProblem[] = [];
  if (!/^[0-9a-f]{64}$/.test(options.sha256)) {
    return {
      ok: false,
      errors: [
        { pointer: "", message: "sha256 must be 64 lowercase hex digits" },
      ],
    };
  }
  if (!isObject(document)) {
    return {
      ok: false,
      errors: [{ pointer: "", message: "not a JSON object" }],
    };
  }

  const version = document.version;
  if (
    typeof version !== "string" ||
    !(SUPPORTED_OECS_VERSIONS as readonly string[]).includes(version)
  ) {
    return {
      ok: false,
      errors: [
        {
          pointer: "/version",
          message: `OECS version ${JSON.stringify(version)} is not supported; this importer reads ${SUPPORTED_OECS_VERSIONS.join(", ")}`,
        },
      ],
    };
  }

  // Leaves (or whole subtrees) the blueprint takes a value from.
  const used = new Set<string>(["/version", "/$schema"]);

  const vendor = requireString(document, ["manufacturer", "name"], errors);
  const modelName = requireString(document, ["model", "name"], errors);
  if (vendor) used.add("/manufacturer/name");
  if (modelName) used.add("/model/name");
  const partNumber = optionalString(document, ["model", "partNumber"]);

  const connectors = readConnectors(document, errors, warnings, used);
  const selected = selectOcpp(document, options.ocppVersion, errors, used);
  if (errors.length > 0 || !vendor || !modelName || !connectors || !selected) {
    return {
      ok: false,
      errors,
      ...(selected === null && candidatesOf(document).length > 1
        ? { candidates: candidatesOf(document) }
        : {}),
    };
  }

  const family = selected.ocppVersion.startsWith("OCPP-1.6") ? "1.6" : "2.x";
  const limits = BOOT_LIMITS[family];
  checkLength(
    warnings,
    "/manufacturer/name",
    vendor,
    limits.vendor,
    selected.ocppVersion,
  );
  checkLength(
    warnings,
    "/model/name",
    modelName,
    limits.model,
    selected.ocppVersion,
  );

  const bootNotification: { firmwareVersion?: string; meterType?: string } = {};
  const firmware = optionalString(document, [
    "software",
    "firmware",
    "currentVersion",
  ]);
  if (firmware) {
    bootNotification.firmwareVersion = firmware;
    used.add("/software/firmware/currentVersion");
    checkLength(
      warnings,
      "/software/firmware/currentVersion",
      firmware,
      limits.firmwareVersion,
      selected.ocppVersion,
    );
  }
  const meterMaker = optionalString(document, [
    "hardware",
    "meter",
    "manufacturer",
  ]);
  const meterModel = optionalString(document, ["hardware", "meter", "model"]);
  if (meterMaker || meterModel) {
    const meterType = [meterMaker, meterModel].filter(Boolean).join(" ");
    bootNotification.meterType = meterType;
    if (meterMaker) used.add("/hardware/meter/manufacturer");
    if (meterModel) used.add("/hardware/meter/model");
    if (limits.meterType !== undefined) {
      checkLength(
        warnings,
        "/hardware/meter",
        meterType,
        limits.meterType,
        selected.ocppVersion,
      );
    }
  }

  const capped = connectors.filter((c) => c.maxDeliveryPowerW !== null);
  let powerSharing: { totalPowerW: number; strategy: "active" } | undefined;
  const output = at(document, ["hardware", "electrical", "output"]);
  const aggregate = readPower(
    isObject(output) ? output.maxPower : undefined,
    "/hardware/electrical/output/maxPower",
    errors,
  );
  if (errors.length > 0) return { ok: false, errors };
  if (
    connectors.length > 1 &&
    isObject(output) &&
    output.dynamicPowerSharing === true &&
    aggregate !== null
  ) {
    // The station divides one budget between the sessions that run.
    powerSharing = { totalPowerW: aggregate, strategy: "active" };
    used.add("/hardware/electrical/output/maxPower");
    used.add("/hardware/electrical/output/dynamicPowerSharing");
  } else if (aggregate !== null) {
    const sum = capped.reduce((s, c) => s + c.maxDeliveryPowerW!, 0);
    if (connectors.length > 1 && sum > aggregate) {
      warnings.push({
        pointer: "/hardware/electrical/output/maxPower",
        message: `The connectors add up to ${sum} W, above the station's ${aggregate} W, and the document declares no dynamicPowerSharing: each connector keeps its own cap`,
      });
    }
    if (connectors.length === 1 && capped.length === 0) {
      // One outlet without its own rating: the station's rating is its cap.
      connectors[0]!.maxDeliveryPowerW = aggregate;
      capped.push(connectors[0]!);
      used.add("/hardware/electrical/output/maxPower");
    }
  }

  const id =
    options.id ??
    slug(`${vendor} ${partNumber ?? modelName} ${selected.ocppVersion}`);
  if (partNumber && !options.id) used.add("/model/partNumber");
  const documentId = `oecs:${options.sha256.slice(0, 16)}`;
  const unmapped = unmappedPointers(document, used);
  if (unmapped.length > MAX_UNMAPPED) {
    warnings.push({
      pointer: "",
      message: `${unmapped.length} unmapped parts; the first ${MAX_UNMAPPED} are recorded`,
    });
  }

  const metaDoc = at(document, ["metadata", "document"]);
  const revision = isObject(metaDoc) ? stringOr(metaDoc.updatedAt) : undefined;
  const publisher =
    (isObject(metaDoc) ? stringOr(metaDoc.createdBy) : undefined) ?? vendor;

  const blueprint: OecsBlueprint = {
    schemaVersion: 1,
    id,
    name:
      options.name ?? `${vendor} ${modelName} (OECS, ${selected.ocppVersion})`,
    description: clip(
      `Imported from an OECS ${version} document (sha256 ${options.sha256.slice(0, 12)}…) by ${OECS_MAPPER_REVISION}; OCPP entry ${selected.pointer}. Hardware capabilities only, not firmware behaviour. Product names are trademarks of their owners.`,
      1024,
    ),
    params: {
      vendor,
      model: modelName,
      ocppVersion: selected.ocppVersion,
      connectors: connectors.length,
      ...(Object.keys(bootNotification).length > 0 ? { bootNotification } : {}),
      ...(capped.length > 0 || powerSharing
        ? {
            chargerCapabilities: {
              connectors: capped.map((c) => ({
                connectorId: c.connectorId,
                maxDeliveryPowerW: c.maxDeliveryPowerW!,
              })),
              ...(powerSharing ? { powerSharing } : {}),
            },
          }
        : {}),
    },
    source: {
      format: "oecs",
      documents: [
        {
          id: documentId,
          title: clip(`OECS ${version}: ${vendor} ${modelName}`, 1024),
          publisher: clip(publisher, 256),
          uri: clip(options.uri, 1024) || "unknown",
          ...(revision ? { revision: clip(revision, 256) } : {}),
          sha256: options.sha256,
          retrievedAt: options.retrievedAt.slice(0, 64),
        },
      ],
      unmapped: unmapped.slice(0, MAX_UNMAPPED).map((pointer) => ({
        what: "Not mapped by this importer",
        documentId,
        locator: clip(pointer, 256),
      })),
      mapperRevision: OECS_MAPPER_REVISION,
    },
  };
  return { ok: true, blueprint, warnings, unmapped };
}

interface MappedConnector {
  connectorId: number;
  maxDeliveryPowerW: number | null;
}

/** Order of `hardware.connectors[]`: OECS says array order is not meaningful. */
export function connectorOrder(
  a: { type: string; powerW: number | null; label: string; index: number },
  b: { type: string; powerW: number | null; label: string; index: number },
): number {
  return (
    cmp(a.type, b.type) ||
    (b.powerW ?? -1) - (a.powerW ?? -1) ||
    cmp(a.label, b.label) ||
    a.index - b.index
  );
}

function readConnectors(
  document: Record<string, unknown>,
  errors: OecsProblem[],
  warnings: OecsProblem[],
  used: Set<string>,
): MappedConnector[] | null {
  const list = at(document, ["hardware", "connectors"]);
  if (!Array.isArray(list) || list.length === 0) {
    errors.push({
      pointer: "/hardware/connectors",
      message: "at least one connector is required",
    });
    return null;
  }
  const plugs: Array<{
    type: string;
    powerW: number | null;
    label: string;
    index: number;
  }> = [];
  list.forEach((raw, index) => {
    const base = `/hardware/connectors/${index}`;
    if (!isObject(raw)) {
      errors.push({ pointer: base, message: "not an object" });
      return;
    }
    if (typeof raw.type !== "string" || typeof raw.currentType !== "string") {
      errors.push({
        pointer: base,
        message: "type and currentType are required",
      });
      return;
    }
    const powerW = readPower(raw.maxPower, `${base}/maxPower`, errors);
    if (powerW !== null) used.add(`${base}/maxPower`);
    else {
      warnings.push({
        pointer: `${base}/maxPower`,
        message: "No rated power: the connector is not capped",
      });
    }
    plugs.push({
      type: raw.type,
      powerW,
      label: typeof raw.label === "string" ? raw.label : "",
      index,
    });
  });
  if (errors.length > 0) return null;

  if (plugs.length > 1) {
    const output = at(document, ["hardware", "electrical", "output"]);
    const simultaneous = isObject(output)
      ? output.simultaneousChargingSupported
      : undefined;
    if (simultaneous !== true) {
      // OECS has no power-path field: plugs that cannot charge at once would
      // become simulator connectors that can, so the document is refused.
      errors.push({
        pointer: "/hardware/electrical/output/simultaneousChargingSupported",
        message: `${plugs.length} plugs (${plugs.map((p) => p.label || p.type).join(", ")}) and the document does not state simultaneousChargingSupported: true, so they cannot be mapped to independent connectors`,
      });
      return null;
    }
    used.add("/hardware/electrical/output/simultaneousChargingSupported");
  }

  return [...plugs].sort(connectorOrder).map((p, i) => ({
    connectorId: i + 1,
    maxDeliveryPowerW: p.powerW,
  }));
}

/** `{ value, unit: "W" | "kW" }` in watts; `null` when absent. */
function readPower(
  raw: unknown,
  pointer: string,
  errors: OecsProblem[],
): number | null {
  if (raw === undefined) return null;
  if (
    !isObject(raw) ||
    typeof raw.value !== "number" ||
    !Number.isFinite(raw.value) ||
    raw.value <= 0
  ) {
    errors.push({ pointer, message: "power must be { value > 0, unit }" });
    return null;
  }
  if (raw.unit === "W") return raw.value;
  if (raw.unit === "kW") return Math.round(raw.value * 1000 * 1000) / 1000;
  errors.push({
    pointer: `${pointer}/unit`,
    message: `unit ${JSON.stringify(raw.unit)} is not W or kW`,
  });
  return null;
}

const TRANSPORT_VERSIONS: Record<string, Record<string, OecsOcppVersion>> = {
  "1.6": {
    "websocket/json": "OCPP-1.6J",
    "http/soap": "OCPP-1.6S",
    "https/soap": "OCPP-1.6S",
  },
  "2.0.1": { "websocket/json": "OCPP-2.0.1" },
  "2.1": { "websocket/json": "OCPP-2.1" },
};

/** Every (OCPP entry, transport) the simulator can run. */
function candidatesOf(document: Record<string, unknown>): OecsCandidate[] {
  const protocols = at(document, ["software", "protocols"]);
  if (!Array.isArray(protocols)) return [];
  const out: OecsCandidate[] = [];
  protocols.forEach((p, index) => {
    if (!isObject(p) || p.name !== "OCPP" || typeof p.version !== "string") {
      return;
    }
    const byTransport = TRANSPORT_VERSIONS[p.version.trim()];
    if (!byTransport || !Array.isArray(p.transport)) return;
    const seen = new Set<OecsOcppVersion>();
    for (const t of p.transport) {
      const v = typeof t === "string" ? byTransport[t] : undefined;
      if (v && !seen.has(v)) {
        seen.add(v);
        out.push({ ocppVersion: v, pointer: `/software/protocols/${index}` });
      }
    }
  });
  return out;
}

function selectOcpp(
  document: Record<string, unknown>,
  wanted: OecsOcppVersion | undefined,
  errors: OecsProblem[],
  used: Set<string>,
): OecsCandidate | null {
  const candidates = candidatesOf(document);
  const pick = (c: OecsCandidate): OecsCandidate => {
    used.add(`${c.pointer}/name`);
    used.add(`${c.pointer}/version`);
    used.add(`${c.pointer}/transport`);
    return c;
  };
  if (candidates.length === 0) {
    errors.push({
      pointer: "/software/protocols",
      message:
        "The document declares no OCPP version and transport the simulator runs (1.6 over websocket/json or SOAP, 2.0.1, 2.1)",
    });
    return null;
  }
  if (wanted) {
    const match = candidates.find((c) => c.ocppVersion === wanted);
    if (match) return pick(match);
    errors.push({
      pointer: "/software/protocols",
      message: `The document does not declare ${wanted}; it declares ${candidates.map((c) => c.ocppVersion).join(", ")}`,
    });
    return null;
  }
  if (candidates.length === 1) return pick(candidates[0]!);
  errors.push({
    pointer: "/software/protocols",
    message: `The document declares several OCPP versions (${candidates.map((c) => c.ocppVersion).join(", ")}); choose one`,
  });
  return null;
}

/**
 * The smallest set of present subtrees that hold no used value: a subtree is
 * reported whole unless something under it was used.
 */
function unmappedPointers(
  document: Record<string, unknown>,
  used: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  const usedList = [...used];
  const walk = (value: unknown, pointer: string): void => {
    if (!present(value) || used.has(pointer)) return;
    const below = usedList.some((u) => u.startsWith(`${pointer}/`));
    if (!below) {
      out.push(pointer);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${pointer}/${i}`));
    } else if (isObject(value)) {
      for (const [k, v] of Object.entries(value))
        walk(v, `${pointer}/${escape(k)}`);
    }
  };
  for (const [k, v] of Object.entries(document)) walk(v, `/${escape(k)}`);
  return out;
}

function checkLength(
  warnings: OecsProblem[],
  pointer: string,
  value: string,
  max: number,
  version: string,
): void {
  if (value.length > max) {
    warnings.push({
      pointer,
      message: `${value.length} characters; the ${version} BootNotification field takes at most ${max}, so a CSMS may reject the boot. Shorten it in the blueprint`,
    });
  }
}

function requireString(
  document: Record<string, unknown>,
  path: string[],
  errors: OecsProblem[],
): string | null {
  const value = optionalString(document, path);
  if (value) return value;
  errors.push({
    pointer: `/${path.join("/")}`,
    message: "a non-empty string is required",
  });
  return null;
}

function optionalString(
  document: Record<string, unknown>,
  path: string[],
): string | undefined {
  return stringOr(at(document, path));
}

function stringOr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function at(value: unknown, path: string[]): unknown {
  let cur = value;
  for (const key of path) {
    if (!isObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Lowercase `[a-z0-9.-]`, words joined by `-`. */
export function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9.]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 200) || "oecs-import"
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function present(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value)) return Object.keys(value).length > 0;
  return true;
}

function escape(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}
