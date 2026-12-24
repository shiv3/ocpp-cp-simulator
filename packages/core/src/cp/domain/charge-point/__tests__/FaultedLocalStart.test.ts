import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../types/OcppTypes";
import { makeChargePoint } from "./chargePointFixtures";

// A connector in Faulted cannot offer charging; the start is refused and the
// fault stays, as a RemoteStartTransaction on it is Rejected (OCPP 1.6 §5.11,
// status Faulted of the connector; 2.0.1 F01).

describe("a local start on a Faulted connector", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const ocppVersion of ["OCPP-1.6J", "OCPP-2.0.1"] as const) {
    it(`${ocppVersion}: is refused and leaves the connector Faulted`, async () => {
      const cp = makeChargePoint({ ocppVersion, connectorCount: 1 });
      cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      const outcome = await cp.startTransaction("TAG-F", 1);
      expect(outcome).toEqual({ started: false, refusal: "faulted" });
      expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);
      expect(cp.getConnector(1)?.hasRunningTransaction).toBe(false);
    });
  }
});
