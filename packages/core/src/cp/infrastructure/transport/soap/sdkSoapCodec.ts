// The OCPP-S envelope codec of the station is the one of the Open OCPP Stack
// SOAP package, `@open-ocpp-stack/ocpp-ts-soap` (open-ocpp-stack/ocpp-ts#34):
// envelopes, WS-Addressing headers and bodies are written and read from the
// dialects generated from the pinned OCPP 1.2, 1.5 and 1.6 WSDLs. The HTTP
// server, the request queue and the handlers stay the simulator's.
// See docs/analyses/ocpp-protocol-stack.md#the-sdk-soap-codec.
import {
  cxfFaultAction,
  decodeSoap,
  encodeSoapFault,
  encodeSoapRequest,
  encodeSoapResponse,
  soapContentType,
  type SoapDecodeFailure,
  type SoapDialect as SdkDialect,
  type SoapEncodeFailure,
  type SoapField,
  type SoapMessage,
  type SoapMessageShape,
  type SoapService,
} from "@open-ocpp-stack/ocpp-ts-soap";
import { dialect as v12 } from "@open-ocpp-stack/ocpp-ts-soap/v12";
import { dialect as v15 } from "@open-ocpp-stack/ocpp-ts-soap/v15";
import { dialect as v16 } from "@open-ocpp-stack/ocpp-ts-soap/v16";
import type { Role } from "@open-ocpp-stack/ocpp-ts/model";
import { OCPP_1_2, OCPP_1_6_SOAP } from "../../../domain/types/OcppVersion";
import type { SoapDialect, SoapOperation } from "./dialect";

/** The SDK dialect of one of the simulator's SOAP dialects. */
export function sdkDialectOf(dialect: SoapDialect): SdkDialect {
  if (dialect.version === OCPP_1_6_SOAP) return v16;
  if (dialect.version === OCPP_1_2) return v12;
  return v15;
}

/** The service an operation's messages belong to: the CSMS's
 *  (CentralSystemService, "cs") or the station's (ChargePointService, "cp"). */
export function roleOfService(service: "cs" | "cp"): Role {
  return service === "cs" ? "csms" : "station";
}

export function peerOf(role: Role): Role {
  return role === "csms" ? "station" : "csms";
}

export function messageShape(
  dialect: SdkDialect,
  service: Role,
  operation: string,
  kind: "request" | "response",
): SoapMessageShape | undefined {
  return dialect.services[service].operations[operation]?.[kind];
}

