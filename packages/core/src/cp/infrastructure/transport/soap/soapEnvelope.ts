import type { SoapDecodeFailure } from "@open-ocpp-stack/ocpp-ts-soap";
import type { Role } from "@open-ocpp-stack/ocpp-ts/model";
import {
  SoapDecodeError,
  contentTypeOf,
  cxfFaultActions,
  decodeEnvelope,
  encodeFault,
  encodeRequest,
  encodeResponse,
  messageShape,
  peerOf,
  roleOfService,
  sdkDialectOf,
} from "./sdkSoapCodec";
import {
  OCPP15_DIALECT,
  OCPP15_SOAP_NAMESPACES,
  type SoapDialect,
  type SoapOperation,
} from "./dialect";

// Re-export for backward compatibility
export { OCPP15_SOAP_NAMESPACES };
export type { SoapOperation };

export { WSA_ANONYMOUS as WSA_ANONYMOUS_ADDRESS } from "@open-ocpp-stack/ocpp-ts-soap";

export const OCPP15_REGISTRATION_STATUSES = ["Accepted", "Rejected"] as const;
export type Ocpp15RegistrationStatus =
  (typeof OCPP15_REGISTRATION_STATUSES)[number];

export interface SoapOperationMetadata {
  readonly action: `/${string}`;
  readonly requestWrapper: string;
  readonly responseWrapper: string;
  readonly namespace: string;
  /**
   * Which service the operation targets: "cs" = CentralSystemService (CP→CS),
   * "cp" = ChargePointService (CS→CP). Doubles as the wire XML prefix.
   */
  readonly target: "cs" | "cp";
  /**
   * When true, this operation can be sent/received in both directions (e.g. DataTransfer
   * in OCPP 1.5/1.6, which exists in both CS→CP and CP→CS with the same wrapper name
   * but different namespaces). Enables service-specific namespace selection and
   * ambiguity resolution during parsing.
   */
  readonly bidirectional?: true;
}

export type SoapPayloadValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | SoapPayloadValue[]
  | { readonly [key: string]: SoapPayloadValue };

export type SoapPayload = Record<string, SoapPayloadValue>;

export type SoapParsedValue =
  | string
  | number
  | boolean
  | null
  | SoapParsedValue[]
  | { [key: string]: SoapParsedValue };

export type SoapParsedPayload = Record<string, SoapParsedValue>;

export interface ParsedSoapFault {
  readonly code: string;
  readonly reason: string;
}

export class SoapFaultError extends Error {
  readonly fault: ParsedSoapFault;
  readonly httpStatus?: number;

  constructor(fault: ParsedSoapFault, httpStatus?: number) {
    const statusPrefix = httpStatus === undefined ? "" : `HTTP ${httpStatus} `;
    super(`${statusPrefix}SOAP Fault ${fault.code}: ${fault.reason}`);
    this.name = "SoapFaultError";
    this.fault = fault;
    this.httpStatus = httpStatus;
  }
}

export type SoapMessageKind = "request" | "response";

export interface BuildSoapEnvelopeOptions {
  readonly operation: SoapOperation;
  readonly kind?: SoapMessageKind;
  readonly chargeBoxIdentity: string;
  readonly messageId: string;
  readonly from: string;
  readonly to: string;
  readonly payload?: SoapPayload;
  readonly relatesTo?: string;
  readonly dialect?: SoapDialect;
  /**
   * For bidirectional operations (e.g. DataTransfer), selects the service's namespace
   * and prefix ("cs" for CP→CS, "cp" for CS→CP). When unset, uses the metadata.target
   * (default to "cs" for CP→CS direction). Ignored for non-bidirectional operations.
   */
  readonly service?: "cs" | "cp";
}

export interface BuildSoapFaultEnvelopeOptions {
  readonly reason: string;
  readonly code?: "Sender" | "Receiver";
}

export interface ParsedSoapEnvelope {
  readonly operation: SoapOperation;
  readonly kind: SoapMessageKind;
  readonly action: string;
  readonly messageId: string;
  readonly from: string;
  readonly replyTo: string;
  readonly to: string;
  readonly relatesTo?: string;
  readonly chargeBoxIdentity?: string;
  readonly namespace: string;
  readonly wrapper: string;
  readonly payload: SoapParsedPayload;
}

// Re-export for backward compatibility. The 1.5 dialect defines every
// operation in the current SoapOperation union, so the full Record cast holds.
export const SOAP_OPERATION_METADATA =
  OCPP15_DIALECT.operationMetadata as Readonly<
    Record<SoapOperation, SoapOperationMetadata>
  >;

function requireOperationMetadata(
  dialect: SoapDialect,
  operation: SoapOperation,
): SoapOperationMetadata {
  const metadata = dialect.operationMetadata[operation];
  if (!metadata) {
    throw new Error(
      `SOAP operation ${operation} is not defined for ${dialect.version}`,
    );
  }
  return metadata;
}

/** The service an operation's message belongs to: its metadata's, or for a
 *  bidirectional one (DataTransfer) the one the caller names. */
function serviceOf(
  metadata: SoapOperationMetadata,
  service: "cs" | "cp" | undefined,
): "cs" | "cp" {
  return metadata.bidirectional && service ? service : metadata.target;
}

