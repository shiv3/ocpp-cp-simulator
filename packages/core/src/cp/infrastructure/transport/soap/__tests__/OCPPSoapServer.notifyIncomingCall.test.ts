import { describe, expect, it, vi } from "vitest";

import { OCPPSoapServer } from "../OCPPSoapServer";
import type { OCPPSoapServerTarget } from "../OCPPSoapServer";
import { buildSoapEnvelope, type SoapPayload } from "../soapEnvelope";
import {
  OCPP12_DIALECT,
  OCPP15_DIALECT,
  OCPP16_DIALECT,
  type SoapDialect,
  type SoapOperation,
} from "../dialect";
import type { ChargePoint } from "../../../../domain/charge-point/ChargePoint";
import type { IncomingCallCompletion } from "../../../../domain/charge-point/ChargePointEvents";
import { Logger, LogLevel } from "../../../../shared/Logger";
import { DefaultBootNotification } from "../../../../domain/types/OcppTypes";
import { createChargePoint } from "../../../charge-point/createChargePoint";

/**
 * #257: the SOAP inbound server must surface every CS→CP call to the scenario
 * layer via ChargePoint.notifyIncomingCall — mirroring the JSON path — so a
 * `csmsCallTrigger` node on a SOAP charge point resolves instead of hanging.
 */
describe("OCPPSoapServer notifies the scenario layer of inbound calls (#257)", () => {
  it("calls chargePoint.notifyIncomingCall for a received CS→CP request", async () => {
    const notifyIncomingCall = vi.fn();
    const target: OCPPSoapServerTarget = {
      cpId: "CP",
      applyRemoteReset: vi.fn(),
      isRegisteredSoapChargePoint: () => true,
      chargePoint: {
        notifyIncomingCall,
        notifyIncomingCallCompleted: vi.fn(),
      } as unknown as ChargePoint,
    };
    const server = new OCPPSoapServer(target, undefined, OCPP15_DIALECT);

    const xml = buildSoapEnvelope({
      operation: "Reset",
      chargeBoxIdentity: "CP",
      messageId: "uuid:reset-notify",
      from: "http://csms.example/CentralSystemService",
      to: "http://127.0.0.1:9700/ocpp/soap/CP/ChargePointService",
      payload: { type: "Hard" },
      dialect: OCPP15_DIALECT,
    });

    const res = await server.handleRequest("CP", xml);

    expect(res.status).toBe(200);
    expect(notifyIncomingCall).toHaveBeenCalledTimes(1);
    expect(notifyIncomingCall).toHaveBeenCalledWith(
      "Reset",
      expect.objectContaining({ type: "Hard" }),
      "uuid:reset-notify",
    );
  });

  it("does not notify when a valid-target request has no dispatch path", async () => {
    // Reset is a dispatchable (target "cp") op, but with an empty legacy
    // registry AND no logger there is no handler for it — it faults as
    // not-implemented. A csmsCallTrigger must NOT be resolved in that case.
    const notifyIncomingCall = vi.fn();
    const target: OCPPSoapServerTarget = {
      cpId: "CP",
      applyRemoteReset: vi.fn(),
      isRegisteredSoapChargePoint: () => true,
      chargePoint: { notifyIncomingCall } as unknown as ChargePoint,
      // logger intentionally omitted -> canDispatchViaRegistry is false
    };
    const server = new OCPPSoapServer(
      target,
      new Map(), // empty legacy registry -> no Reset handler
      OCPP15_DIALECT,
    );

    const xml = buildSoapEnvelope({
      operation: "Reset",
      chargeBoxIdentity: "CP",
      messageId: "uuid:reset-nodispatch",
      from: "http://csms.example/CentralSystemService",
      to: "http://127.0.0.1:9700/ocpp/soap/CP/ChargePointService",
      payload: { type: "Hard" },
      dialect: OCPP15_DIALECT,
    });

    const res = await server.handleRequest("CP", xml);
    const body = await res.text();

    expect(body).toContain("is not implemented by the SOAP ChargePointService");
    expect(notifyIncomingCall).not.toHaveBeenCalled();
  });

  it("does not notify when the request is rejected before dispatch", async () => {
    const notifyIncomingCall = vi.fn();
    const target: OCPPSoapServerTarget = {
      cpId: "CP",
      applyRemoteReset: vi.fn(),
      // Not a registered SOAP CP -> assertRequestForTarget throws first.
      isRegisteredSoapChargePoint: () => false,
      chargePoint: { notifyIncomingCall } as unknown as ChargePoint,
    };
    const server = new OCPPSoapServer(target, undefined, OCPP15_DIALECT);

    const xml = buildSoapEnvelope({
      operation: "Reset",
      chargeBoxIdentity: "CP",
      messageId: "uuid:reset-reject",
      from: "http://csms.example/CentralSystemService",
      to: "http://127.0.0.1:9700/ocpp/soap/CP/ChargePointService",
      payload: { type: "Hard" },
      dialect: OCPP15_DIALECT,
    });

    const res = await server.handleRequest("CP", xml);

    expect(res.status).toBe(403);
    expect(notifyIncomingCall).not.toHaveBeenCalled();
  });
});

