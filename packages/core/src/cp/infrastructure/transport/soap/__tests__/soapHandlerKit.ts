import { expect } from "bun:test";
import type { ChargePoint } from "../../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import type { BootNotification } from "../../../../domain/types/OcppTypes";
import {
  buildSoapFaultEnvelope,
  OCPP15_SOAP_NAMESPACES,
  parseSoapEnvelope,
  SOAP_OPERATION_METADATA,
  soapContentTypeForOperation,
  WSA_ANONYMOUS_ADDRESS,
  type ParsedSoapEnvelope,
  type SoapOperation,
  type SoapPayload,
  type SoapPayloadValue,
} from "../soapEnvelope";
import {
  OCPP12_DIALECT,
  OCPP12_SOAP_NAMESPACES,
  OCPP15_DIALECT,
  OCPP16_DIALECT,
  OCPP16_SOAP_NAMESPACES,
} from "../dialect";
import type { OCPPSoapHandler } from "../OCPPSoapHandler";

export interface ReceivedSoapRequest {
  readonly body: string;
  readonly contentType: string;
  readonly parsed: ParsedSoapEnvelope;
}

export const FETCH_LOCK_KEY = Symbol.for("ocpp-cp-simulator.test.fetchLock");

export async function withGlobalFetch<T>(run: () => Promise<T>): Promise<T> {
  const globals = globalThis as typeof globalThis & {
    [FETCH_LOCK_KEY]?: Promise<void>;
  };
  const previous = globals[FETCH_LOCK_KEY] ?? Promise.resolve();
  let release = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chain = previous.then(() => current);
  globals[FETCH_LOCK_KEY] = chain;
  await previous;
  try {
    return await run();
  } finally {
    release();
    if (globals[FETCH_LOCK_KEY] === chain) {
      globals[FETCH_LOCK_KEY] = Promise.resolve();
    }
  }
}

export function responsePayloadFor(operation: SoapOperation): SoapPayload {
  switch (operation) {
    case "BootNotification":
      return {
        status: "Accepted",
        currentTime: "2026-06-30T00:00:00Z",
        heartbeatInterval: 0,
      };
    case "Heartbeat":
      return { currentTime: "2026-06-30T00:00:05Z" };
    case "Authorize":
      return { idTagInfo: { status: "Accepted" } };
    case "StartTransaction":
      return { transactionId: 101, idTagInfo: { status: "Accepted" } };
    case "StopTransaction":
      return {};
    case "MeterValues":
    case "StatusNotification":
    case "DataTransfer":
    case "DiagnosticsStatusNotification":
    case "FirmwareStatusNotification":
      return {};
    default:
      throw new Error(`Unexpected SOAP operation in fake CSMS: ${operation}`);
  }
}

export function xmlText(value: string): string {
  return value.replace(/[<>&'"]/g, (char) => {
    switch (char) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case "'":
        return "&apos;";
      case '"':
        return "&quot;";
      default:
        return char;
    }
  });
}

export function payloadValueXml(name: string, value: SoapPayloadValue): string {
  if (value === undefined) return "";
  if (Array.isArray(value)) {
    return value.map((item) => payloadValueXml(name, item)).join("");
  }
  if (value === null) return `<${name}/>`;
  if (value instanceof Date) {
    return `<${name}>${xmlText(value.toISOString())}</${name}>`;
  }
  if (typeof value === "object") {
    return `<${name}>${payloadXml(value as SoapPayload)}</${name}>`;
  }
  return `<${name}>${xmlText(String(value))}</${name}>`;
}

export function payloadXml(payload: SoapPayload): string {
  return Object.entries(payload)
    .map(([name, value]) => payloadValueXml(name, value))
    .join("");
}

export function buildSteVeStyleResponseEnvelope(
  operation: SoapOperation,
  messageId: string,
  relatesTo: string,
  payload: SoapPayload,
  responseNamespace?: string,
): string {
  const metadata = SOAP_OPERATION_METADATA[operation];
  const action = `${metadata.action}Response`;
  const actualNamespace = responseNamespace ?? metadata.namespace;
  return [
    `<soap:Envelope xmlns:soap="${OCPP15_SOAP_NAMESPACES.SOAP12}">`,
    "<soap:Header>",
    `<Action xmlns="${OCPP15_SOAP_NAMESPACES.WSA}">${xmlText(action)}</Action>`,
    `<MessageID xmlns="${OCPP15_SOAP_NAMESPACES.WSA}">${xmlText(messageId)}</MessageID>`,
    `<To xmlns="${OCPP15_SOAP_NAMESPACES.WSA}">${xmlText(WSA_ANONYMOUS_ADDRESS)}</To>`,
    `<RelatesTo xmlns="${OCPP15_SOAP_NAMESPACES.WSA}">${xmlText(relatesTo)}</RelatesTo>`,
    "</soap:Header>",
    "<soap:Body>",
    `<${metadata.responseWrapper} xmlns="${actualNamespace}">${payloadXml(payload)}</${metadata.responseWrapper}>`,
    "</soap:Body>",
    "</soap:Envelope>",
  ].join("");
}

export function startFakeCentralSystemService() {
  return startFetchBackedCentralSystemService();
}

export function startFirstResponseDelayedCentralSystemService(delayMs: number) {
  return startFetchBackedCentralSystemService(delayMs);
}

export function detectDialectFromRequest(
  body: string,
): typeof OCPP12_DIALECT | typeof OCPP15_DIALECT | typeof OCPP16_DIALECT {
  // Check the namespace in the request to determine which dialect to use for parsing the response
  if (body.includes(OCPP12_SOAP_NAMESPACES.CS)) {
    return OCPP12_DIALECT;
  }
  if (body.includes(OCPP16_SOAP_NAMESPACES.CS)) {
    return OCPP16_DIALECT;
  }
  return OCPP15_DIALECT;
}

