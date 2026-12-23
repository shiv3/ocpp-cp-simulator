import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../../../../domain/charge-point/ChargePoint";
import { makeChargePoint } from "../../../../domain/charge-point/__tests__/chargePointFixtures";
import type { Logger } from "../../../../shared/Logger";
import { buildV201InboundRegistry } from "../../v201/inboundRegistryV201";
import type {
  V201HandlerResult,
  V201InboundContext,
} from "../../v201/inboundRegistryV201";
import { buildV21InboundRegistry } from "../inboundRegistryV21";

/** OCPP 2.1 Part 2 §2.3.9: AuthCtrlr.SupportedIdTokenTypes is Required on 2.1. */

const TYPES =
  "Central,DirectPayment,eMAID,EVCCID,ISO14443,ISO15693,KeyCode,Local,MacAddress,NoAuthorization,VIN";
const TARGET = {
  component: { name: "AuthCtrlr" },
  variable: { name: "SupportedIdTokenTypes" },
};

describe("AuthCtrlr.SupportedIdTokenTypes", () => {
  const stations: ChargePoint[] = [];
  afterEach(() => {
    for (const station of stations.splice(0)) station.dispose();
  });
  const call = (version: string, action: string, payload: unknown) => {
    const cp = makeChargePoint({ ocppVersion: version });
    stations.push(cp);
    const registry =
      version === "OCPP-2.1"
        ? buildV21InboundRegistry()
        : buildV201InboundRegistry();
    const ctx = {
      chargePoint: cp,
      logger: { info: () => undefined } as unknown as Logger,
      sendCall: () => undefined,
    } as unknown as V201InboundContext;
    return (registry.get(action)!.handle(payload, ctx) as V201HandlerResult)
      .response as Record<string, unknown[]>;
  };

  it("is a ReadOnly list of every standardized IdTokenEnumStringType on 2.1", () => {
    const [result] = call("OCPP-2.1", "GetVariables", {
      getVariableData: [TARGET],
    }).getVariableResult;
    expect(result).toMatchObject({
      attributeStatus: "Accepted",
      attributeValue: TYPES,
    });
    const [write] = call("OCPP-2.1", "SetVariables", {
      setVariableData: [{ ...TARGET, attributeValue: "Local" }],
    }).setVariableResult;
    expect(write).toMatchObject({ attributeStatus: "Rejected" });
  });

  it("is unknown on 2.0.1, which does not define it", () => {
    const [result] = call("OCPP-2.0.1", "GetVariables", {
      getVariableData: [TARGET],
    }).getVariableResult;
    expect(result).toMatchObject({ attributeStatus: "UnknownVariable" });
    const [write] = call("OCPP-2.0.1", "SetVariables", {
      setVariableData: [{ ...TARGET, attributeValue: "Local" }],
    }).setVariableResult;
    expect(write).toMatchObject({ attributeStatus: "UnknownVariable" });
    const [monitor] = call("OCPP-2.0.1", "SetVariableMonitoring", {
      setMonitoringData: [{ ...TARGET, type: "Delta", value: 0, severity: 5 }],
    }).setMonitoringResult;
    expect(monitor).toMatchObject({ status: "UnknownVariable" });
  });
});
