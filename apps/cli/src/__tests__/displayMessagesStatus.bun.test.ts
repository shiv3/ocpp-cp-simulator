import { describe, expect, it } from "bun:test";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import {
  statusToWire,
  statusWireSchema,
} from "@ocpp-cp-simulator/contracts/events";
import { toChargePointSnapshot } from "../server/registryWireMapping";
import { snapshotToWireStatus } from "../server/rpc/wireSnapshot";
import { CLIChargePointService } from "../service";
import type { ChargePointInitOptions } from "../types";

const INIT: ChargePointInitOptions = {
  cpId: "cp-display",
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 1,
  vendor: "v",
  model: "m",
  basicAuth: null,
  ocppVersion: "OCPP-2.0.1",
};

const chargePointOf = (s: CLIChargePointService) =>
  (s as unknown as { _chargePoint: ChargePoint })._chargePoint;

/** The `status` read and the snapshot carry the stored display messages. */
describe("status: displayMessages (O01-O06)", () => {
  it("is absent while no message is stored", () => {
    const svc = new CLIChargePointService({ ...INIT });
    expect("displayMessages" in svc.getStatus()).toBe(false);
  });

  it("lists each stored message with whether it is displayed (O01.FR.06)", () => {
    const svc = new CLIChargePointService({
      ...INIT,
      chargerCapabilities: { connectors: [], displayMessages: {} },
    });
    const store = chargePointOf(svc).displayMessages;
    const now = Date.now();
    const shown = {
      id: 1,
      priority: "NormalCycle",
      message: { format: "UTF8", content: "Welcome" },
    };
    const later = {
      id: 2,
      priority: "InFront",
      startDateTime: new Date(now + 3_600_000).toISOString(),
      message: { format: "ASCII", content: "Later" },
    };
    expect(store.set(shown).status).toBe("Accepted");
    expect(store.set(later).status).toBe("Accepted");

    const status = svc.getStatus();
    expect(status.displayMessages).toEqual([
      { displayed: true, message: shown },
      { displayed: false, message: later },
    ]);
    const wire = statusToWire(status);
    expect(statusWireSchema.safeParse(wire).success).toBe(true);
    // The registry snapshot and its wire form keep the field.
    const snapshot = toChargePointSnapshot(status);
    expect(snapshot.displayMessages).toEqual(status.displayMessages);
    expect(snapshotToWireStatus(snapshot).displayMessages).toEqual(
      status.displayMessages,
    );
  });
});
