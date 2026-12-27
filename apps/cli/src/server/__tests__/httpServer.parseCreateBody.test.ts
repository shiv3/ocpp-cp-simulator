import { describe, expect, it } from "vitest";

import { parseCreateBody } from "../httpServer";

function createBody(ocppVersion: string) {
  const body: {
    cpId: string;
    wsUrl: string;
    ocppVersion: string;
    soapCallbackUrl?: string;
  } = {
    cpId: "CP-1",
    wsUrl: "ws://127.0.0.1:9000/ocpp",
    ocppVersion,
  };
  if (
    ocppVersion === "OCPP-1.2" ||
    ocppVersion === "OCPP-1.5" ||
    ocppVersion === "OCPP-1.6S"
  ) {
    body.soapCallbackUrl =
      "http://127.0.0.1:9700/ocpp/soap/CP-1/ChargePointService";
  }
  return body;
}

describe("parseCreateBody ocppVersion", () => {
  it.each([
    "OCPP-1.2",
    "OCPP-1.5",
    "OCPP-1.6J",
    "OCPP-1.6S",
    "OCPP-2.0.1",
    "OCPP-2.1",
  ])("accepts %s", (ocppVersion) => {
    expect(parseCreateBody(createBody(ocppVersion)).ocppVersion).toBe(
      ocppVersion,
    );
  });

  it("rejects unsupported versions", () => {
    expect(() => parseCreateBody(createBody("OCPP-1.3"))).toThrow(
      "ocppVersion must be a supported OCPP version",
    );
  });

  it("accepts SOAP fields for OCPP-1.5", () => {
    expect(
      parseCreateBody({
        ...createBody("OCPP-1.5"),
        wsUrl: "http://127.0.0.1:8180/steve/services/CentralSystemService",
        soapCallbackUrl:
          "http://127.0.0.1:9700/ocpp/soap/CP-1/ChargePointService",
        soapPath: "/ocpp/soap",
      }),
    ).toMatchObject({
      centralSystemUrl:
        "http://127.0.0.1:8180/steve/services/CentralSystemService",
      soapCallbackUrl:
        "http://127.0.0.1:9700/ocpp/soap/CP-1/ChargePointService",
      soapPath: "/ocpp/soap",
    });
  });

  it("rejects OCPP-1.5 without a SOAP callback URL", () => {
    expect(() =>
      parseCreateBody({
        cpId: "CP-1",
        wsUrl: "http://127.0.0.1:8180/steve/services/CentralSystemService",
        ocppVersion: "OCPP-1.5",
      }),
    ).toThrow("soapCallbackUrl is required for OCPP SOAP versions");
  });

  it("rejects OCPP-1.2 without a SOAP callback URL", () => {
    expect(() =>
      parseCreateBody({
        cpId: "CP-1",
        wsUrl: "http://127.0.0.1:8180/steve/services/CentralSystemService",
        ocppVersion: "OCPP-1.2",
      }),
    ).toThrow("soapCallbackUrl is required for OCPP SOAP versions");
  });

  it("accepts a SOAP version without a callback URL when the daemon can derive one (#183)", () => {
    const init = parseCreateBody(
      {
        cpId: "CP-1",
        wsUrl: "http://127.0.0.1:8180/steve/services/CentralSystemService",
        ocppVersion: "OCPP-1.6S",
      },
      { soapCallbackUrlDerivable: true },
    );
    expect(init.ocppVersion).toBe("OCPP-1.6S");
    expect(init.soapCallbackUrl).toBeUndefined();
  });

  it("rejects OCPP-1.6S without a SOAP callback URL", () => {
    expect(() =>
      parseCreateBody({
        cpId: "CP-1",
        wsUrl: "http://127.0.0.1:8180/steve/services/CentralSystemService",
        ocppVersion: "OCPP-1.6S",
      }),
    ).toThrow("soapCallbackUrl is required for OCPP SOAP versions");
  });
});

