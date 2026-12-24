import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../types/OcppTypes";
import { makeChargePoint } from "./chargePointFixtures";
import { availabilityBehavior } from "../../../application/engine/behaviors/availability";

// A ChangeAvailability that names a Faulted connector changes its availability
// but not the fault: the status stays Faulted with its error code, nothing is
// reported, and once the fault clears the connector shows the status its
// availability gives (OCPP 2.0.1 G04.FR.07 for the group forms).

type Published = {
  connectorId?: number;
  kind: string;
  status?: string;
  details?: { errorCode?: string };
};

async function faultedStation(ocppVersion: "OCPP-1.6J" | "OCPP-2.0.1") {
  const cp = makeChargePoint({ ocppVersion, connectorCount: 1 });
  cp.onBootNotificationResult({
    status: "Accepted",
    interval: 0,
    currentTime: new Date().toISOString(),
  });
  await vi.advanceTimersByTimeAsync(0);
  cp.getConnector(1)!.currentErrorCode = "GroundFailure";
  cp.updateConnectorStatus(1, OCPPStatus.Faulted);
  const published: Published[] = [];
  const outbox = cp["_outbox"];
  const real = outbox.publish.bind(outbox) as (e: unknown) => void;
  vi.spyOn(outbox, "publish").mockImplementation(((e: Published) => {
    published.push(e);
    return real(e);
  }) as never);
  return { cp, published };
}

const reports = (published: Published[]) =>
  published
    .filter((e) => e.kind === "connectorStatus" && e.connectorId === 1)
    .map((e) => [e.status, e.details?.errorCode]);

describe("ChangeAvailability on a Faulted connector", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const forms = [
    ["OCPP-1.6J", { connectorId: 1, type: "Inoperative" }],
    ["OCPP-1.6J", { connectorId: 0, type: "Inoperative" }],
    [
      "OCPP-2.0.1",
      { evse: { id: 1, connectorId: 1 }, operationalStatus: "Inoperative" },
    ],
    ["OCPP-2.0.1", { evse: { id: 1 }, operationalStatus: "Inoperative" }],
  ] as const;

  for (const [version, request] of forms) {
    it(`${version} ${JSON.stringify(request)}: availability changes, the fault stays, recovery reports once`, async () => {
      const { cp, published } = await faultedStation(version);
      const handler = availabilityBehavior(cp).onCall!.ChangeAvailability!;
      const result = (await handler.handle(request as never, {} as never)) as {
        response: { status: string };
        after?: () => Promise<void>;
      };
      expect(result.response.status).toBe("Accepted");
      await result.after?.();
      await vi.advanceTimersByTimeAsync(0);

      const connector = cp.getConnector(1)!;
      expect(connector.availability).toBe("Inoperative");
      expect(connector.status).toBe(OCPPStatus.Faulted);
      expect(connector.currentErrorCode).toBe("GroundFailure");
      expect(reports(published)).toEqual([]);

      cp.updateConnectorStatus(1, OCPPStatus.Available);
      expect(connector.status).toBe(OCPPStatus.Unavailable);
      expect(reports(published)).toEqual([[OCPPStatus.Unavailable, "NoError"]]);
    });
  }

  it("shows a forced status as asked", async () => {
    const { cp } = await faultedStation("OCPP-1.6J");
    const connector = cp.getConnector(1)!;
    connector.availability = "Inoperative";
    cp.updateConnectorStatus(1, OCPPStatus.Preparing, {
      allowInvalidTransition: true,
    });
    expect(connector.status).toBe(OCPPStatus.Preparing);
  });
});
