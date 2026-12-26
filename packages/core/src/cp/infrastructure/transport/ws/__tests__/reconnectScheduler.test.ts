import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Logger } from "../../../../shared/Logger";
import { EventEmitter } from "../../../../shared/EventEmitter";
import {
  resolveReconnectPolicy,
  type ReconnectPolicy,
} from "../../../../shared/ReconnectPolicy";
import { ScaledClock, realClock } from "../../../../shared/clock";
import { ReconnectScheduler } from "../reconnectScheduler";

function host(policy: Partial<ReconnectPolicy> = {}) {
  const socket = { close: vi.fn() };
  const h = {
    disposed: false,
    ws: socket as unknown,
    isManualDisconnect: false,
    linkBlockedReason: null as string | null,
    resumeOnLinkRestore: false,
    reconnectTimer: null as ReturnType<typeof setTimeout> | null,
    reconnectAttempts: 0,
    reconnectNotBefore: null as number | null,
    reconnectPolicy: resolveReconnectPolicy({ jitterMs: 0, ...policy }),
    reconnectRandom: () => 0,
    retryBackOff: null,
    pendingReconnectNotice: null as { attempt: number; delayMs: number } | null,
    pendingGaveUp: null as { attempts: number } | null,
    selfRequestedClose: false,
    logger: new Logger(),
    observers: new EventEmitter<never>(),
    connect: vi.fn(),
    runCloseTransaction: vi.fn(),
    stopPingInterval: vi.fn(),
  };
  return { h, socket, scheduler: new ReconnectScheduler(h as never) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

// OCPP 2.0.1 Part 4 §5.4 / 1.6J: after a lost connection the station
// reconnects with a growing back-off.
describe("ReconnectScheduler.attemptReconnect", () => {
  it("waits the policy's delay, announces it, then dials again", () => {
    const { h, scheduler } = host({ baseDelayMs: 1000, maxDelayMs: 8000 });
    scheduler.attemptReconnect();
    expect(h.reconnectAttempts).toBe(1);
    expect(h.pendingReconnectNotice).toEqual({ attempt: 1, delayMs: 1000 });
    expect(h.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(999);
    expect(h.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(h.reconnectTimer).toBeNull();
  });

  it("runs the back-off and a simulated outage on the station's clock (--time-scale)", () => {
    const { h, scheduler } = host({ baseDelayMs: 30_000, maxDelayMs: 30_000 });
    // x60: the 30 s back-off is 500 wall ms.
    (h as { clock?: unknown }).clock = new ScaledClock(60, realClock);
    scheduler.attemptReconnect();
    expect(h.pendingReconnectNotice).toEqual({ attempt: 1, delayMs: 30_000 });
    vi.advanceTimersByTime(499);
    expect(h.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.connect).toHaveBeenCalledTimes(1);

    // A simulated outage of 10 simulated minutes reserves the reconnect for
    // 10 s of wall time, not 600 s.
    h.connect.mockClear();
    scheduler.simulateConnectionLoss(600_000);
    expect(h.reconnectNotBefore).not.toBeNull();
    // The close the outage causes asks for the reconnect.
    scheduler.attemptReconnect();
    expect(h.pendingReconnectNotice?.delayMs).toBeGreaterThan(599_000);
    vi.advanceTimersByTime(9_999);
    expect(h.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.connect).toHaveBeenCalledTimes(1);
  });

  it("doubles the wait on each failed attempt up to the cap", () => {
    const { h, scheduler } = host({ baseDelayMs: 1000, maxDelayMs: 3000 });
    const delays: number[] = [];
    for (let i = 0; i < 4; i++) {
      scheduler.attemptReconnect();
      delays.push(h.pendingReconnectNotice!.delayMs);
    }
    expect(delays).toEqual([1000, 2000, 3000, 3000]);
  });

  it("replaces a pending reconnect timer instead of stacking another", () => {
    const { h, scheduler } = host({
      baseDelayMs: 1000,
      maxDelayMs: 1000,
      mode: "fixed",
    });
    scheduler.attemptReconnect();
    scheduler.attemptReconnect();
    vi.advanceTimersByTime(10_000);
    expect(h.connect).toHaveBeenCalledTimes(1);
  });

  it("gives up after maxAttempts, resets the budget and leaves a notice for the close", () => {
    const { h, scheduler } = host({
      maxAttempts: 2,
      baseDelayMs: 10,
      maxDelayMs: 10,
    });
    scheduler.attemptReconnect();
    vi.advanceTimersByTime(10);
    scheduler.attemptReconnect();
    vi.advanceTimersByTime(10);
    expect(h.connect).toHaveBeenCalledTimes(2);
    scheduler.attemptReconnect();
    expect(h.pendingGaveUp).toEqual({ attempts: 2 });
    expect(h.reconnectAttempts).toBe(0);
    expect(h.pendingReconnectNotice).toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(h.connect).toHaveBeenCalledTimes(2);
  });

  it("never reconnects with maxAttempts 0", () => {
    const { h, scheduler } = host({ maxAttempts: 0 });
    scheduler.attemptReconnect();
    expect(h.pendingGaveUp).toEqual({ attempts: 0 });
    vi.advanceTimersByTime(60_000);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("does nothing while the link is administratively down", () => {
    const { h, scheduler } = host();
    h.linkBlockedReason = "airplane";
    scheduler.attemptReconnect();
    expect(h.reconnectAttempts).toBe(0);
    expect(h.reconnectTimer).toBeNull();
  });

  it("waits for a reconnect reservation when it is later than the back-off, and consumes it", () => {
    const { h, scheduler } = host({
      baseDelayMs: 1000,
      maxDelayMs: 1000,
      mode: "fixed",
    });
    h.reconnectNotBefore = Date.now() + 5_000;
    scheduler.attemptReconnect();
    expect(h.pendingReconnectNotice?.delayMs).toBe(5_000);
    vi.advanceTimersByTime(4_999);
    expect(h.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(h.reconnectNotBefore).toBeNull();
  });

  it("keeps the back-off when the reservation has already passed", () => {
    const { h, scheduler } = host({
      baseDelayMs: 1000,
      maxDelayMs: 1000,
      mode: "fixed",
    });
    h.reconnectNotBefore = Date.now() - 5_000;
    scheduler.attemptReconnect();
    expect(h.pendingReconnectNotice?.delayMs).toBe(1000);
  });
});

describe("ReconnectScheduler.simulateConnectionLoss", () => {
  it("announces the fault, reserves the reconnect time, closes the socket without marking it manual", () => {
    const { h, socket, scheduler } = host();
    const order: string[] = [];
    h.observers.on("simulatedDisconnect", () => order.push("announce"));
    h.runCloseTransaction.mockImplementation(() =>
      order.push("close-transaction"),
    );
    socket.close.mockImplementation(() => order.push("socket-close"));
    scheduler.simulateConnectionLoss(7_000, "rule-1", "manual-disconnect");
    expect(order).toEqual(["announce", "close-transaction", "socket-close"]);
    expect(h.reconnectNotBefore).toBe(Date.now() + 7_000);
    expect(h.runCloseTransaction).toHaveBeenCalledWith("simulated");
    expect(h.selfRequestedClose).toBe(true);
    expect(h.isManualDisconnect).toBe(false);
    expect(h.ws).toBeNull();
    expect(h.stopPingInterval).toHaveBeenCalled();
  });

  it("does nothing once the transport is disposed", () => {
    const { h, socket, scheduler } = host();
    h.disposed = true;
    scheduler.simulateConnectionLoss(1_000);
    expect(socket.close).not.toHaveBeenCalled();
    expect(h.reconnectNotBefore).toBeNull();
  });
});

describe("ReconnectScheduler.setLinkBlocked (#930)", () => {
  it("takes the link down: closes the socket as a simulated outage and resets the budget", () => {
    const { h, socket, scheduler } = host();
    h.reconnectAttempts = 4;
    h.reconnectNotBefore = 123;
    scheduler.setLinkBlocked("no signal");
    expect(h.linkBlockedReason).toBe("no signal");
    expect(h.runCloseTransaction).toHaveBeenCalledWith("simulated");
    expect(socket.close).toHaveBeenCalled();
    expect(h.ws).toBeNull();
    expect(h.reconnectAttempts).toBe(0);
    expect(h.reconnectNotBefore).toBeNull();
    expect(h.resumeOnLinkRestore).toBe(true);
  });

  it("cancels a pending reconnect timer and still resumes when the link returns", () => {
    const { h, scheduler } = host();
    h.ws = null;
    h.reconnectTimer = setTimeout(() => h.connect(), 5_000);
    scheduler.setLinkBlocked("no signal");
    vi.advanceTimersByTime(10_000);
    expect(h.connect).not.toHaveBeenCalled();
    scheduler.setLinkBlocked(null);
    expect(h.connect).toHaveBeenCalledTimes(1);
  });

  it("dials again on restore only when a connection was wanted", () => {
    const wanted = host();
    wanted.scheduler.setLinkBlocked("x");
    wanted.scheduler.setLinkBlocked(null);
    expect(wanted.h.connect).toHaveBeenCalledTimes(1);
    expect(wanted.h.resumeOnLinkRestore).toBe(false);

    const never = host();
    never.h.ws = null;
    never.scheduler.setLinkBlocked("x");
    never.scheduler.setLinkBlocked(null);
    expect(never.h.connect).not.toHaveBeenCalled();

    const manual = host();
    manual.h.isManualDisconnect = true;
    manual.scheduler.setLinkBlocked("x");
    manual.scheduler.setLinkBlocked(null);
    expect(manual.h.connect).not.toHaveBeenCalled();
  });

  it("ignores a repeat of the same state and a disposed transport", () => {
    const { h, scheduler } = host();
    scheduler.setLinkBlocked("x");
    h.runCloseTransaction.mockClear();
    scheduler.setLinkBlocked("x");
    expect(h.runCloseTransaction).not.toHaveBeenCalled();
    scheduler.setLinkBlocked(null);
    h.connect.mockClear();
    scheduler.setLinkBlocked(null);
    expect(h.connect).not.toHaveBeenCalled();
    h.disposed = true;
    scheduler.setLinkBlocked("again");
    expect(h.linkBlockedReason).toBeNull();
  });

  it("restores with a fresh attempt budget", () => {
    const { h, scheduler } = host();
    scheduler.setLinkBlocked("x");
    h.reconnectAttempts = 9;
    scheduler.setLinkBlocked(null);
    expect(h.reconnectAttempts).toBe(0);
  });
});
