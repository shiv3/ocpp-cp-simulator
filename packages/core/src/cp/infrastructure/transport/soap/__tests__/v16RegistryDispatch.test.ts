import { describe, it, expect } from "vitest";
import {
  assertValidInboundRequest,
  coerceAndSchemaForOperation,
  coerceSoapPayloadWithSchema,
  dispatchSoapCallViaV16Registry,
  SoapRequestValidationError,
  transformResponseBefore16,
} from "../v16RegistryDispatch";
import { OCPP15_DIALECT, OCPP16_DIALECT } from "../dialect";
import type { SoapParsedValue } from "../soapEnvelope";
import type { Logger } from "../../../../shared/Logger";
import { withEngine } from "../../../../../test/withEngine";
import type { ChargePoint } from "../../../../domain/charge-point/ChargePoint";
import { StationTopology } from "../../../../domain/topology/StationTopology";

type TestSchema = Record<string, unknown>;

const silentLogger = (): Logger =>
  ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    // GetDiagnostics reads the log buffer to build its upload.
    getLogs: () => [],
  }) as unknown as Logger;

describe("coerceSoapPayloadWithSchema", () => {
  it("coerces string integers to numbers", () => {
    const schema: TestSchema = {
      properties: {
        connectorId: { type: "integer" },
        idTag: { type: "string" },
      },
    };

    const payload = {
      connectorId: "1",
      idTag: "TAG123",
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      connectorId: 1,
      idTag: "TAG123",
    });
  });

  it("coerces string booleans to boolean values", () => {
    const schema = {
      properties: {
        authorized: { type: "boolean" },
      },
    };

    const payload = {
      authorized: "true",
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      authorized: true,
    });
  });

  it("coerces false string to boolean false", () => {
    const schema = {
      properties: {
        flag: { type: "boolean" },
      },
    };

    const payload = {
      flag: "false",
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      flag: false,
    });
  });

  it("wraps single element in array when schema expects array", () => {
    const schema = {
      properties: {
        values: {
          type: "array",
          items: { type: "string" },
        },
      },
    };

    const payload = {
      values: "single_value",
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      values: ["single_value"],
    });
  });

  it("preserves already-array values", () => {
    const schema = {
      properties: {
        values: { type: "array" },
      },
    };

    const payload = {
      values: ["a", "b", "c"],
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      values: ["a", "b", "c"],
    });
  });

  it("recursively coerces nested objects", () => {
    const schema = {
      properties: {
        chargingProfile: {
          type: "object",
          properties: {
            chargingProfileId: { type: "integer" },
            stackLevel: { type: "integer" },
          },
        },
      },
    };

    const payload = {
      chargingProfile: {
        chargingProfileId: "42",
        stackLevel: "1",
      },
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      chargingProfile: {
        chargingProfileId: 42,
        stackLevel: 1,
      },
    });
  });

  it("coerces numeric fields inside arrays of objects (SetChargingProfile periods)", () => {
    const schema = {
      properties: {
        chargingSchedulePeriod: {
          type: "array",
          items: {
            type: "object",
            properties: {
              startPeriod: { type: "integer" },
              limit: { type: "number" },
            },
          },
        },
      },
    };

    // Two periods → real array; each period's numeric fields are strings.
    const payload = {
      chargingSchedulePeriod: [
        { startPeriod: "0", limit: "32.0" },
        { startPeriod: "3600", limit: "16" },
      ],
    };

    expect(
      coerceSoapPayloadWithSchema(payload, schema as Record<string, unknown>),
    ).toEqual({
      chargingSchedulePeriod: [
        { startPeriod: 0, limit: 32.0 },
        { startPeriod: 3600, limit: 16 },
      ],
    });
  });

  it("wraps a single array element AND coerces its nested numbers", () => {
    const schema = {
      properties: {
        chargingSchedulePeriod: {
          type: "array",
          items: {
            type: "object",
            properties: { startPeriod: { type: "integer" } },
          },
        },
      },
    };

    // fast-xml-parser yields a lone object (not an array) for a single element.
    const payload = { chargingSchedulePeriod: { startPeriod: "900" } };

    expect(
      coerceSoapPayloadWithSchema(payload, schema as Record<string, unknown>),
    ).toEqual({
      chargingSchedulePeriod: [{ startPeriod: 900 }],
    });
  });

  it("does not throw or mangle when an object-typed field is null or an array", () => {
    const schema = {
      properties: {
        chargingProfile: {
          type: "object",
          properties: { chargingProfileId: { type: "integer" } },
        },
      },
    };

    expect(
      coerceSoapPayloadWithSchema(
        { chargingProfile: null },
        schema as Record<string, unknown>,
      ),
    ).toEqual({ chargingProfile: null });

    // An array must not be walked as an index-keyed record ({0: ...}).
    expect(
      coerceSoapPayloadWithSchema(
        { chargingProfile: ["x"] },
        schema as Record<string, unknown>,
      ),
    ).toEqual({ chargingProfile: ["x"] });
  });

  it("passes through unknown keys untouched", () => {
    const schema = {
      properties: {
        knownKey: { type: "string" },
      },
    };

    const payload = {
      knownKey: "value",
      unknownKey: "should_pass_through",
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      knownKey: "value",
      unknownKey: "should_pass_through",
    });
  });

  it("handles number types", () => {
    const schema = {
      properties: {
        price: { type: "number" },
      },
    };

    const payload = {
      price: "99.99",
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      price: 99.99,
    });
  });

  it("returns payload as-is when schema is missing", () => {
    const payload = {
      connectorId: "1",
      idTag: "TAG123",
    };

    const result = coerceSoapPayloadWithSchema(payload, undefined);
    expect(result).toEqual(payload);
  });

  it("returns payload as-is when schema.properties is missing", () => {
    const schema = {};
    const payload = {
      connectorId: "1",
      idTag: "TAG123",
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual(payload);
  });

  it("complex scenario: RemoteStartTransaction-like payload", () => {
    const schema = {
      properties: {
        connectorId: { type: "integer" },
        idTag: { type: "string" },
        chargingProfile: {
          type: "object",
          properties: {
            chargingProfileId: { type: "integer" },
            stackLevel: { type: "integer" },
            chargingProfilePurpose: { type: "string" },
            chargingProfileKind: { type: "string" },
          },
        },
      },
    };

    const payload = {
      connectorId: "1",
      idTag: "TAG123",
      chargingProfile: {
        chargingProfileId: "42",
        stackLevel: "0",
        chargingProfilePurpose: "TxProfile",
        chargingProfileKind: "Absolute",
      },
    };

    const result = coerceSoapPayloadWithSchema(
      payload,
      schema as Record<string, unknown>,
    );
    expect(result).toEqual({
      connectorId: 1,
      idTag: "TAG123",
      chargingProfile: {
        chargingProfileId: 42,
        stackLevel: 0,
        chargingProfilePurpose: "TxProfile",
        chargingProfileKind: "Absolute",
      },
    });
  });
});