/**
 * Writes a request or a response with the SDK codec (sdkSoapCodec.ts). Throws
 * a `SoapEncodeError` when the SDK refuses the payload: nothing is sent.
 */
export function buildSoapEnvelope(options: BuildSoapEnvelopeOptions): string {
  const dialect = options.dialect ?? OCPP15_DIALECT;
  const kind = options.kind ?? "request";
  const metadata = requireOperationMetadata(dialect, options.operation);
  const service = roleOfService(serviceOf(metadata, options.service));
  const sdk = sdkDialectOf(dialect);
  if (kind === "response") {
    if (!options.relatesTo) throw new Error("SOAP responses require relatesTo");
    return encodeResponse({
      dialect: sdk,
      service,
      operation: options.operation,
      payload: options.payload ?? {},
      messageId: options.messageId,
      relatesTo: options.relatesTo,
      to: options.to,
    });
  }
  return encodeRequest({
    dialect: sdk,
    service,
    operation: options.operation,
    chargeBoxIdentity: options.chargeBoxIdentity,
    payload: options.payload ?? {},
    messageId: options.messageId,
    from: options.from,
    to: options.to,
  });
}

export function buildSoapFaultEnvelope(
  options: BuildSoapFaultEnvelopeOptions,
): string {
  const reason = options.reason.length > 0 ? options.reason : "SOAP fault";
  return encodeFault(options.code ?? "Sender", reason);
}

export function soapFaultContentType(): string {
  return "application/soap+xml; charset=utf-8";
}

export function soapContentTypeForOperation(
  operation: SoapOperation,
  kind: SoapMessageKind = "request",
  dialect: SoapDialect = OCPP15_DIALECT,
  service?: "cs" | "cp",
): string {
  const metadata = requireOperationMetadata(dialect, operation);
  return contentTypeOf(
    sdkDialectOf(dialect),
    roleOfService(serviceOf(metadata, service)),
    operation,
    kind,
  );
}

function asParsedPayload(payload: unknown): SoapParsedPayload {
  return typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload)
    ? (payload as SoapParsedPayload)
    : {};
}

/**
 * Reads a request or a response with the SDK codec. The payload is the JSON
 * value of the body, typed by the WSDL: numbers and booleans as such, every
 * list an array. Throws on a Fault and on any envelope the SDK refuses.
 */
export function parseSoapEnvelope(
  xml: string,
  dialect: SoapDialect = OCPP15_DIALECT,
): ParsedSoapEnvelope {
  const sdk = sdkDialectOf(dialect);
  const { message, reader } = decodeEnvelope(sdk, xml);
  if (message.kind === "fault") {
    throw new Error("SOAP envelope is a Fault, not an operation");
  }
  const operation = message.action as SoapOperation;
  // A request is for the reader's service; a response answers its peer's.
  const service: Role = message.kind === "request" ? reader : peerOf(reader);
  const shape = messageShape(sdk, service, operation, message.kind);
  const common = {
    operation,
    kind: message.kind,
    action: message.addressing.action,
    namespace: sdk.services[service].namespace,
    wrapper: shape?.element ?? operation,
    payload: asParsedPayload(message.payload),
  };
  if (message.kind === "request") {
    const { addressing } = message;
    return {
      ...common,
      messageId: addressing.messageId,
      from: addressing.from ?? "",
      replyTo: addressing.replyTo ?? "",
      to: addressing.to ?? "",
      chargeBoxIdentity: message.chargeBoxIdentity,
    };
  }
  return {
    ...common,
    messageId: message.addressing.messageId ?? "",
    from: "",
    replyTo: "",
    to: message.addressing.to ?? "",
    relatesTo: message.addressing.relatesTo,
  };
}

/** SOAP-level refusals of a well-formed envelope: not a Fault, and not ours to
 *  report here; `parseSoapEnvelope` reports them. */
const NOT_A_FAULT_REFUSALS: ReadonlySet<SoapDecodeFailure["reason"]> = new Set([
  "header-not-understood",
  "invalid-header",
  "unsupported-header",
  "unsupported-encoding",
  "unknown-operation",
  "action-mismatch",
  "invalid-body",
]);

/**
 * The Fault an envelope carries, or null when it carries an operation. Throws
 * when the text is not a SOAP envelope at all (an HTML error page, a DOCTYPE).
 * `operation`: the operation of the CSMS's service the station called, whose
 * Fault may also be addressed with the action an Apache CXF CSMS (SteVe)
 * gives it (open-ocpp-stack/ocpp-ts#341); no other action is accepted.
 */
export function parseSoapFaultEnvelope(
  xml: string,
  dialect: SoapDialect = OCPP15_DIALECT,
  operation?: SoapOperation,
): ParsedSoapFault | null {
  const sdk = sdkDialectOf(dialect);
  try {
    const { message } = decodeEnvelope(
      sdk,
      xml,
      operation === undefined
        ? undefined
        : cxfFaultActions(sdk, "csms", operation),
    );
    if (message.kind !== "fault") return null;
    return {
      code: `s:${message.fault.code}`,
      reason: message.fault.reasons[0]?.text ?? "",
    };
  } catch (error) {
    if (
      error instanceof SoapDecodeError &&
      NOT_A_FAULT_REFUSALS.has(error.failure.reason)
    ) {
      return null;
    }
    throw error;
  }
}
