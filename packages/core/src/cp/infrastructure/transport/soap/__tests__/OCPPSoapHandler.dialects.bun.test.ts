import { describe, expect, it } from "bun:test";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import type { Transaction } from "../../../../domain/connector/Transaction";
import { OCPPStatus } from "../../../../domain/types/OcppTypes";
import { WSA_ANONYMOUS_ADDRESS } from "../soapEnvelope";
import {
  OCPP12_DIALECT,
  OCPP12_SOAP_NAMESPACES,
  OCPP15_DIALECT,
  OCPP16_DIALECT,
  OCPP16_SOAP_NAMESPACES,
} from "../dialect";
import { OCPPSoapHandler } from "../OCPPSoapHandler";
import {
  Logger,
  LogLevel,
  LogType,
  type LogEntry,
} from "../../../../shared/Logger";
import {
  withGlobalFetch,
  startFakeCentralSystemService,
  waitForOperationCount,
  expectElementOrder,
  bootNotification,
  createSoapChargePoint,
} from "./soapHandlerKit";

describe("OCPPSoapHandler CP-to-CSMS client", () => {
  it("sends OCPP 1.2 StatusNotification with exactly 3 fields and collapsed status", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.2";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.2/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP12_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      const cases: [OCPPStatus, string][] = [
        // 1.2 ChargePointStatus: only Available, Occupied, Faulted, Unavailable
        [OCPPStatus.Charging, "Occupied"],
        [OCPPStatus.Reserved, "Unavailable"],
      ];

      try {
        cases.forEach(([status]) =>
          handler.publish({
            kind: "connectorStatus",
            connectorId: 1,
            status: status,
            details: {
              errorCode: "OtherError",
            },
          }),
        );

        for (const [index, [, expected]] of cases.entries()) {
          const request = await waitForOperationCount(
            csms.received,
            "StatusNotification",
            index + 1,
          );
          // 1.2: exactly 3 fields (connectorId, status, errorCode)
          const payloadKeys = Object.keys(request.parsed.payload);
          expect(payloadKeys).toEqual(["connectorId", "status", "errorCode"]);
          expect(request.parsed.payload).toMatchObject({
            connectorId: "1",
            status: expected,
            errorCode: "Mode3Error", // 1.2 OtherError → Mode3Error
          });
          // Verify no info/timestamp/vendorId/vendorErrorCode in XML
          expect(request.body).not.toContain("<cs:info>");
          expect(request.body).not.toContain("<cs:timestamp>");
          expect(request.body).not.toContain("<cs:vendorId>");
          expect(request.body).not.toContain("<cs:vendorErrorCode>");
          // Verify 1.2 namespace
          expect(request.parsed.namespace).toBe(OCPP12_SOAP_NAMESPACES.CS);
        }
      } finally {
        csms.stop();
      }
    });
  });

  it("sends OCPP 1.2 MeterValues with flat shape (no transactionId)", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.2-MV";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.2-MV/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP12_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        cp.setMeterValue(1, 5678);
        handler.publish({
          kind: "meterValues",
          transactionId: undefined,
          connectorId: 1,
        }); // No transactionId in 1.2

        const request = await waitForOperationCount(
          csms.received,
          "MeterValues",
          1,
        );
        expect(request.parsed.namespace).toBe(OCPP12_SOAP_NAMESPACES.CS);
        // 1.2: flat shape, no transactionId
        const payloadKeys = Object.keys(request.parsed.payload);
        expect(payloadKeys).toContain("connectorId");
        expect(payloadKeys).toContain("values");
        expect(payloadKeys).not.toContain("transactionId");
        expect(request.parsed.payload).toMatchObject({
          connectorId: "1",
        });
        // values[] has exactly timestamp and value (flat, no attributes)
        expect(request.body).toContain("<cs:values>");
        expect(request.body).toContain("<cs:timestamp>");
        expect(request.body).toContain("<cs:value>5678</cs:value>");
        // No attributes in 1.2
        expect(request.body).not.toContain("context=");
        expect(request.body).not.toContain("measurand=");
      } finally {
        csms.stop();
      }
    });
  });

  it("sends OCPP 1.2 StartTransaction without reservationId", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.2-STX";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.2-STX/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      // Create a handler with 1.2 dialect and set boot status
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP12_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        // Create a transaction WITH a reservationId to prove the 1.2 wire
        // profile drops it (1.2 startTransactionRequest has no reservationId).
        const transaction = {
          id: 101,
          tagId: "TAG-DEMO",
          startTime: new Date(),
          meterStart: 0,
          reservationId: 7,
        } as unknown as Transaction;
        handler.publish({
          kind: "transaction",
          lifecycle: {
            phase: "started",
            transaction,
            connectorId: 1,
          },
        });

        const request = await waitForOperationCount(
          csms.received,
          "StartTransaction",
          1,
        );
        expect(request.parsed.namespace).toBe(OCPP12_SOAP_NAMESPACES.CS);
        // 1.2: connectorId, idTag, timestamp, meterStart (NO reservationId)
        const payloadKeys = Object.keys(request.parsed.payload);
        expect(payloadKeys).toContain("connectorId");
        expect(payloadKeys).toContain("idTag");
        expect(payloadKeys).toContain("timestamp");
        expect(payloadKeys).toContain("meterStart");
        expect(payloadKeys).not.toContain("reservationId");
        expect(request.parsed.payload).toMatchObject({
          connectorId: "1",
          idTag: "TAG-DEMO",
          meterStart: "0",
        });
      } finally {
        csms.stop();
      }
    });
  });

  it("sends OCPP 1.6 StatusNotification with enum passthrough (Preparing stays Preparing)", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.6-SN";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.6-SN/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP16_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        // 1.6 enums: Preparing should stay Preparing (not collapse to Occupied)
        // and EVCommunicationError should stay EVCommunicationError (not collapse to Mode3Error)
        handler.publish({
          kind: "connectorStatus",
          connectorId: 1,
          status: OCPPStatus.Preparing,
          details: {
            errorCode: "EVCommunicationError",
          },
        });

        const request = await waitForOperationCount(
          csms.received,
          "StatusNotification",
          1,
        );
        expect(request.parsed.namespace).toBe(OCPP16_SOAP_NAMESPACES.CS);
        // 1.6 enums pass through unchanged
        expect(request.body).toContain("<cs:status>Preparing</cs:status>");
        expect(request.body).toContain(
          "<cs:errorCode>EVCommunicationError</cs:errorCode>",
        );
        // Field order verification
        expectElementOrder(request.body, [
          "connectorId",
          "status",
          "errorCode",
        ]);
      } finally {
        csms.stop();
      }
    });
  });

  it("sends OCPP 1.6 MeterValues with child elements (not attributes)", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.6-MV";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.6-MV/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP16_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        cp.setMeterValue(1, 9999);
        handler.publish({
          kind: "meterValues",
          transactionId: 42,
          connectorId: 1,
        }); // With transactionId in 1.6

        const request = await waitForOperationCount(
          csms.received,
          "MeterValues",
          1,
        );
        expect(request.parsed.namespace).toBe(OCPP16_SOAP_NAMESPACES.CS);
        // 1.6: meterValue[] with sampledValue[] as child elements
        expect(request.body).toContain("<cs:meterValue>");
        expect(request.body).toContain("<cs:sampledValue>");
        expect(request.body).toContain("<cs:value>9999</cs:value>");
        // Should contain child elements for context/measurand, not attributes
        // Verify no @_ attributes for SampledValue fields
        expect(request.body).not.toContain("@_context");
        expect(request.body).not.toContain("@_measurand");
        expect(request.body).not.toContain("@_unit");
        // When context/measurand are present, they should be elements
        if (request.body.includes("context")) {
          expect(request.body).toContain("<cs:context>");
        }
        if (request.body.includes("measurand")) {
          expect(request.body).toContain("<cs:measurand>");
        }
      } finally {
        csms.stop();
      }
    });
  });

  it("sends OCPP 1.6 StartTransaction with reservationId when present", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.6-STX";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.6-STX/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP16_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        const transaction = {
          id: 101,
          tagId: "TAG-DEMO",
          startTime: new Date(),
          meterStart: 0,
          reservationId: 7,
        } as unknown as Transaction;
        handler.publish({
          kind: "transaction",
          lifecycle: {
            phase: "started",
            transaction,
            connectorId: 1,
          },
        });

        const request = await waitForOperationCount(
          csms.received,
          "StartTransaction",
          1,
        );
        expect(request.parsed.namespace).toBe(OCPP16_SOAP_NAMESPACES.CS);
        // 1.6: includes reservationId when present
        const payloadKeys = Object.keys(request.parsed.payload);
        expect(payloadKeys).toContain("connectorId");
        expect(payloadKeys).toContain("idTag");
        expect(payloadKeys).toContain("timestamp");
        expect(payloadKeys).toContain("meterStart");
        expect(payloadKeys).toContain("reservationId");
        expect(request.parsed.payload).toMatchObject({
          connectorId: "1",
          idTag: "TAG-DEMO",
          meterStart: "0",
          reservationId: "7",
        });
      } finally {
        csms.stop();
      }
    });
  });

  it("ignores a StartTransaction answer once another transaction runs on the connector (#527)", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.6-STALE-STX";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.6-STALE-STX/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP16_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        const first = {
          id: 0,
          tagId: "TAG-DEMO",
          startTime: new Date("2026-10-30T10:00:00.000Z"),
          stopTime: null,
          meterStart: 0,
        } as unknown as Transaction;
        // The first transaction stopped before its answer came back, and
        // a second one, same tag, now runs on the connector.
        const second = {
          ...first,
          sessionId: "second",
          startTime: new Date("2026-10-30T10:05:00.000Z"),
        } as Transaction;
        cp.getConnector(1)!.transaction = second;
        handler.publish({
          kind: "transaction",
          lifecycle: {
            phase: "started",
            transaction: first,
            connectorId: 1,
          },
        });
        // The SOAP requests are chained: once the Heartbeat.req is out,
        // the StartTransaction answer has been handled.
        handler.publish({ kind: "heartbeat" });
        await waitForOperationCount(csms.received, "Heartbeat", 1);
        await waitForOperationCount(csms.received, "StartTransaction", 1);

        expect(cp.getConnector(1)?.transaction).toEqual(second);
        expect(cp.getConnector(1)?.transaction?.id).toBe(0);
      } finally {
        csms.stop();
      }
    });
  });

  it("sends OCPP 1.6 DataTransfer request (CP→CS direction)", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.6-DT";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.6-DT/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP16_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        // 1.6S: DataTransfer should actually send (not stub)
        // #348: the call now resolves with the CSMS's answer; this test only
        // checks the request shape, so the answer (or its timeout) is not
        // awaited but must not surface as an unhandled rejection either.
        void handler
          .sendDataTransfer("VendorX", "msg-001", "data-payload")
          .catch(() => undefined);

        const request = await waitForOperationCount(
          csms.received,
          "DataTransfer",
          1,
        );
        expect(request.parsed.namespace).toBe(OCPP16_SOAP_NAMESPACES.CS);
        expect(request.parsed.payload).toMatchObject({
          vendorId: "VendorX",
          messageId: "msg-001",
          data: "data-payload",
        });
      } finally {
        csms.stop();
      }
    });
  });

  // #374: the handler did not implement sendTransactionUpdate at all, so a
  // transaction_event driven at a SOAP charge point threw a TypeError out of
  // ChargePoint instead of being refused like on the 1.6 WebSocket handler.
  it("refuses a driven TransactionEvent with a warning and sends nothing", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-1.6-TX-UPDATE";
      const callbackUrl =
        "http://127.0.0.1:9700/ocpp/soap/CP-SOAP-1.6-TX-UPDATE/ChargePointService";
      const cp = createSoapChargePoint(cpId, csms.url, callbackUrl);
      const logger = new Logger();
      const warnings: LogEntry[] = [];
      logger.loggingCallback = (entry) => {
        if (entry.level === LogLevel.WARN) warnings.push(entry);
      };
      const handler = new OCPPSoapHandler(cp, logger, {
        centralSystemUrl: csms.url,
        soapCallbackUrl: callbackUrl,
        dialect: OCPP16_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        handler.publish({
          kind: "transactionUpdate",
          connectorId: 1,
          options: {
            triggerReason: "MeterValuePeriodic",
          },
        });

        expect(warnings.map((w) => w.message)).toEqual([
          expect.stringContaining("TransactionEvent is an OCPP 2.x message"),
        ]);
        expect(warnings[0].type).toBe(LogType.TRANSACTION);
        expect(csms.received).toEqual([]);
      } finally {
        csms.stop();
      }
    });
  });

  it("uses WSA anonymous address for From when soapCallbackUrl is undefined (browser send-only mode)", async () => {
    await withGlobalFetch(async () => {
      const csms = startFakeCentralSystemService();
      const cpId = "CP-SOAP-SEND-ONLY";
      // No callback URL — browser local mode scenario
      const cp = createChargePoint(
        cpId,
        bootNotification(),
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
          // soapCallbackUrl is undefined — browser send-only mode
          soapPath: "/ocpp/soap",
        },
      );
      cp.events.on("error", () => undefined);

      const handler = new OCPPSoapHandler(cp, new Logger(), {
        centralSystemUrl: csms.url,
        soapCallbackUrl: undefined, // explicitly undefined for send-only mode
        dialect: OCPP15_DIALECT,
      });
      handler.setBootStatus({ status: "Accepted" });

      try {
        handler.publish({ kind: "heartbeat" });

        const request = await waitForOperationCount(
          csms.received,
          "Heartbeat",
          1,
        );
        // Verify the From address is the anonymous WSA address, not undefined
        expect(request.parsed.from).toBe(WSA_ANONYMOUS_ADDRESS);
        expect(request.body).toContain(
          `<a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address>`,
        );
      } finally {
        csms.stop();
      }
    });
  });
});
