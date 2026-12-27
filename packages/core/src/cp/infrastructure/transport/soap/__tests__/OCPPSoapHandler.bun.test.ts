import { describe, expect, it, spyOn } from "bun:test";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import type { BootNotificationResult } from "../../../../domain/charge-point/ChargePointEvents";
import type { BootNotification } from "../../../../domain/types/OcppTypes";
import { OCPPStatus } from "../../../../domain/types/OcppTypes";
import { SoapFaultError } from "../soapEnvelope";
import { OCPPSoapHandler } from "../OCPPSoapHandler";
import { Logger } from "../../../../shared/Logger";
import {
  withGlobalFetch,
  startFakeCentralSystemService,
  startFirstResponseDelayedCentralSystemService,
  waitForOperationCount,
  waitUntil,
  expectSoapRequest,
  expectElementOrder,
  createSoapChargePoint,
  soapPostForTest,
  withFakeFaultFetch,
  withFakeRawBodyFetch,
} from "./soapHandlerKit";

describe("OCPPSoapHandler CP-to-CSMS client", () => {
  // #537: SOAP has no security extension, so there is nothing to drop.
  it("only logs a SecurityEventNotification and answers success", async () => {
    const callbackUrl =
      "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-SECURITY-EVENT/ChargePointService";
    const cp = createSoapChargePoint(
      "CP-SOAP-SECURITY-EVENT",
      "http://127.0.0.1:65534/never",
      callbackUrl,
    );
    const logger = new Logger();
    const warn = spyOn(logger, "warn");
    const handler = new OCPPSoapHandler(cp, logger, {
      centralSystemUrl: "http://127.0.0.1:65534/never",
      soapCallbackUrl: callbackUrl,
    });

    await expect(
      handler.publish({ kind: "securityEvent", type: "SettingSystemTime" }),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("no security extension");
  });

  it("posts OCPP 1.5 SOAP Boot, Heartbeat, Status, transaction, and MeterValues requests", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP/ChargePointService";
      const bootNotification: BootNotification = {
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
      const cp = createChargePoint(
        cpId,
        bootNotification,
        1,
        csms.url,
        null,
        null,
        null,
        {},
        [],
        "OCPP-1.5",
        {
          centralSystemUrl: csms.url,
          soapCallbackUrl: callbackUrl,
          soapPath: "/ocpp/soap",
        },
      );
      cp.events.on("error", () => undefined);
      const bootResults: BootNotificationResult[] = [];
      cp.events.on("bootNotificationResult", (result) => {
        bootResults.push(result);
      });

      try {
        cp.connect();

        const boot = await waitForOperationCount(
          csms.received,
          "BootNotification",
          1,
        );
        expectSoapRequest(
          boot,
          "BootNotification",
          cpId,
          callbackUrl,
          csms.url,
        );
        expect(boot.parsed.payload).toMatchObject({
          chargePointVendor: "TestVendor",
          chargePointModel: "TestModel",
        });

        await waitForOperationCount(csms.received, "StatusNotification", 2);
        await waitUntil(() => cp.status === OCPPStatus.Available);
        // #395: the SOAP response path reaches the same boot funnel as the
        // WebSocket ones. OCPP 1.5 names the interval `heartbeatInterval`.
        expect(bootResults).toEqual([
          {
            status: "Accepted",
            interval: 0,
            currentTime: "2026-06-30T00:00:00Z",
          },
        ]);

        cp.sendHeartbeat();
        const heartbeat = await waitForOperationCount(
          csms.received,
          "Heartbeat",
          1,
        );
        expectSoapRequest(heartbeat, "Heartbeat", cpId, callbackUrl, csms.url);

        cp.authorize("TAG-DEMO");
        const authorize = await waitForOperationCount(
          csms.received,
          "Authorize",
          1,
        );
        expectSoapRequest(authorize, "Authorize", cpId, callbackUrl, csms.url);
        expect(authorize.parsed.payload).toMatchObject({ idTag: "TAG-DEMO" });

        cp.updateConnectorStatus(1, OCPPStatus.Preparing);
        const status = await waitForOperationCount(
          csms.received,
          "StatusNotification",
          3,
        );
        expectSoapRequest(
          status,
          "StatusNotification",
          cpId,
          callbackUrl,
          csms.url,
        );
        expect(status.parsed.payload).toMatchObject({
          connectorId: 1,
          status: "Occupied",
          errorCode: "NoError",
        });
        expect(status.body).toContain("<o:status>Occupied</o:status>");
        expectElementOrder(status.body, ["connectorId", "status", "errorCode"]);

        cp.startTransaction("TAG-DEMO", 1);
        const start = await waitForOperationCount(
          csms.received,
          "StartTransaction",
          1,
        );
        expectSoapRequest(
          start,
          "StartTransaction",
          cpId,
          callbackUrl,
          csms.url,
        );
        expect(start.parsed.payload).toMatchObject({
          connectorId: 1,
          idTag: "TAG-DEMO",
          meterStart: 0,
        });
        expectElementOrder(start.body, [
          "connectorId",
          "idTag",
          "timestamp",
          "meterStart",
        ]);
        await waitUntil(() => cp.getConnector(1)?.transaction?.id === 101);

        cp.setMeterValue(1, 1234);
        cp.sendMeterValue(1);
        const meterValues = await waitForOperationCount(
          csms.received,
          "MeterValues",
          1,
        );
        expectSoapRequest(
          meterValues,
          "MeterValues",
          cpId,
          callbackUrl,
          csms.url,
        );
        expect(meterValues.parsed.payload).toMatchObject({
          connectorId: 1,
          transactionId: 101,
        });
        expectElementOrder(meterValues.body, [
          "connectorId",
          "transactionId",
          "values",
        ]);
        expect(meterValues.parsed.payload).not.toHaveProperty("meterValue");
        expect(meterValues.body).toContain("<o:values>");
        expect(meterValues.body).toContain(
          '<o:value context="Sample.Periodic" measurand="Energy.Active.Import.Register" unit="Wh">1234</o:value>',
        );
        expect(meterValues.body).toContain(
          '<o:value context="Sample.Periodic" measurand="Power.Active.Import" unit="W">',
        );

        cp.stopTransaction(1, "Remote");
        const stop = await waitForOperationCount(
          csms.received,
          "StopTransaction",
          1,
        );
        expectSoapRequest(stop, "StopTransaction", cpId, callbackUrl, csms.url);
        expect(stop.parsed.payload).toMatchObject({
          transactionId: 101,
          idTag: "TAG-DEMO",
        });
        expectElementOrder(stop.body, [
          "transactionId",
          "idTag",
          "timestamp",
          "meterStop",
        ]);
        expect(stop.parsed.payload).not.toHaveProperty("reason");
      } finally {
        cp.disconnect();
        csms.stop();
      }
    });
  });

  it("maps OCPP 1.6 status values to OCPP 1.5 SOAP ChargePointStatus values", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-STATUS-MAP";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-STATUS-MAP/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
      });
      handler.setBootStatus({ status: "Accepted" });

      const cases: [OCPPStatus, string][] = [
        [OCPPStatus.Available, "Available"],
        [OCPPStatus.Preparing, "Occupied"],
        [OCPPStatus.Charging, "Occupied"],
        [OCPPStatus.SuspendedEV, "Occupied"],
        [OCPPStatus.SuspendedEVSE, "Occupied"],
        [OCPPStatus.Finishing, "Occupied"],
        [OCPPStatus.Faulted, "Faulted"],
        [OCPPStatus.Unavailable, "Unavailable"],
        [OCPPStatus.Reserved, "Reserved"],
      ];

      try {
        cases.forEach(([status]) =>
          handler.publish({
            kind: "connectorStatus",
            connectorId: 1,
            status: status,
          }),
        );

        for (const [index, [, expected]] of cases.entries()) {
          const request = await waitForOperationCount(
            csms.received,
            "StatusNotification",
            index + 1,
          );
          expect(request.parsed.payload).toMatchObject({
            connectorId: 1,
            status: expected,
            errorCode: "NoError",
          });
          expect(request.body).toContain(`<o:status>${expected}</o:status>`);
          expectElementOrder(request.body, [
            "connectorId",
            "status",
            "errorCode",
          ]);
        }
      } finally {
        csms.stop();
      }
    });
  });

  it("maps OCPP 1.6-only StatusNotification error codes to OCPP 1.5 SOAP values", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-ERROR-MAP";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-ERROR-MAP/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
      });
      handler.setBootStatus({ status: "Accepted" });

      const cases = [
        ["EVCommunicationError", "Mode3Error"],
        ["InternalError", "OtherError"],
        ["LocalListConflict", "OtherError"],
        ["OverVoltage", "OtherError"],
      ] as const;

      try {
        cases.forEach(([errorCode]) =>
          handler.publish({
            kind: "connectorStatus",
            connectorId: 1,
            status: OCPPStatus.Faulted,
            details: {
              errorCode,
            },
          }),
        );

        for (const [index, [, expected]] of cases.entries()) {
          const request = await waitForOperationCount(
            csms.received,
            "StatusNotification",
            index + 1,
          );
          expect(request.parsed.payload).toMatchObject({
            status: "Faulted",
            errorCode: expected,
          });
          expect(request.body).toContain(
            `<o:errorCode>${expected}</o:errorCode>`,
          );
        }
      } finally {
        csms.stop();
      }
    });
  });

  it("times out a delayed CSMS request and continues the serialized request chain", async () => {
    await withGlobalFetch(async () => {
      const csms = startFirstResponseDelayedCentralSystemService(100);
      const cpId = "CP-SOAP-TIMEOUT";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-TIMEOUT/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl, 25);
      const logs: string[] = [];
      cp.loggingCallback = (entry) => logs.push(entry.message);

      try {
        cp.connect();
        await waitForOperationCount(csms.received, "BootNotification", 1);
        await waitUntil(() =>
          logs.some(
            (message) =>
              message.includes("SOAP BootNotification failed") &&
              message.includes("timed out after 25ms"),
          ),
        );

        cp.boot();
        const recoveredBoot = await waitForOperationCount(
          csms.received,
          "BootNotification",
          2,
        );
        expectSoapRequest(
          recoveredBoot,
          "BootNotification",
          cpId,
          callbackUrl,
          csms.url,
        );
        await waitUntil(() => cp.status === OCPPStatus.Available);
      } finally {
        cp.disconnect();
        csms.stop();
      }
    });
  });

  it("surfaces a SOAP Fault response with HTTP 200 as a typed error", async () => {
    await withGlobalFetch(async () => {
      const centralSystemUrl = "http://csms.example/CentralSystemService";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-FAULT-200/ChargePointService";
      const cp = createSoapChargePoint(
        "CP-FAULT-200",
        centralSystemUrl,
        callbackUrl,
      );
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl,
        soapCallbackUrl: callbackUrl,
        requestTimeoutMs: 100,
      });
      const restoreFetch = withFakeFaultFetch(
        200,
        "Accepted transport, SOAP fault",
      );

      try {
        let error: unknown;
        try {
          await soapPostForTest(handler).postSoap("Heartbeat", {});
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(SoapFaultError);
        expect((error as SoapFaultError).httpStatus).toBe(200);
        expect((error as SoapFaultError).fault).toMatchObject({
          code: "s:Receiver",
          reason: "Accepted transport, SOAP fault",
        });
      } finally {
        restoreFetch();
      }
    });
  });

  it("surfaces a SOAP Fault response with non-200 HTTP as a typed error", async () => {
    await withGlobalFetch(async () => {
      const centralSystemUrl = "http://csms.example/CentralSystemService";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-FAULT-500/ChargePointService";
      const cp = createSoapChargePoint(
        "CP-FAULT-500",
        centralSystemUrl,
        callbackUrl,
      );
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl,
        soapCallbackUrl: callbackUrl,
        requestTimeoutMs: 100,
      });
      const restoreFetch = withFakeFaultFetch(500, "CSMS rejected request");

      try {
        let error: unknown;
        try {
          await soapPostForTest(handler).postSoap("Heartbeat", {});
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(SoapFaultError);
        expect((error as SoapFaultError).httpStatus).toBe(500);
        expect((error as SoapFaultError).fault).toMatchObject({
          code: "s:Receiver",
          reason: "CSMS rejected request",
        });
      } finally {
        restoreFetch();
      }
    });
  });

  it("surfaces an Apache CXF CSMS's Fault on HTTP 500 as a typed error (open-ocpp-stack/ocpp-ts#341)", async () => {
    await withGlobalFetch(async () => {
      const centralSystemUrl = "http://csms.example/CentralSystemService";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-CXF-500/ChargePointService";
      const cp = createSoapChargePoint(
        "CP-CXF-500",
        centralSystemUrl,
        callbackUrl,
      );
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl,
        soapCallbackUrl: callbackUrl,
        requestTimeoutMs: 100,
      });
      // SteVe's Fault as Apache CXF writes it, addressed with CXF's default
      // fault action of the 1.5 operation called.
      const fault =
        `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Header>` +
        `<Action xmlns="http://www.w3.org/2005/08/addressing">urn://Ocpp/Cs/2012/06/:CentralSystemService:Heartbeat:Fault:SoapFault</Action>` +
        `<MessageID xmlns="http://www.w3.org/2005/08/addressing">urn:uuid:3f0b6c1e-1d1a-4d55-9f2b-6a3e0c8d7f10</MessageID>` +
        `<To xmlns="http://www.w3.org/2005/08/addressing">http://www.w3.org/2005/08/addressing/anonymous</To></soap:Header>` +
        `<soap:Body><soap:Fault><soap:Code><soap:Value>soap:Sender</soap:Value></soap:Code>` +
        `<soap:Reason><soap:Text xml:lang="en">Sender failed authentication or is not authorized to use the requested operation.</soap:Text></soap:Reason>` +
        `</soap:Fault></soap:Body></soap:Envelope>`;
      const restoreFetch = withFakeRawBodyFetch(500, fault);

      try {
        let error: unknown;
        try {
          await soapPostForTest(handler).postSoap("Heartbeat", {});
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(SoapFaultError);
        expect((error as SoapFaultError).httpStatus).toBe(500);
        expect((error as SoapFaultError).fault).toMatchObject({
          code: "s:Sender",
        });
      } finally {
        restoreFetch();
      }
    });
  });

  it("preserves the raw HTTP response when a 200 body fails SOAP parsing (#178 B-i)", async () => {
    await withGlobalFetch(async () => {
      const centralSystemUrl = "http://csms.example/CentralSystemService";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-XXE-200/ChargePointService";
      const cp = createSoapChargePoint(
        "CP-XXE-200",
        centralSystemUrl,
        callbackUrl,
      );
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl,
        soapCallbackUrl: callbackUrl,
        requestTimeoutMs: 100,
      });
      // A 200-OK-but-non-SOAP body (e.g. a proxy's HTML error page). The
      // DOCTYPE/ENTITY XXE guard in soapEnvelope.ts rejects it before any
      // SOAP-specific parsing runs — this must not silently discard the
      // body that caused the failure.
      const htmlBody = `<!DOCTYPE html><html><body>${"x".repeat(2000)}</body></html>`;
      const restoreFetch = withFakeRawBodyFetch(200, htmlBody);

      try {
        let error: unknown;
        try {
          await soapPostForTest(handler).postSoap("Heartbeat", {});
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(Error);
        const message = (error as Error).message;
        expect(message).toContain("HTTP 200");
        expect(message).toContain("SOAP envelope refused: doctype");
        // The raw body must survive in the surfaced error (truncated, not
        // dropped) so the failure is diagnosable.
        expect(message).toContain("<!DOCTYPE html>");
        // ... and it must actually be truncated, not the full 300+ char body.
        expect(message.length).toBeLessThan(htmlBody.length);
      } finally {
        restoreFetch();
      }
    });
  });

  it("preserves the raw HTTP response when a non-2xx body fails SOAP parsing (#178 B-i)", async () => {
    await withGlobalFetch(async () => {
      const centralSystemUrl = "http://csms.example/CentralSystemService";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-XXE-502/ChargePointService";
      const cp = createSoapChargePoint(
        "CP-XXE-502",
        centralSystemUrl,
        callbackUrl,
      );
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl,
        soapCallbackUrl: callbackUrl,
        requestTimeoutMs: 100,
      });
      // Non-2xx bodies already flow through the `!response.ok` branch, which
      // already embedded the raw (truncated) body — guard that this
      // continues to hold with the shared truncation helper.
      const htmlBody = `<!DOCTYPE html><html><body>Bad Gateway ${"x".repeat(2000)}</body></html>`;
      const restoreFetch = withFakeRawBodyFetch(502, htmlBody);

      try {
        let error: unknown;
        try {
          await soapPostForTest(handler).postSoap("Heartbeat", {});
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(Error);
        const message = (error as Error).message;
        expect(message).toContain("HTTP 502");
        expect(message).toContain("<!DOCTYPE html>");
        expect(message.length).toBeLessThan(htmlBody.length);
      } finally {
        restoreFetch();
      }
    });
  });

  it("emits disconnected and sets error when the initial SOAP BootNotification round-trip fails (#178 C)", async () => {
    await withGlobalFetch(async () => {
      const centralSystemUrl = "http://csms.example/CentralSystemService";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-BOOT-FAIL/ChargePointService";
      const cp = createSoapChargePoint(
        "CP-BOOT-FAIL",
        centralSystemUrl,
        callbackUrl,
        100,
      );
      const connectedEvents: unknown[] = [];
      const disconnectedEvents: { code: number; reason: string }[] = [];
      cp.events.on("connected", () => connectedEvents.push(undefined));
      cp.events.on("disconnected", (data) => disconnectedEvents.push(data));

      // A 200-OK-but-non-SOAP body trips the DOCTYPE guard, so the
      // BootNotification round-trip itself fails as a transport/parse
      // error — not a business-level Rejected response.
      const htmlBody = `<!DOCTYPE html><html><body>${"x".repeat(50)}</body></html>`;
      const restoreFetch = withFakeRawBodyFetch(200, htmlBody);

      try {
        // connect() emits "connected" optimistically, before the boot
        // round-trip resolves — mirrors the WebSocket path, which also
        // emits "connected" as soon as the socket opens (#103).
        cp.connect();
        expect(connectedEvents.length).toBe(1);
        expect(cp.error).toBe("");

        // Previously nothing ever emitted "disconnected" for a SOAP
        // charge point, so the UI's Connect/Disconnect state stayed
        // stuck at "connected" forever after a failed boot (#178 C).
        await waitUntil(() => disconnectedEvents.length === 1);

        expect(disconnectedEvents[0].reason).toContain(
          "SOAP envelope refused: doctype",
        );
        expect(cp.error).toContain("SOAP envelope refused: doctype");
      } finally {
        restoreFetch();
      }
    });
  });
});
