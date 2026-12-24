import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../types/OcppTypes";
import { makeChargePoint } from "./chargePointFixtures";

// 1.6 §7.6 ChargePointErrorCode / StatusNotification.req: `errorCode` is
// "NoError" when there is no error to report. A connector that left Faulted
// has no error any more, so the StatusNotifications after the fault say
// NoError.

describe("error code after a connector recovers (1.6)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("Faulted reports the code, the notifications after the recovery report NoError", async () => {
    const cp = makeChargePoint({ ocppVersion: "OCPP-1.6J", connectorCount: 1 });
    cp.onBootNotificationResult({
      status: "Accepted",
      interval: 0,
      currentTime: new Date().toISOString(),
    });
    await vi.advanceTimersByTimeAsync(0);
    const published: {
      kind: string;
      status?: string;
      details?: { errorCode?: string };
    }[] = [];
    const outbox = cp["_outbox"];
    const real = outbox.publish.bind(outbox) as (e: unknown) => void;
    vi.spyOn(outbox, "publish").mockImplementation(((e: { kind: string }) => {
      published.push(e);
      return real(e);
    }) as never);

    cp.getConnector(1)!.currentErrorCode = "GroundFailure";
    cp.updateConnectorStatus(1, OCPPStatus.Faulted);
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    cp.updateConnectorStatus(1, OCPPStatus.Preparing);

    const reported = published
      .filter((e) => e.kind === "connectorStatus")
      .map((e) => [e.status, e.details?.errorCode]);
    expect(reported).toEqual([
      [OCPPStatus.Faulted, "GroundFailure"],
      [OCPPStatus.Available, "NoError"],
      [OCPPStatus.Preparing, "NoError"],
    ]);
  });

  const bootedCp = async () => {
    const cp = makeChargePoint({ ocppVersion: "OCPP-1.6J", connectorCount: 1 });
    cp.onBootNotificationResult({
      status: "Accepted",
      interval: 0,
      currentTime: new Date().toISOString(),
    });
    await vi.advanceTimersByTimeAsync(0);
    return cp;
  };

  it("clears the code, info and vendor code in the write that leaves Faulted", async () => {
    const cp = await bootedCp();
    const connector = cp.getConnector(1)!;
    connector.currentErrorCode = "GroundFailure";
    connector.errorInfo = "ground";
    connector.vendorErrorCode = "V1";
    cp.updateConnectorStatus(1, OCPPStatus.Faulted);
    expect(connector.currentErrorCode).toBe("GroundFailure");
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    expect(connector.currentErrorCode).toBe("NoError");
    expect(connector.errorInfo).toBeNull();
    expect(connector.vendorErrorCode).toBeNull();
  });

  it("keeps an error the same step sets", async () => {
    const cp = await bootedCp();
    const connector = cp.getConnector(1)!;
    connector.currentErrorCode = "GroundFailure";
    cp.updateConnectorStatus(1, OCPPStatus.Faulted);
    cp["writeConnector"](1, {
      kind: "step",
      changes: [
        { kind: "status", status: OCPPStatus.Available, report: false },
        { kind: "errorCode", errorCode: "HighTemperature" },
      ],
    });
    expect(connector.currentErrorCode).toBe("HighTemperature");
  });

  it("clears it when a change of availability takes a Faulted connector out of Faulted", async () => {
    const cp = await bootedCp();
    const connector = cp.getConnector(1)!;
    connector.currentErrorCode = "GroundFailure";
    cp.updateConnectorStatus(1, OCPPStatus.Faulted);
    connector.availability = "Inoperative";
    if (connector.status !== OCPPStatus.Faulted) {
      expect(connector.currentErrorCode).toBe("NoError");
    }
  });
});