describe("transformResponseBefore16", () => {
  it("transforms UnlockConnector Unlocked to Accepted", () => {
    const response = { status: "Unlocked" };
    const result = transformResponseBefore16("UnlockConnector", response);
    expect(result).toEqual({ status: "Accepted" });
  });

  it("transforms UnlockConnector UnlockFailed to Rejected", () => {
    const response = { status: "UnlockFailed" };
    const result = transformResponseBefore16("UnlockConnector", response);
    expect(result).toEqual({ status: "Rejected" });
  });

  it("transforms UnlockConnector NotSupported to Rejected", () => {
    const response = { status: "NotSupported" };
    const result = transformResponseBefore16("UnlockConnector", response);
    expect(result).toEqual({ status: "Rejected" });
  });

  it("transforms ChangeConfiguration RebootRequired to Accepted", () => {
    const response = { status: "RebootRequired" };
    const result = transformResponseBefore16("ChangeConfiguration", response);
    expect(result).toEqual({ status: "Accepted" });
  });

  it("leaves ChangeConfiguration NotSupported unchanged", () => {
    const response = { status: "NotSupported" };
    const result = transformResponseBefore16("ChangeConfiguration", response);
    expect(result).toEqual({ status: "NotSupported" });
  });

  it("leaves ChangeAvailability Scheduled unchanged", () => {
    const response = { status: "Scheduled" };
    const result = transformResponseBefore16("ChangeAvailability", response);
    expect(result).toEqual({ status: "Scheduled" });
  });

  it("leaves Reset Accepted unchanged", () => {
    const response = { status: "Accepted" };
    const result = transformResponseBefore16("Reset", response);
    expect(result).toEqual({ status: "Accepted" });
  });

  it("leaves ClearCache Accepted unchanged", () => {
    const response = { status: "Accepted" };
    const result = transformResponseBefore16("ClearCache", response);
    expect(result).toEqual({ status: "Accepted" });
  });

  it("leaves non-transformed UnlockConnector Accepted unchanged", () => {
    const response = { status: "Accepted" };
    const result = transformResponseBefore16("UnlockConnector", response);
    expect(result).toEqual({ status: "Accepted" });
  });

  it("leaves non-transformed UnlockConnector Rejected unchanged", () => {
    const response = { status: "Rejected" };
    const result = transformResponseBefore16("UnlockConnector", response);
    expect(result).toEqual({ status: "Rejected" });
  });

  it("transforms ChangeConfiguration Accepted and preserves other fields", () => {
    const response = { status: "RebootRequired", configKey: "testKey" };
    const result = transformResponseBefore16("ChangeConfiguration", response);
    expect(result).toEqual({
      status: "Accepted",
      configKey: "testKey",
    });
  });

  it("transforms UnlockConnector UnlockFailed and preserves other fields", () => {
    const response = { status: "UnlockFailed", extra: "field" };
    const result = transformResponseBefore16("UnlockConnector", response);
    expect(result).toEqual({
      status: "Rejected",
      extra: "field",
    });
  });
});

