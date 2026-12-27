// The OCPP-S envelope codec of the station is the one of the Open OCPP Stack
// SOAP package, `@open-ocpp-stack/ocpp-ts-soap` (open-ocpp-stack/ocpp-ts#34):
// envelopes, WS-Addressing headers and bodies are written and read from the
// dialects generated from the pinned OCPP 1.2, 1.5 and 1.6 WSDLs. The HTTP
// server, the request queue and the handlers stay the simulator's.
// See docs/analyses/ocpp-protocol-stack.md#the-sdk-soap-codec.
import {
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

function memberOf(value: Record<string, unknown>, field: SoapField): unknown {
  if (field.attribute) return value[`@_${field.name}`] ?? value[field.name];
  if (field.text) return value["#text"] ?? value[field.name];
  return value[field.name];
}

/**
 * A payload as the simulator builds it, as the SDK types it. The simulator
 * writes numbers as strings (`transactionId: String(id)`), dates as `Date`,
 * 1.5 attributes as `@_name` and an element's text as `#text`; the SDK takes
 * the JSON value of the body, typed by the WSDL. Members the type does not
 * know are kept, for the SDK to refuse.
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
  for (const field of fields) {
    const member = memberOf(value, field);
    if (member === undefined) continue;
    out[field.name] = field.list
      ? (Array.isArray(member) ? member : [member]).map((item) =>
          toWirePayload(item, field.type, service),
        )
      : toWirePayload(member, field.type, service);
  }
  for (const [key, member] of Object.entries(value)) {
    if (key === "#text" || key.startsWith("@_") || key in out) continue;
    if (member !== undefined && !fields.some((f) => f.name === key)) {
      out[key] = member;
    }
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
 * Reads an envelope: as the station (requests to its service, responses of
 * the CSMS's) and, failing that, as the CSMS, since the simulator's mock
 * central systems read with the same function. The station's refusal is the
 * one reported.
 */
export function decodeEnvelope(
  dialect: SdkDialect,
  xml: string,
): { readonly message: SoapMessage; readonly reader: Role } {
  const asStation = decodeSoap(dialect, xml, { role: "station" });
  if (asStation.ok) return { message: asStation.value, reader: "station" };
  const asCsms = decodeSoap(dialect, xml, { role: "csms" });
  if (asCsms.ok) return { message: asCsms.value, reader: "csms" };
  throw new SoapDecodeError(asStation.error);
}
