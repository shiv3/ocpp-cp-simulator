import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import type { Outbox } from "../../transport/Outbox";
import { OCPPStatus } from "../../types/OcppTypes";
import { makeChargePoint } from "./chargePointFixtures";

/**
 * OCPP 1.6 §9.1.20 MinimumStatusDuration: "The minimum duration that a
 * Charge Point or Connector status is stable before a StatusNotification.req
 * PDU is sent"; §4.9: the Charge Point MAY omit a StatusNotification.req for a
 * status that was active for less time, and sends the others once the
 * duration has passed. 0 (the default) sends at once.
 */

function observe(cp: ChargePoint) {
  const outbox = (cp as unknown as { _outbox: Outbox })._outbox;
  const sent = vi.fn(
    (_connectorId: number, _status: OCPPStatus, _details?: unknown): void =>
      undefined,
  );
  const publish = outbox.publish.bind(outbox) as (event: unknown) => void;
  vi.spyOn(outbox, "publish").mockImplementation(((event: {
    kind: string;
    connectorId?: number;
    status?: OCPPStatus;
    details?: unknown;
  }) => {
    if (event.kind !== "connectorStatus") return publish(event);
    sent(
      event.connectorId as number,
      event.status as OCPPStatus,
      event.details,
    );
  }) as never);
  return (connectorId: number) =>
    sent.mock.calls
      .filter(([id]) => id === connectorId)
      .map(([, status]) => status);
}

describe("MinimumStatusDuration (1.6 §9.1.20, §4.9)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends every status change at once while it is 0", () => {
    const cp = makeChargePoint();
    const statuses = observe(cp);
    cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    expect(statuses(1)).toEqual([OCPPStatus.Preparing, OCPPStatus.Available]);
  });

  it("sends a status only once it was stable for the duration, omitting shorter ones", () => {
    vi.useFakeTimers();
    const cp = makeChargePoint();
    cp.configuration.applyChange("MinimumStatusDuration", "5");
    const statuses = observe(cp);

    cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    vi.advanceTimersByTime(2_000);
    cp.updateConnectorStatus(1, OCPPStatus.SuspendedEV);
    vi.advanceTimersByTime(2_000);
    expect(statuses(1)).toEqual([]);
    cp.updateConnectorStatus(1, OCPPStatus.Charging);
    vi.advanceTimersByTime(4_999);
    expect(statuses(1)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(statuses(1)).toEqual([OCPPStatus.Charging]);
  });

  it("sends nothing when the status returns to the one last sent", () => {
    vi.useFakeTimers();
    const cp = makeChargePoint();
    cp.configuration.applyChange("MinimumStatusDuration", "5");
    const statuses = observe(cp);
    cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    vi.advanceTimersByTime(5_000);
    expect(statuses(1)).toEqual([OCPPStatus.Preparing]);

    cp.updateConnectorStatus(1, OCPPStatus.Available);
    vi.advanceTimersByTime(1_000);
    cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    vi.advanceTimersByTime(10_000);
    expect(statuses(1)).toEqual([OCPPStatus.Preparing]);
  });

  it("drops a held status and what was reported when the connection ends", () => {
    vi.useFakeTimers();
    const cp = makeChargePoint();
    cp.configuration.applyChange("MinimumStatusDuration", "5");
    const statuses = observe(cp);
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    vi.advanceTimersByTime(5_000);
    expect(statuses(1)).toEqual([OCPPStatus.Available]);
    cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    cp.disconnect();
    vi.advanceTimersByTime(10_000);
    expect(statuses(1)).toEqual([OCPPStatus.Available]);

    // The next connection reports again, also a status reported before.
    cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    vi.advanceTimersByTime(5_000);
    expect(statuses(1)).toEqual([OCPPStatus.Available, OCPPStatus.Available]);
  });

  it("answers a TriggerMessage(StatusNotification) at once", () => {
    vi.useFakeTimers();
    const cp = makeChargePoint();
    cp.configuration.applyChange("MinimumStatusDuration", "5");
    const statuses = observe(cp);
    cp.sendCurrentStatusNotification(1);
    expect(statuses(1)).toHaveLength(1);
  });

  it("does not apply to OCPP 2.x, which has no such variable", () => {
    const cp = makeChargePoint({ ocppVersion: "OCPP-2.0.1" });
    cp.configuration.applyChange("MinimumStatusDuration", "5");
    const statuses = observe(cp);
    cp.updateConnectorStatus(1, OCPPStatus.Unavailable);
    expect(statuses(1)).toEqual([OCPPStatus.Unavailable]);
  });
});