describe("dispatchSoapCallViaV16Registry", () => {
  it("unwraps a HandlerOutcome instead of serializing the wrapper", async () => {
    const sent: (number | undefined)[] = [];
    const chargePoint = {
      runTriggered: <T>(fn: () => T): T => fn(),
      getConnector: () => ({}),
      sendCurrentStatusNotification: (connectorId?: number) =>
        sent.push(connectorId),
    } as unknown as ChargePoint;

    const response = await dispatchSoapCallViaV16Registry({
      operation: "TriggerMessage",
      payload: { requestedMessage: "StatusNotification", connectorId: "1" },
      chargePoint,
      logger: silentLogger(),
      dialect: OCPP16_DIALECT,
    });

    // The 1.6 handlers are shared with the JSON transport and may wrap their
    // response in a HandlerOutcome; SOAP must reply with the bare payload.
    expect(response.payload).toEqual({ status: "Accepted" });
    expect(response.payload).not.toHaveProperty("kind");
    expect(response.payload).not.toHaveProperty("afterResponseSettled");

    // …and hand the deferred follow-up back to the server, which runs it
    // once the reply is decided (#396).
    await new Promise((resolve) => queueMicrotask(() => resolve(null)));
    expect(sent).toEqual([]);
    response.afterResponse?.();
    await new Promise((resolve) => queueMicrotask(() => resolve(null)));
    expect(sent).toEqual([1]);
  });

  it("returns a bare-payload handler's response untouched", async () => {
    const response = await dispatchSoapCallViaV16Registry({
      operation: "ClearCache",
      payload: {},
      // #452: ClearCache now clears the charge point's cache.
      chargePoint: {
        clearAuthorizationCache: () => true,
      } as unknown as ChargePoint,
      logger: silentLogger(),
      dialect: OCPP16_DIALECT,
    });

    expect(response).toEqual({ payload: { status: "Accepted" } });
  });
});

/**
 * #285 — an inbound request missing a mandatory element must not come back
 * with a verdict.
 *
 * The measured behaviour before this: six of these seven answered `200` with
 * a plausible OCPP status (`Rejected`, `NotSupported`, `VersionMismatch`,
 * even `Accepted` with a full payload) and the seventh crashed with a
 * TypeError naming an implementation variable. For a tool whose job is to
 * judge a CSMS, the first is the dangerous one: a malformed request came back
 * with a well-formed verdict, so the CSMS's defect was masked rather than
 * merely undetected.
 */
