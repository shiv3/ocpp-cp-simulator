import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../types/OcppTypes";
import { makeChargePoint } from "./chargePointFixtures";
import { availabilityBehavior } from "../../../application/engine/behaviors/availability";

// OCPP 1.6 §5.2: availability set by ChangeAvailability is persistent across a
// reboot. A station that is Inoperative as a whole stays Unavailable (connector
// 0 and the connectors) after the boot is Accepted.

describe("a station Inoperative as a whole, after the boot is Accepted", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const ocppVersion of ["OCPP-1.6J", "OCPP-2.0.1"] as const) {
    it(`${ocppVersion}: the station and its connectors stay Unavailable`, async () => {
      const cp = makeChargePoint({ ocppVersion, connectorCount: 2 });
      const handle =
        availabilityBehavior(cp).onCall!.ChangeAvailability!.handle;
      const request =
        ocppVersion === "OCPP-1.6J"
          ? { connectorId: 0, type: "Inoperative" }
          : { operationalStatus: "Inoperative" };
      const result = (await handle(request as never, {} as never)) as {
        after?: () => Promise<void>;
      };
      await result.after?.();
      const sent: { kind: string; connectorId?: number; status?: string }[] =
        [];
      const outbox = cp["_outbox"];
      const real = outbox.publish.bind(outbox) as (e: unknown) => void;
      vi.spyOn(outbox, "publish").mockImplementation(((e: { kind: string }) => {
        sent.push(e);
        return real(e);
      }) as never);

      cp.onBootNotificationResult({
        status: "Accepted",
        interval: 0,
        currentTime: new Date().toISOString(),
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(cp.status).toBe(OCPPStatus.Unavailable);
      expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Unavailable);
      expect(cp.getConnector(2)!.status).toBe(OCPPStatus.Unavailable);
      const station = sent.filter(
        (e) => e.kind === "connectorStatus" && e.connectorId === 0,
      );
      if (ocppVersion === "OCPP-1.6J") {
        expect(station.map((e) => e.status)).toEqual([OCPPStatus.Unavailable]);
      }
    });
  }
});