describe("parseCreateBody labels (#446)", () => {
  const body = { cpId: "CP-1", wsUrl: "ws://127.0.0.1:9000/ocpp" };

  it("leaves labels absent when the body has none, so an update keeps them", () => {
    expect("labels" in parseCreateBody(body)).toBe(false);
  });

  it("passes a valid map through, the empty one included", () => {
    expect(parseCreateBody({ ...body, labels: { site: "s1" } }).labels).toEqual(
      { site: "s1" },
    );
    expect(parseCreateBody({ ...body, labels: {} }).labels).toEqual({});
  });

  it("refuses an invalid map rather than dropping it", () => {
    expect(() =>
      parseCreateBody({ ...body, labels: { "bad key": "x" } }),
    ).toThrow(/labels/);
    expect(() => parseCreateBody({ ...body, labels: ["site"] })).toThrow(
      /labels/,
    );
  });
});

// Moved from apps/web/src/data/local/LocalChargePointService.security.test.ts: it only
// exercises the daemon-side parser, which the web package may not import.
describe("parseCreateBody TLS profile options", () => {
  it("leaves the CLI/server create parser able to accept TLS profile options", () => {
    expect(
      parseCreateBody({
        cpId: "CP-SERVER",
        wsUrl: "ws://localhost:9000/ocpp/",
        securityProfile: 3,
        authorizationKey: "AABB",
        cpoName: "Example CPO",
        tlsCaPath: "/etc/ocpp/ca.pem",
        tlsCertPath: "/etc/ocpp/client.pem",
        tlsKeyPath: "/etc/ocpp/client-key.pem",
        tls: {
          ca: "CA PEM",
          cert: "CERT PEM",
          key: "KEY PEM",
          serverName: "localhost",
        },
      }),
    ).toMatchObject({
      cpId: "CP-SERVER",
      securityProfile: 3,
      authorizationKey: "AABB",
      cpoName: "Example CPO",
      tlsCaPath: "/etc/ocpp/ca.pem",
      tlsCertPath: "/etc/ocpp/client.pem",
      tlsKeyPath: "/etc/ocpp/client-key.pem",
      tls: {
        ca: "CA PEM",
        cert: "CERT PEM",
        key: "KEY PEM",
        serverName: "localhost",
      },
    });
  });
});

// Moved from apps/web/src/data/local/LocalChargePointService.txUpdatedMeterValues.test.ts
// for the same reason.
describe("parseCreateBody txUpdatedMeterValues (#347)", () => {
  const base = { cpId: "CP", wsUrl: "ws://localhost:9000/ocpp/" };

  it("keeps true and an explicit false, and omits it when absent", () => {
    expect(
      parseCreateBody({ ...base, txUpdatedMeterValues: true })
        .txUpdatedMeterValues,
    ).toBe(true);
    expect(
      parseCreateBody({ ...base, txUpdatedMeterValues: false })
        .txUpdatedMeterValues,
    ).toBe(false);
    expect("txUpdatedMeterValues" in parseCreateBody(base)).toBe(false);
  });
});

describe("parseCreateBody bootNotification", () => {
  const base = { cpId: "CP-1", wsUrl: "ws://127.0.0.1:9000/ocpp" };

  it("reads the flat keys", () => {
    const parsed = parseCreateBody({
      ...base,
      bootNotification: { firmwareVersion: "2.0.0", iccid: "89" },
    });
    expect(parsed.bootNotification).toEqual({
      firmwareVersion: "2.0.0",
      iccid: "89",
    });
  });

  it("reads the 2.x shape: chargingStation with its modem", () => {
    const parsed = parseCreateBody({
      ...base,
      ocppVersion: "OCPP-2.0.1",
      bootNotification: {
        chargingStation: {
          firmwareVersion: "3.1.4",
          serialNumber: "SN-9",
          modem: { iccid: "890", imsi: "440" },
        },
      },
    });
    expect(parsed.bootNotification).toEqual({
      firmwareVersion: "3.1.4",
      chargePointSerialNumber: "SN-9",
      iccid: "890",
      imsi: "440",
    });
  });

  it("a flat key wins over the same field of the 2.x shape", () => {
    const parsed = parseCreateBody({
      ...base,
      bootNotification: {
        firmwareVersion: "flat",
        chargingStation: { firmwareVersion: "nested" },
      },
    });
    expect(parsed.bootNotification).toEqual({ firmwareVersion: "flat" });
  });
});