describe("inbound request validation (#285)", () => {
  const chargePoint = {
    sendCurrentStatusNotification: () => {},
    sendDiagnosticsStatusNotification: () => {},
    getConfiguration: () => [],
    setConfiguration: () => "Accepted",
    // GetDiagnostics reads the opt-in bundle switch (#925).
    configuration: {
      getBoolean: () => undefined,
      smartChargingSupported: () => false,
    },
    connectors: new Map(),
    getConnector: () => undefined,
    topology: StationTopology.identity(1),
    status: "Available",
  } as unknown as ChargePoint;
  // The default behaviors live in the charger engine.
  withEngine(chargePoint);

  // The table from the issue, one mandatory element removed per request.
  const cases: Array<[string, Record<string, SoapParsedValue>, string]> = [
    ["SetChargingProfile", { connectorId: "1" }, "csChargingProfiles"],
    ["GetCompositeSchedule", { connectorId: "1" }, "duration"],
    ["ReserveNow", { connectorId: "1" }, "expiryDate"],
    ["ChangeConfiguration", { key: "HeartbeatInterval" }, "value"],
    ["RemoteStartTransaction", { connectorId: "1" }, "idTag"],
    ["SendLocalList", { listVersion: "1" }, "updateType"],
    ["UnlockConnector", {}, "connectorId"],
  ];

  for (const [operation, payload, missing] of cases) {
    it(`refuses ${operation} without ${missing}, naming the element`, async () => {
      const attempt = dispatchSoapCallViaV16Registry({
        operation: operation as never,
        payload,
        chargePoint,
        logger: silentLogger(),
        dialect: OCPP16_DIALECT,
      });

      await expect(attempt).rejects.toBeInstanceOf(SoapRequestValidationError);
      await expect(attempt).rejects.toThrow(missing);
      // The name of the operation, not of a variable inside the handler.
      await expect(attempt).rejects.toThrow(operation);
    });
  }

  // Reset never reaches the dispatcher -- OCPPSoapServer answers it from a
  // legacy registry first -- so the rule is exported and applied there too.
  // A check that covered every operation except the one that reboots the
  // station would be the wrong one to have.
  it("covers Reset, which takes the legacy path", () => {
    const { coerced, action } = coerceAndSchemaForOperation(
      "Reset" as never,
      { type: "Hard", bogus: "x" } as never,
    );

    expect(() =>
      assertValidInboundRequest("Reset", coerced, action, OCPP16_DIALECT),
    ).toThrow(SoapRequestValidationError);
    expect(() =>
      assertValidInboundRequest("Reset", coerced, action, OCPP15_DIALECT),
    ).not.toThrow();
  });

  it("accepts a valid Reset", () => {
    const { coerced, action } = coerceAndSchemaForOperation(
      "Reset" as never,
      {
        type: "Hard",
      } as never,
    );

    expect(() =>
      assertValidInboundRequest("Reset", coerced, action, OCPP16_DIALECT),
    ).not.toThrow();
  });

  // AJV checks `multipleOf` exactly, and OCPP 1.6 puts `multipleOf: 0.1` on
  // charging limits -- 0.3 / 0.1 is 2.9999999999999996 in binary floating
  // point. Warning about that was harmless; faulting on it would reject legal
  // smart-charging requests, so the validator carries a tolerance.
  it("accepts the decimal charging limits OCPP allows", async () => {
    const profile = (limit: number) => ({
      chargingProfileId: 1,
      stackLevel: 0,
      chargingProfilePurpose: "TxProfile",
      chargingProfileKind: "Absolute",
      chargingSchedule: {
        chargingRateUnit: "A",
        chargingSchedulePeriod: [{ startPeriod: 0, limit }],
      },
    });

    for (const limit of [0.1, 0.3, 6.6, 16]) {
      const response = await dispatchSoapCallViaV16Registry({
        operation: "RemoteStartTransaction" as never,
        payload: {
          connectorId: "1",
          idTag: "TAG123",
          chargingProfile: profile(limit),
        } as never,
        chargePoint,
        logger: silentLogger(),
        dialect: OCPP16_DIALECT,
      });
      expect(response.payload).toHaveProperty("status");
    }
  });

  it("still refuses a limit that is genuinely not a multiple of 0.1", async () => {
    const attempt = dispatchSoapCallViaV16Registry({
      operation: "RemoteStartTransaction" as never,
      payload: {
        connectorId: "1",
        idTag: "TAG123",
        chargingProfile: {
          chargingProfileId: 1,
          stackLevel: 0,
          chargingProfilePurpose: "TxProfile",
          chargingProfileKind: "Absolute",
          chargingSchedule: {
            chargingRateUnit: "A",
            chargingSchedulePeriod: [{ startPeriod: 0, limit: 0.05 }],
          },
        },
      } as never,
      chargePoint,
      logger: silentLogger(),
      dialect: OCPP16_DIALECT,
    });

    await expect(attempt).rejects.toThrow(
      "/limit is not a multiple of the schema's step",
    );
  });

  // Coercion runs before validation, and `Number("")` is 0 while
  // `Number("1e2")` is 100 -- so it used to manufacture a schema-valid number
  // out of XML that carried none, and an empty <duration/> was answered.
  it.each([
    ["an empty element", ""],
    ["exponent notation", "1e2"],
    ["a word", "soon"],
  ])("refuses %s where an integer is required", async (_label, duration) => {
    const attempt = dispatchSoapCallViaV16Registry({
      operation: "GetCompositeSchedule" as never,
      payload: { connectorId: "1", duration } as never,
      chargePoint,
      logger: silentLogger(),
      dialect: OCPP16_DIALECT,
    });

    await expect(attempt).rejects.toThrow("/duration has the wrong type");
  });

  // The shared validator leaves formats unchecked, which is right for a
  // warning and wrong for a gate that refuses: expiryDate "not-a-date" would
  // otherwise reach the handler and get a normal answer.
  it("refuses a malformed date-time, and accepts a real one", async () => {
    const reserve = (expiryDate: string) =>
      dispatchSoapCallViaV16Registry({
        operation: "ReserveNow" as never,
        payload: {
          connectorId: "1",
          expiryDate,
          idTag: "TAG123",
          reservationId: "1",
        } as never,
        chargePoint,
        logger: silentLogger(),
        dialect: OCPP16_DIALECT,
      });

    await expect(reserve("not-a-date")).rejects.toThrow(
      "/expiryDate has an invalid format",
    );
    await expect(reserve("2026-01-01T00:00:00Z")).resolves.toHaveProperty(
      "payload.status",
    );
  });

  it("refuses a malformed uri, and accepts a real one", async () => {
    const getDiagnostics = (location: string) =>
      dispatchSoapCallViaV16Registry({
        operation: "GetDiagnostics" as never,
        payload: { location } as never,
        chargePoint,
        logger: silentLogger(),
        dialect: OCPP16_DIALECT,
      });

    await expect(getDiagnostics("not a uri")).rejects.toThrow(
      "/location has an invalid format",
    );
    await expect(getDiagnostics("ftp://host/dir")).resolves.toBeDefined();
  });

  it("accepts a complete request unchanged", async () => {
    const response = await dispatchSoapCallViaV16Registry({
      operation: "RemoteStartTransaction" as never,
      payload: { connectorId: "1", idTag: "TAG123" },
      chargePoint,
      logger: silentLogger(),
      dialect: OCPP16_DIALECT,
    });

    expect(response.payload).toHaveProperty("status");
  });

  it("leaves the 1.5 dialect alone, which has no schemas of its own", async () => {
    // Validating a 1.2/1.5 request against a 1.6 schema would reject requests
    // that are correct for their own version, so the check is 1.6-S only.
    const response = await dispatchSoapCallViaV16Registry({
      operation: "RemoteStartTransaction" as never,
      payload: { connectorId: "1" },
      chargePoint,
      logger: silentLogger(),
      dialect: OCPP15_DIALECT,
    });

    expect(response.payload).toHaveProperty("status");
  });
});