const NUMERIC = new Set(["integer", "decimal"]);
const TEXTUAL = new Set(["string", "anyURI"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

function wireScalar(value: unknown, type: string): unknown {
  if (value instanceof Date) return value.toISOString();
  if (NUMERIC.has(type) && typeof value === "string" && value.trim() !== "") {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (type === "boolean" && (value === "true" || value === "false")) {
    return value === "true";
  }
  if (
    TEXTUAL.has(type) &&
    (typeof value === "number" || typeof value === "boolean")
  ) {
    return String(value);
  }
  return value;
}

/** The key of `value` a field is read from: its legacy spelling (`@_name`
 *  for an attribute, `#text` for an element's text) when that is present. */
/** An own member of `value`: one it inherits (`constructor`, `toString`)
 *  is no member of the payload. */
function own(value: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

function keyOf(value: Record<string, unknown>, field: SoapField): string {
  const legacy = field.attribute
    ? `@_${field.name}`
    : field.text
      ? "#text"
      : undefined;
  if (legacy === undefined || own(value, legacy) === undefined) {
    return field.name;
  }
  if (own(value, field.name) !== undefined) {
    // Neither may stand for the other: the simulator never builds both.
    throw new TypeError(
      `The SOAP payload gives both "${legacy}" and "${field.name}"`,
    );
  }
  return legacy;
}

/**
 * A payload as the simulator builds it, as the SDK types it. The simulator
 * writes numbers as strings (`transactionId: String(id)`), dates as `Date`,
 * 1.5 attributes as `@_name` and an element's text as `#text`; the SDK takes
 * the JSON value of the body, typed by the WSDL. Members the type does not
 * know are kept, for the SDK to refuse, a legacy `@_name` or `#text` the type
 * does not declare included.
 */
export function toWirePayload(
  value: unknown,
  type: string,
  service: SoapService,
): unknown {
  if (value === undefined || value === null) return value;
  const fields = service.types[type];
  if (!fields) return wireScalar(value, type);
  const textField = fields.find((field) => field.text);
  if (!isRecord(value)) {
    return textField
      ? { [textField.name]: wireScalar(value, textField.type) }
      : value;
  }
  const out: Record<string, unknown> = {};
  const consumed = new Set<string>();
  for (const field of fields) {
    const key = keyOf(value, field);
    const member = own(value, key);
    if (member === undefined) continue;
    consumed.add(key);
    out[field.name] = field.list
      ? (Array.isArray(member) ? member : [member]).map((item) =>
          toWirePayload(item, field.type, service),
        )
      : toWirePayload(member, field.type, service);
  }
  // Every member no field read is kept under its own key, for the SDK to
  // refuse (`element`): an unknown member, and a legacy `@_name` or `#text`
  // the type has no attribute or text for, which would otherwise be dropped.
  // Own keys only, and defined rather than assigned, so that `constructor`,
  // `toString` or `__proto__` is kept as the member it is.
  for (const [key, member] of Object.entries(value)) {
    if (member === undefined || consumed.has(key) || Object.hasOwn(out, key)) {
      continue;
    }
    Object.defineProperty(out, key, {
      value: member,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** An envelope the SDK refused to write. */
export class SoapEncodeError extends Error {
  constructor(
    operation: string,
    readonly failure: SoapEncodeFailure,
  ) {
    super(
      `SOAP ${operation} not encoded: ${failure.reason}` +
        (failure.path ? ` at ${failure.path}` : "") +
        (failure.constraint ? ` (${failure.constraint})` : ""),
    );
    this.name = "SoapEncodeError";
  }
}

/** An envelope the SDK refused to read. */
export class SoapDecodeError extends Error {
  constructor(readonly failure: SoapDecodeFailure) {
    super(
      `SOAP envelope refused: ${failure.reason}` +
        (failure.path ? ` at ${failure.path}` : ""),
    );
    this.name = "SoapDecodeError";
  }
}

export interface EncodeRequestOptions {
  readonly dialect: SdkDialect;
  /** The service the request is for. */
  readonly service: Role;
  readonly operation: SoapOperation;
  readonly chargeBoxIdentity: string;
  readonly payload: unknown;
  readonly messageId: string;
  readonly from: string;
  readonly to: string;
}

// The SDK types a payload per version and action, which a dialect chosen at
// run time cannot name: these views take the dialect and the options as the
// adapter builds them, and the SDK checks the payload against the WSDL.
type EncodeResult = ReturnType<typeof encodeSoapRequest>;
const encodeAnyRequest = encodeSoapRequest as unknown as (
  dialect: SdkDialect,
  options: object,
) => EncodeResult;
const encodeAnyResponse = encodeSoapResponse as unknown as (
  dialect: SdkDialect,
  options: object,
) => EncodeResult;

/** The payload as the SDK takes it, for an operation's request or response. */
function wirePayload(
  dialect: SdkDialect,
  service: Role,
  operation: SoapOperation,
  kind: "request" | "response",
  payload: unknown,
): unknown {
  const shape = messageShape(dialect, service, operation, kind);
  return shape
    ? toWirePayload(payload ?? {}, shape.type, dialect.services[service])
    : payload;
}

export function encodeRequest(options: EncodeRequestOptions): string {
  const { dialect, service, operation } = options;
  const result = encodeAnyRequest(dialect, {
    sender: peerOf(service),
    action: operation,
    chargeBoxIdentity: options.chargeBoxIdentity,
    payload: wirePayload(
      dialect,
      service,
      operation,
      "request",
      options.payload,
    ),
    addressing: {
      messageId: options.messageId,
      to: options.to,
      from: options.from,
    },
  });
  if (!result.ok) throw new SoapEncodeError(operation, result.error);
  return result.value;
}

export interface EncodeResponseOptions {
  readonly dialect: SdkDialect;
  /** The service of the request answered. */
  readonly service: Role;
  readonly operation: SoapOperation;
  readonly payload: unknown;
  readonly messageId: string;
  readonly relatesTo: string;
  readonly to: string;
}

export function encodeResponse(options: EncodeResponseOptions): string {
  const { dialect, service, operation } = options;
  const result = encodeAnyResponse(dialect, {
    requester: peerOf(service),
    action: operation,
    payload: wirePayload(
      dialect,
      service,
      operation,
      "response",
      options.payload,
    ),
    addressing: {
      relatesTo: options.relatesTo,
      messageId: options.messageId,
      to: options.to,
    },
  });
  if (!result.ok) throw new SoapEncodeError(operation, result.error);
  return result.value;
}

export function encodeFault(
  code: "Sender" | "Receiver",
  reason: string,
): string {
  const result = encodeSoapFault({ code, reason });
  // A Fault of a non-empty reason always encodes.
  if (!result.ok) throw new SoapEncodeError("Fault", result.error);
  return result.value;
}

/** The `Content-Type` of an operation's request or response. */
export function contentTypeOf(
  dialect: SdkDialect,
  service: Role,
  operation: SoapOperation,
  kind: "request" | "response",
): string {
  const shape = messageShape(dialect, service, operation, kind);
  return shape ? soapContentType(shape.action) : soapContentType("");
}

/**
 * The Fault actions of an Apache CXF peer, such as SteVe, answering
 * `operation` of `service` (open-ocpp-stack/ocpp-ts#341): the one action CXF
 * gives an undeclared Fault of that operation, and nothing else.
 */
export function cxfFaultActions(
  dialect: SdkDialect,
  service: Role,
  operation: string,
): readonly string[] {
  return [cxfFaultAction(dialect.services[service], operation)];
}

/**
 * Reads an envelope: as the station (requests to its service, responses of
 * the CSMS's) and, failing that, as the CSMS, since the simulator's mock
 * central systems read with the same function. The refusal reported is the
 * one of the role that knows the operation: the station's, unless the
 * station does not know it and the CSMS does (a malformed request to the
 * CSMS's service). `faultActions`: more actions a Fault may be addressed
 * with, besides the WS-Addressing ones ({@link cxfFaultActions}).
 */
export function decodeEnvelope(
  dialect: SdkDialect,
  xml: string,
  faultActions?: readonly string[],
): { readonly message: SoapMessage; readonly reader: Role } {
  const extra = faultActions === undefined ? {} : { faultActions };
  const asStation = decodeSoap(dialect, xml, { role: "station", ...extra });
  if (asStation.ok) return { message: asStation.value, reader: "station" };
  const asCsms = decodeSoap(dialect, xml, { role: "csms", ...extra });
  if (asCsms.ok) return { message: asCsms.value, reader: "csms" };
  const stationKnowsIt = asStation.error.reason !== "unknown-operation";
  throw new SoapDecodeError(
    stationKnowsIt || asCsms.error.reason === "unknown-operation"
      ? asStation.error
      : asCsms.error,
  );
}