export function startFetchBackedCentralSystemService(firstDelayMs = 0) {
  const received: ReceivedSoapRequest[] = [];
  const originalFetch = globalThis.fetch;
  const url = "http://csms.example/CentralSystemService";
  globalThis.fetch = (async (_input, init) => {
    const body = String(init?.body ?? "");
    const dialect = detectDialectFromRequest(body);
    const parsed = parseSoapEnvelope(body, dialect);
    received.push({
      body,
      contentType: headerValue(
        init?.headers as FetchHeaders | undefined,
        "content-type",
      ),
      parsed,
    });
    if (received.length === 1 && firstDelayMs > 0) {
      await delayWithAbort(firstDelayMs, init?.signal ?? null);
    }

    const responseXml = buildSteVeStyleResponseEnvelope(
      parsed.operation,
      `uuid:conf-${received.length}`,
      parsed.messageId,
      responsePayloadFor(parsed.operation),
      parsed.namespace,
    );
    return new Response(responseXml, {
      headers: {
        "Content-Type": soapContentTypeForOperation(
          parsed.operation,
          "response",
          dialect,
        ),
      },
    });
  }) as typeof fetch;

  return {
    url,
    received,
    stop: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

export type FetchHeaders =
  Headers | [string, string][] | Record<string, string>;

export function headerValue(
  headers: FetchHeaders | undefined,
  name: string,
): string {
  if (!headers) return "";
  if (headers instanceof Headers) return headers.get(name) ?? "";
  const lowerName = name.toLowerCase();
  if (Array.isArray(headers)) {
    const entry = headers.find(([key]) => key.toLowerCase() === lowerName);
    return entry?.[1] ?? "";
  }
  return (
    Object.entries(headers).find(
      ([key]) => key.toLowerCase() === lowerName,
    )?.[1] ?? ""
  );
}

export function delayWithAbort(
  delayMs: number,
  signal: AbortSignal | null,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortError(): DOMException {
  return new DOMException("This operation was aborted", "AbortError");
}

export async function waitForOperationCount(
  received: readonly ReceivedSoapRequest[],
  operation: SoapOperation,
  count: number,
): Promise<ReceivedSoapRequest> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const matches = received.filter(
      (entry) => entry.parsed.operation === operation,
    );
    if (matches.length >= count) return matches[count - 1];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `Timed out waiting for ${operation} #${count}; saw ${received
      .map((entry) => entry.parsed.operation)
      .join(", ")}`,
  );
}

export async function waitUntil(assertion: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (assertion()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for assertion");
}

export function expectSoapRequest(
  request: ReceivedSoapRequest,
  operation: SoapOperation,
  cpId: string,
  callbackUrl: string,
  centralSystemUrl: string,
): void {
  expect(request.contentType).toBe(soapContentTypeForOperation(operation));
  expect(request.parsed).toMatchObject({
    operation,
    kind: "request",
    action: `/${operation}`,
    chargeBoxIdentity: cpId,
    from: callbackUrl,
    replyTo: WSA_ANONYMOUS_ADDRESS,
    to: centralSystemUrl,
  });
  expect(request.body).toContain("<cs:chargeBoxIdentity>" + cpId);
}

export function expectElementOrder(xml: string, elementNames: string[]): void {
  let previousIndex = -1;
  for (const elementName of elementNames) {
    const index = firstElementIndex(xml, elementName);
    expect(index).toBeGreaterThan(previousIndex);
    previousIndex = index;
  }
}

export function firstElementIndex(xml: string, elementName: string): number {
  const indices = [
    `<cs:${elementName}>`,
    `<cs:${elementName} `,
    `<cs:${elementName}/>`,
  ]
    .map((needle) => xml.indexOf(needle))
    .filter((index) => index >= 0);
  expect(indices.length).toBeGreaterThan(0);
  return Math.min(...indices);
}

export function bootNotification(): BootNotification {
  return {
    chargePointVendor: "TestVendor",
    chargePointModel: "TestModel",
    chargePointSerialNumber: "Point-001",
    chargeBoxSerialNumber: "Box-001",
    firmwareVersion: "1.2.3",
    iccid: "",
    imsi: "",
    meterType: "",
    meterSerialNumber: "Meter-001",
  };
}

export function createSoapChargePoint(
  cpId: string,
  centralSystemUrl: string,
  callbackUrl: string,
  requestTimeoutMs?: number,
): ChargePoint {
  const cp = createChargePoint(
    cpId,
    bootNotification(),
    1,
    centralSystemUrl,
    null,
    null,
    null,
    {},
    [],
    "OCPP-1.5",
    {
      centralSystemUrl,
      soapCallbackUrl: callbackUrl,
      soapPath: "/ocpp/soap",
      soapRequestTimeoutMs: requestTimeoutMs,
    },
  );
  cp.events.on("error", () => undefined);
  return cp;
}

export type SoapPostForTest = {
  postSoap(
    operation: SoapOperation,
    payload: SoapPayload,
  ): Promise<ParsedSoapEnvelope>;
};

export function soapPostForTest(handler: OCPPSoapHandler): SoapPostForTest {
  return handler as unknown as SoapPostForTest;
}

export function withFakeFaultFetch(status: number, reason: string): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(buildSoapFaultEnvelope({ reason, code: "Receiver" }), {
      status,
      headers: { "content-type": "application/soap+xml" },
    })) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

export function withFakeRawBodyFetch(status: number, body: string): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(body, {
      status,
      headers: { "content-type": "text/html" },
    })) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}
