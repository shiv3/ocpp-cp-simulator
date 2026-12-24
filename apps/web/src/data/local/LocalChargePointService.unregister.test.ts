import { describe, expect, it, vi } from "vitest";

import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { DefaultBootNotification } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { LocalChargePointService } from "./LocalChargePointService";

describe("LocalChargePointService.unregisterChargePoint", () => {
  async function registered() {
    const service = new LocalChargePointService();
    await service.syncLocalChargePoints([
      {
        id: "CP-UNREG",
        connectorNumber: 1,
        bootNotification: DefaultBootNotification,
        wsUrl: "ws://localhost:9000/ocpp/",
        basicAuth: null,
        autoMeterValueSetting: null,
        ocppVersion: "OCPP-1.6J",
      },
    ]);
    const cp = service.getLocalChargePoint("CP-UNREG") as ChargePoint;
    return { service, cp };
  }

  it("closes the connection and disposes the station (timers, listeners)", async () => {
    const { service, cp } = await registered();
    const order: string[] = [];
    vi.spyOn(cp, "disconnect").mockImplementation(() => {
      order.push("disconnect");
    });
    vi.spyOn(cp, "dispose").mockImplementation(() => {
      order.push("dispose");
    });

    service.unregisterChargePoint("CP-UNREG");

    expect(order).toEqual(["disconnect", "dispose"]);
    expect(service.getLocalChargePoint("CP-UNREG")).toBeNull();
  });
});
