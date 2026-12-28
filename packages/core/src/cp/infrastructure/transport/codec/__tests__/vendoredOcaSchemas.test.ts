import { describe, expect, it } from "vitest";
import { payloadViolation } from "../../../../shared/ocppPayloads";
import type {
  OcppSchemaVersion,
  PayloadDirection,
} from "../../../../shared/ocppPayloads";

/**
 * #1064 — the vendored schemas are the OCA originals, not the patched copies
 * mobilityhouse/ocpp redistributes. These cases pin the OCA releases where
 * they differ from those copies, so a refresh from a patched or older source
 * shows up here rather than on the wire. The validators are the SDK's, over
 * its copy of the same files (open-ocpp-stack/ocpp-ts#111, lot 4), so the
 * cases pin that copy too.
 *
 * It lives here rather than under `packages/ocpp/src/`, which the schema
 * generator rewrites.
 */
const errors = (
  version: OcppSchemaVersion,
  action: string,
  direction: PayloadDirection,
  payload: unknown,
): string[] =>
  payloadViolation(version, action, direction, payload)?.issues.map(
    (issue) => issue.message,
  ) ?? [];

const meterValues = (sampledValue: object[]) => ({
  connectorId: 1,
  meterValue: [{ timestamp: "2026-01-01T00:00:00Z", sampledValue }],
});

describe("vendored OCA schemas (#1064)", () => {
  it("OCPP 1.6 MeterValues has no Hertz unit (1.6 has no UnitOfMeasure for frequency)", () => {
    const payload = meterValues([
      { value: "50", measurand: "Frequency", unit: "Hertz" },
    ]);
    expect(errors("1.6", "MeterValues", "request", payload)).not.toEqual([]);
  });

  it("OCPP 1.6 MeterValues accepts a Frequency sample without a unit", () => {
    const payload = meterValues([{ value: "50", measurand: "Frequency" }]);
    expect(errors("1.6", "MeterValues", "request", payload)).toEqual([]);
  });

  // OCA's 2025-04 StopTransaction.json adds `Celsius` beside the `Celcius`
  // typo; the 2019-12 file had only the typo.
  it("OCPP 1.6 StopTransaction accepts both temperature spellings (OCA 2025-04)", () => {
    const stop = (unit: string) => ({
      meterStop: 0,
      timestamp: "2026-01-01T00:00:00Z",
      transactionId: 1,
      transactionData: [
        {
          timestamp: "2026-01-01T00:00:00Z",
          sampledValue: [{ value: "21", measurand: "Temperature", unit }],
        },
      ],
    });
    const check = (unit: string) =>
      errors("1.6", "StopTransaction", "request", stop(unit));
    expect(check("Celcius")).toEqual([]);
    expect(check("Celsius")).toEqual([]);
  });

  it("OCPP 2.0.1 Get15118EVCertificateResponse caps exiResponse at 5600", () => {
    const response = (length: number) => ({
      status: "Accepted",
      exiResponse: "A".repeat(length),
    });
    const check = (length: number) =>
      errors("2.0.1", "Get15118EVCertificate", "response", response(length));
    expect(check(5600)).toEqual([]);
    expect(check(5601)).not.toEqual([]);
  });
});
