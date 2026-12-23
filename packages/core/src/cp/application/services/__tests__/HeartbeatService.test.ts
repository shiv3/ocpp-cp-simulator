import { describe, expect, it, vi } from "vitest";

import { VirtualClock } from "../../../shared/clock";
import { Logger } from "../../../shared/Logger";
import { HeartbeatService } from "../HeartbeatService";

function setup() {
  const clock = new VirtualClock();
  const service = new HeartbeatService(new Logger(), clock);
  const send = vi.fn(() => service.notifyOutgoingCall());
  service.setHeartbeatCallback(send);
  return { clock, service, send };
}

// OCPP 1.6 §4.6: the Charge Point sends a Heartbeat.req after a configurable
// time interval, and MAY skip it when another PDU has been sent within the
// interval. Interval 0 as "disabled" is this simulator's convention.
describe("HeartbeatService idle timer", () => {
  it("sends a Heartbeat once an idle interval has passed, and again after each one", async () => {
    const { clock, service, send } = setup();
    service.startHeartbeat(10);
    await clock.advanceBy(9_999);
    expect(send).not.toHaveBeenCalled();
    await clock.advanceBy(1);
    expect(send).toHaveBeenCalledTimes(1);
    await clock.advanceBy(10_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("is pushed back by any other outgoing CALL", async () => {
    const { clock, service, send } = setup();
    service.startHeartbeat(10);
    await clock.advanceBy(8_000);
    service.notifyOutgoingCall();
    await clock.advanceBy(8_000);
    expect(send).not.toHaveBeenCalled();
    await clock.advanceBy(2_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("an interval of 0 disables the heartbeat and cancels a running timer", async () => {
    const { clock, service, send } = setup();
    service.startHeartbeat(5);
    service.startHeartbeat(0);
    expect(service.intervalSeconds).toBe(0);
    await clock.advanceBy(60_000);
    expect(send).not.toHaveBeenCalled();
    service.notifyOutgoingCall();
    await clock.advanceBy(60_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("floors a fractional interval and treats a negative one as disabled", () => {
    const { service } = setup();
    service.startHeartbeat(7.9);
    expect(service.intervalSeconds).toBe(7);
    service.startHeartbeat(-3);
    expect(service.intervalSeconds).toBe(0);
  });

  it("restarting with a new interval replaces the old timer", async () => {
    const { clock, service, send } = setup();
    service.startHeartbeat(100);
    service.startHeartbeat(5);
    await clock.advanceBy(5_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stopHeartbeat clears the interval and the timer", async () => {
    const { clock, service, send } = setup();
    service.startHeartbeat(5);
    service.stopHeartbeat();
    expect(service.intervalSeconds).toBe(0);
    await clock.advanceBy(20_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("cleanup stops the timer but keeps the callback, so a reconnect can restart it", async () => {
    const { clock, service, send } = setup();
    service.startHeartbeat(5);
    service.cleanup();
    await clock.advanceBy(20_000);
    expect(send).not.toHaveBeenCalled();
    service.startHeartbeat(5);
    await clock.advanceBy(5_000);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("HeartbeatService state", () => {
  it("reports the interval and the last send to subscribers", () => {
    const { clock, service } = setup();
    const seen: Array<{ intervalSeconds: number; lastSentAt: Date | null }> =
      [];
    service.events.on("stateChange", (s) => seen.push(s));
    service.startHeartbeat(30);
    service.markHeartbeatSent();
    expect(service.lastSentAt?.getTime()).toBe(clock.now());
    expect(seen).toEqual([
      { intervalSeconds: 30, lastSentAt: null },
      { intervalSeconds: 30, lastSentAt: new Date(clock.now()) },
    ]);
    service.stopHeartbeat();
    expect(seen.at(-1)?.intervalSeconds).toBe(0);
  });

  it("logs an error instead of throwing when no callback is installed", () => {
    const logger = new Logger();
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const service = new HeartbeatService(logger, new VirtualClock());
    expect(() => service.sendHeartbeat()).not.toThrow();
    expect(error).toHaveBeenCalled();
  });
});
