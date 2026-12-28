import { describe, expect, it } from "vitest";
import { dialect as v15 } from "@open-ocpp-stack/ocpp-ts-soap/v15";
import { dialect as v16 } from "@open-ocpp-stack/ocpp-ts-soap/v16";
import { encodeRequest, toWirePayload } from "../sdkSoapCodec";

// Review of #1748 (after #1817): a member the payload owns is never dropped
// because a plain object inherits a property of that name, so a malformed
// payload reaches the SDK as it is, to be refused there.
const csms16 = v16.services.csms;
const request = (payload: unknown) =>
  encodeRequest({
    dialect: v16,
    service: "csms",
    operation: "Heartbeat",
    chargeBoxIdentity: "CP-1",
    payload,
    messageId: "urn:uuid:1",
    from: "http://cp.test",
    to: "http://csms.test",
  });

describe("toWirePayload", () => {
  it.each(["constructor", "toString", "hasOwnProperty", "__proto__"])(
    "keeps an own %s member for the SDK to refuse",
    (key) => {
      const payload = JSON.parse(`{"${key}":"x"}`) as Record<string, unknown>;
      const wire = toWirePayload(payload, "HeartbeatRequest", csms16);

      expect(Object.keys(wire as object)).toEqual([key]);
      expect(Object.getOwnPropertyDescriptor(wire, key)?.value).toBe("x");
      expect(Object.getPrototypeOf(wire)).toBe(Object.prototype);
      expect(() => request(payload)).toThrow(/not encoded/);
    },
  );

  it("still writes an empty Heartbeat", () => {
    expect(toWirePayload({}, "HeartbeatRequest", csms16)).toEqual({});
    expect(() => request({})).not.toThrow();
  });

  it("refuses a payload that gives both an attribute's legacy and canonical names", () => {
    const service = v15.services.csms;
    expect(
      toWirePayload(
        { "#text": "1", "@_unit": "Wh" },
        "MeterValue/value",
        service,
      ),
    ).toEqual({ value: "1", unit: "Wh" });
    expect(() =>
      toWirePayload(
        { "#text": "1", "@_unit": "Wh", unit: "kWh" },
        "MeterValue/value",
        service,
      ),
    ).toThrow('both "@_unit" and "unit"');
    expect(() =>
      toWirePayload({ "#text": "1", value: "2" }, "MeterValue/value", service),
    ).toThrow('both "#text" and "value"');
  });
});