/**
 * #396: the control plane pairs every announced SOAP call with its answer,
 * correlated by the WS-Addressing MessageID. A SOAP Fault is the CALLERROR
 * equivalent; its errorCode is the Fault code (`Sender` / `Receiver`).
 */
describe("OCPPSoapServer reports the answer to an inbound call (#396)", () => {
  function serverWith(
    order: string[],
    options: {
      dialect?: SoapDialect;
      registered?: boolean;
      logger?: Logger;
    } = {},
  ): OCPPSoapServer {
    const chargePoint = {
      notifyIncomingCall: (action: string, _p: unknown, messageId?: string) =>
        order.push(`received:${action}:${messageId}`),
      notifyIncomingCallCompleted: (c: IncomingCallCompletion) =>
        order.push(
          `completed:${c.action}:${c.messageId}:${c.outcome}${c.outcome === "CallError" ? `:${c.errorCode}` : ""}`,
        ),
      sendCurrentStatusNotification: () => order.push("effect"),
      runTriggered: <T>(fn: () => T): T => fn(),
      getConnector: () => ({}),
    } as unknown as ChargePoint;
    return new OCPPSoapServer(
      {
        cpId: "CP",
        applyRemoteReset: () => order.push("reset"),
        isRegisteredSoapChargePoint: () => options.registered ?? true,
        chargePoint,
        logger: options.logger,
      },
      undefined,
      options.dialect ?? OCPP15_DIALECT,
    );
  }

  const callXml = (
    operation: SoapOperation,
    messageId: string,
    payload: SoapPayload,
    dialect: SoapDialect = OCPP15_DIALECT,
  ) =>
    buildSoapEnvelope({
      operation,
      chargeBoxIdentity: "CP",
      messageId,
      from: "http://csms.example/CentralSystemService",
      to: "http://127.0.0.1:9700/ocpp/soap/CP/ChargePointService",
      payload,
      dialect,
    });

  it("completes a Reset with CallResult before its post-response effect", async () => {
    const order: string[] = [];
    const res = await serverWith(order).handleRequest(
      "CP",
      callXml("Reset", "uuid:reset-ok", { type: "Soft" }),
    );
    // The HTTP layer writes the reply once handleRequest resolves;
    // the reboot must not have started by then.
    order.push("reply");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(res.status).toBe(200);
    expect(order).toEqual([
      "received:Reset:uuid:reset-ok",
      "completed:Reset:uuid:reset-ok:CallResult",
      "reply",
      "reset",
    ]);
  });

  it("completes a shared-handler call before that handler's deferred effect", async () => {
    // TriggerMessage goes through the v16 registry, whose handler defers
    // the StatusNotification it triggers until after the reply.
    const order: string[] = [];
    const server = serverWith(order, {
      dialect: OCPP16_DIALECT,
      logger: new Logger(LogLevel.ERROR),
    });

    const res = await server.handleRequest(
      "CP",
      callXml(
        "TriggerMessage",
        "uuid:trigger",
        { requestedMessage: "StatusNotification", connectorId: 1 },
        OCPP16_DIALECT,
      ),
    );
    order.push("reply");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(res.status).toBe(200);
    expect(order).toEqual([
      "received:TriggerMessage:uuid:trigger",
      "completed:TriggerMessage:uuid:trigger:CallResult",
      "reply",
      "effect",
    ]);
  });

  it("completes with CallError when the announced call is answered with a Fault", async () => {
    const order: string[] = [];
    const res = await serverWith(order).handleRequest(
      "CP",
      callXml("Reset", "uuid:reset-bad", { type: "Sideways" }),
    );

    expect(res.status).toBe(400);
    expect(order).toEqual([
      "received:Reset:uuid:reset-bad",
      "completed:Reset:uuid:reset-bad:CallError:Sender",
    ]);
  });

  it("answers a handler failure on a valid request with a Receiver Fault and HTTP 500", async () => {
    // The fake charge point has no ClearCache support, so the shared
    // handler throws: a station-side failure, not a malformed request.
    const order: string[] = [];
    const res = await serverWith(order, {
      logger: new Logger(LogLevel.ERROR),
    }).handleRequest("CP", callXml("ClearCache", "uuid:clear-cache", {}));

    expect(res.status).toBe(500);
    expect(await res.text()).toContain("<s:Value>s:Receiver</s:Value>");
    expect(order).toEqual([
      "received:ClearCache:uuid:clear-cache",
      "completed:ClearCache:uuid:clear-cache:CallError:Receiver",
    ]);
  });

  it("refuses a request missing a required element as it is parsed", async () => {
    // The SDK codec checks the WSDL's minOccurs while it decodes, so the
    // request never reaches dispatch: like any parse refusal, it is a Sender
    // Fault that is neither announced nor completed.
    const order: string[] = [];
    const xml = callXml(
      "TriggerMessage",
      "uuid:trigger-bad",
      { requestedMessage: "Heartbeat" },
      OCPP16_DIALECT,
    ).replace("<o:requestedMessage>Heartbeat</o:requestedMessage>", "");
    expect(xml).not.toContain("requestedMessage");
    const res = await serverWith(order, {
      dialect: OCPP16_DIALECT,
      logger: new Logger(LogLevel.ERROR),
    }).handleRequest("CP", xml);

    expect(res.status).toBe(400);
    expect(await res.text()).toContain(
      "SOAP envelope refused: invalid-body at /requestedMessage",
    );
    expect(order).toEqual([]);
  });

  // The 1.5 ChargePointService WSDL has UnlockStatus Accepted | Rejected and
  // ConfigurationStatus Accepted | Rejected | NotSupported, as 1.2 has.
  it.each([
    ["1.2", OCPP12_DIALECT, "Accepted", "Accepted"],
    ["1.5", OCPP15_DIALECT, "Accepted", "Accepted"],
    ["1.6", OCPP16_DIALECT, "Unlocked", "RebootRequired"],
  ])(
    "answers UnlockConnector and ChangeConfiguration with a status OCPP %s has (#1580)",
    async (_version, dialect, unlock, configuration) => {
      const chargePoint = createChargePoint(
        "CP",
        DefaultBootNotification,
        1,
        "ws://stub",
        null,
        null,
      );
      vi.spyOn(chargePoint.configuration, "applyChange").mockReturnValue(
        "RebootRequired",
      );
      const server = new OCPPSoapServer(
        {
          cpId: "CP",
          applyRemoteReset: vi.fn(),
          isRegisteredSoapChargePoint: () => true,
          chargePoint,
          logger: new Logger(LogLevel.ERROR),
        },
        undefined,
        dialect,
      );
      const statusOf = async (operation: SoapOperation, payload: SoapPayload) =>
        /status>([^<]+)</.exec(
          await (
            await server.handleRequest(
              "CP",
              callXml(operation, `uuid:${operation}`, payload, dialect),
            )
          ).text(),
        )?.[1];
      expect(await statusOf("UnlockConnector", { connectorId: 1 })).toBe(
        unlock,
      );
      expect(
        await statusOf("ChangeConfiguration", {
          key: "HeartbeatInterval",
          value: "60",
        }),
      ).toBe(configuration);
    },
  );

  it("keeps an unknown connectorId of SetChargingProfile a Sender Fault (errata 3.39)", async () => {
    const chargePoint = createChargePoint(
      "CP",
      DefaultBootNotification,
      1,
      "ws://stub",
      null,
      null,
    );
    const res = await new OCPPSoapServer(
      {
        cpId: "CP",
        applyRemoteReset: vi.fn(),
        isRegisteredSoapChargePoint: () => true,
        chargePoint,
        logger: new Logger(LogLevel.ERROR),
      },
      undefined,
      OCPP16_DIALECT,
    ).handleRequest(
      "CP",
      callXml(
        "SetChargingProfile",
        "uuid:unknown-connector",
        {
          connectorId: 9,
          csChargingProfiles: {
            chargingProfileId: 1,
            stackLevel: 0,
            chargingProfilePurpose: "TxDefaultProfile",
            chargingProfileKind: "Absolute",
            chargingSchedule: {
              chargingRateUnit: "W",
              chargingSchedulePeriod: { startPeriod: 0, limit: 1000 },
            },
          },
        },
        OCPP16_DIALECT,
      ),
    );
    expect(res.status).toBe(400);
    const xml = await res.text();
    expect(xml).toContain("<s:Value>s:Sender</s:Value>");
    expect(xml).toContain("connectorId 9 does not exist");
  });

  it("reports nothing for a request rejected before dispatch", async () => {
    const order: string[] = [];
    const res = await serverWith(order, { registered: false }).handleRequest(
      "CP",
      callXml("Reset", "uuid:reset-foreign", { type: "Soft" }),
    );

    expect(res.status).toBe(403);
    expect(order).toEqual([]);
  });

  it("reports nothing for an operation the station's dialect does not define", async () => {
    // A CSMS sending a 1.6-only TriggerMessage to a 1.5 station, with the
    // logger production always supplies. The request is refused as it is
    // parsed, before any dispatch: unlike OCPP-J, where an unsupported
    // action completes as CallError / NotImplemented, it is neither
    // announced nor completed, so it cannot release a csmsCallTrigger (#257).
    const order: string[] = [];
    const xml = callXml("ClearCache", "uuid:trigger-on-15", {})
      .replaceAll("clearCacheRequest", "triggerMessageRequest")
      .replaceAll("/ClearCache", "/TriggerMessage");
    const res = await serverWith(order, {
      logger: new Logger(LogLevel.ERROR),
    }).handleRequest("CP", xml);

    expect(res.status).toBe(400);
    expect(await res.text()).toContain(
      "SOAP envelope refused: unknown-operation",
    );
    expect(order).toEqual([]);
  });
});
