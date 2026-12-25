import { afterEach, describe, expect, it } from "bun:test";
import { statusWireSchema } from "@ocpp-cp-simulator/contracts/events";
import { toChargePointSnapshot } from "../server/registryWireMapping";
import { snapshotToWireStatus } from "../server/rpc/wireSnapshot";
import { CLIChargePointService } from "../service";
import type { ChargePointInitOptions } from "../types";

/**
 * #835: the vehicle behavior is observable on the connector status, apart
 * from the delivered power, and survives the daemon → wire → client mapping.
 */

const INIT: ChargePointInitOptions = {
  cpId: "cp-vehicle-status",
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 1,
  vendor: "v",
  model: "m",
  basicAuth: null,
};

const services: CLIChargePointService[] = [];
afterEach(() => {
  for (const svc of services.splice(0)) svc.cleanup(true);
});

function station() {
  const svc = new CLIChargePointService({ ...INIT });
  services.push(svc);
  const connector = (
    svc as unknown as {
      _chargePoint: {
        getConnector(id: number): {
          markEvPluggedIn(): void;
          applyEvSettingsOverride(patch: Record<string, unknown>): boolean;
        };
      };
    }
  )._chargePoint.getConnector(1);
  return { svc, connector };
}

describe("connector status vehicle (#835)", () => {
  it("has no vehicle key without a behavior", () => {
    const { svc, connector } = station();
    connector.markEvPluggedIn();
    const status = svc.getStatus().connectors[0]!;
    expect("vehicle" in status).toBe(false);
    const wire = snapshotToWireStatus(toChargePointSnapshot(svc.getStatus()));
    expect("vehicle" in wire.connectors[0]!).toBe(false);
  });

  it("shows what the vehicle wants, through to the wire", () => {
    const { svc, connector } = station();
    connector.markEvPluggedIn();
    connector.applyEvSettingsOverride({
      maxChargingPowerKw: 11,
      vehicleBehavior: {
        policy: { type: "delayed", delayMs: 3_600_000 },
        intent: { targetSoc: 80 },
      },
    });
    const expected = {
      phase: "waiting",
      readyToCharge: false,
      requestedPowerW: 0,
      stopRequested: false,
      reason: "delayed-start",
      objective: { status: "pending" },
    };
    expect(svc.getStatus().connectors[0]!.vehicle).toMatchObject(expected);
    const wire = snapshotToWireStatus(toChargePointSnapshot(svc.getStatus()));
    expect(statusWireSchema.parse(wire).connectors[0]!.vehicle).toMatchObject(
      expected,
    );
  });

  it("a vehicle with no limit of its own reads null, not Infinity", () => {
    const { svc, connector } = station();
    connector.markEvPluggedIn();
    connector.applyEvSettingsOverride({
      maxChargingPowerKw: 0,
      vehicleBehavior: { preset: "immediate" },
    });
    const wire = JSON.parse(
      JSON.stringify(
        snapshotToWireStatus(toChargePointSnapshot(svc.getStatus())),
      ),
    );
    expect(wire.connectors[0].vehicle).toMatchObject({
      phase: "charging",
      readyToCharge: true,
      requestedPowerW: null,
    });
  });
});
