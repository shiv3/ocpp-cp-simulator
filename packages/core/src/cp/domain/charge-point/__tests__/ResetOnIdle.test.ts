import { describe, expect, it, vi } from "vitest";

import { Logger } from "../../../shared/Logger";
import { VirtualClock } from "../../../shared/clock";
import { StationTimers } from "../../services/StationTimers";
import type { Connector } from "../../connector/Connector";
import { StationTopology } from "../../topology/StationTopology";
import type { Outbox } from "../../transport/Outbox";
import type { ConfigurationStore } from "../ConfigurationStore";
import type { CsmsUrlChange } from "../CsmsUrlChange";
import type { IdentityRename } from "../IdentityRename";
import { ResetOnIdle } from "../ResetOnIdle";

function connector(id: number, busy: boolean): Connector {
  return {
    id,
    transaction: busy ? { id: 100 + id } : null,
    hasRunningTransaction: busy,
  } as unknown as Connector;
}

function setup(
  opts: {
    busy?: number[];
    version?: string;
    securityProfile?: number;
    soap?: boolean;
    renamePending?: boolean;
  } = {},
) {
  const busy = new Set(opts.busy ?? []);
  const connectors = new Map<number, Connector>(
    [1, 2].map((id) => [id, connector(id, busy.has(id))]),
  );
  const calls: string[] = [];
  const chargePoint = {
    id: "CP-1",
    connectors,
    getConnector: (id: number) => connectors.get(id),
    topology: StationTopology.identity(2),
    boot: vi.fn((reason?: string) => void calls.push(`boot:${reason}`)),
    reset: vi.fn((reason?: string) => void calls.push(`reset:${reason}`)),
    resetEvse: vi.fn((id: number) => void calls.push(`resetEvse:${id}`)),
    stopTransaction: vi.fn(
      (c: Connector, reason: string) =>
        void calls.push(`stop:${c.id}:${reason}`),
    ),
    isSoapChargePoint: () => opts.soap ?? false,
  };
  const publish = vi.fn();
  const applyPendingAtReboot = vi.fn(() => {
    if (opts.renamePending) {
      calls.push("rename");
      return true;
    }
    return false;
  });
  const markStartupEventPending = vi.fn();
  const assertPowered = vi.fn();
  const reset = new ResetOnIdle({
    chargePoint: chargePoint as never,
    connectors: () => connectors,
    configuration: () =>
      ({
        getInteger: () => opts.securityProfile ?? 0,
      }) as unknown as ConfigurationStore,
    logger: () => new Logger(),
    timers: () => new StationTimers(new VirtualClock({ start: 0 })),
    engine: () => undefined as never,
    ocppVersion: () => opts.version ?? "OCPP-2.0.1",
    outbox: () =>
      ({
        publish,
        onTransactionCallSettled: () => false,
      }) as unknown as Outbox,
    assertPowered,
    identityRename: () =>
      ({ applyPendingAtReboot }) as unknown as IdentityRename,
    csmsUrlChange: () =>
      ({ applyPendingAtReboot: () => false }) as unknown as CsmsUrlChange,
    restartOnNextOpen: vi.fn(),
    markStartupEventPending,
  });
  const endTransaction = (id: number) => {
    connectors.set(id, connector(id, false));
  };
  return {
    reset,
    calls,
    publish,
    markStartupEventPending,
    assertPowered,
    endTransaction,
  };
}

// 2.0.1 B12.FR.01: Reset OnIdle with a transaction ongoing is answered
// Scheduled and the station resets after the transactions have ended;
// B12.FR.03 / B12.FR.07 name which transactions it waits for.
describe("ResetOnIdle: scheduled resets (B12.FR.01, FR.03, FR.07)", () => {
  it("resets at once when nothing targeted is busy", () => {
    const { reset, calls } = setup();
    reset.scheduleResetOnIdle();
    expect(calls).toEqual(["boot:ScheduledReset"]);
  });

  it("waits for the last transaction of the station, then boots once", () => {
    const { reset, calls, endTransaction } = setup({ busy: [1, 2] });
    reset.scheduleResetOnIdle();
    expect(calls).toEqual([]);
    endTransaction(1);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual([]);
    endTransaction(2);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["boot:ScheduledReset"]);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["boot:ScheduledReset"]);
  });

  it("waits only for the targeted EVSE and resets only that EVSE (B12.FR.07)", () => {
    const { reset, calls, endTransaction } = setup({ busy: [1, 2] });
    reset.scheduleResetOnIdle(2);
    endTransaction(1);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual([]);
    endTransaction(2);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["resetEvse:2"]);
  });

  it("runs an EVSE reset at once when only another EVSE is busy", () => {
    const { reset, calls } = setup({ busy: [1] });
    reset.scheduleResetOnIdle(2);
    expect(calls).toEqual(["resetEvse:2"]);
  });

  it("lets a station-wide reset subsume an EVSE reset that became runnable with it", () => {
    const { reset, calls, endTransaction } = setup({ busy: [1, 2] });
    reset.scheduleResetOnIdle(1);
    reset.scheduleResetOnIdle();
    endTransaction(1);
    endTransaction(2);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["boot:ScheduledReset"]);
  });

  it("keeps a still-busy reset queued while another one runs", () => {
    const { reset, calls, endTransaction } = setup({ busy: [1, 2] });
    reset.scheduleResetOnIdle(1);
    reset.scheduleResetOnIdle(2);
    endTransaction(1);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["resetEvse:1"]);
    endTransaction(2);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["resetEvse:1", "resetEvse:2"]);
  });

  it("resets an EVSE once even when it was scheduled twice", () => {
    const { reset, calls, endTransaction } = setup({ busy: [1] });
    reset.scheduleResetOnIdle(1);
    reset.scheduleResetOnIdle(1);
    endTransaction(1);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["resetEvse:1"]);
  });

  it("drops every pending reset when an Immediate reset reboots the station", () => {
    const { reset, calls, endTransaction } = setup({ busy: [1, 2] });
    reset.scheduleResetOnIdle(1);
    reset.scheduleResetOnIdle();
    reset.cancelPendingResetsOnIdle();
    endTransaction(1);
    endTransaction(2);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual([]);
  });

  it("drops only the pending resets of one EVSE when told which", () => {
    const { reset, calls, endTransaction } = setup({ busy: [1, 2] });
    reset.scheduleResetOnIdle(1);
    reset.scheduleResetOnIdle(2);
    reset.cancelPendingResetsOnIdle(1);
    endTransaction(1);
    endTransaction(2);
    reset.runPendingResetOnIdle();
    expect(calls).toEqual(["resetEvse:2"]);
  });

  it("hands a station-wide scheduled reset to a pending identity rename instead of rebooting", () => {
    const { reset, calls } = setup({ renamePending: true });
    reset.scheduleResetOnIdle();
    expect(calls).toEqual(["rename"]);
  });
});

// 2.0.1 B12.FR.04 / 1.6 §5.14: a Hard reset restarts the station, a Soft one
// reboots the software; either ends the running transactions first (1.6
// stop reasons HardReset / SoftReset).
describe("ResetOnIdle.applyRemoteReset", () => {
  it("stops each running transaction with the matching reason, then resets hard", () => {
    const { reset, calls, markStartupEventPending, assertPowered } = setup({
      busy: [2],
    });
    reset.applyRemoteReset("Hard");
    expect(assertPowered).toHaveBeenCalled();
    expect(markStartupEventPending).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["stop:2:HardReset", "reset:RemoteReset"]);
  });

  it("boots again on a Soft reset", () => {
    const { reset, calls } = setup({ busy: [1] });
    reset.applyRemoteReset("Soft");
    expect(calls).toEqual(["stop:1:SoftReset", "boot:RemoteReset"]);
  });

  it("ignores a SOAP reset for a station that is not a SOAP charge point", () => {
    const { reset, calls } = setup({ busy: [1], soap: false });
    reset.applyRemoteReset("Hard", "ocpp15-soap");
    expect(calls).toEqual([]);
  });

  it("honours a SOAP reset for a SOAP charge point", () => {
    const { reset, calls } = setup({ soap: true });
    reset.applyRemoteReset("Hard", "ocpp15-soap");
    expect(calls).toEqual(["reset:RemoteReset"]);
  });

  it("queues a ResetOrReboot security event on 1.6J at security profile 1 or higher only", () => {
    const withProfile = setup({ version: "OCPP-1.6J", securityProfile: 1 });
    withProfile.reset.applyRemoteReset("Soft");
    expect(withProfile.publish).toHaveBeenCalledWith({
      kind: "securityEventQueued",
      type: "ResetOrReboot",
      techInfo: "SoftReset",
    });
    const noProfile = setup({ version: "OCPP-1.6J", securityProfile: 0 });
    noProfile.reset.applyRemoteReset("Soft");
    expect(noProfile.publish).not.toHaveBeenCalled();
    const twoOne = setup({ version: "OCPP-2.0.1", securityProfile: 3 });
    twoOne.reset.applyRemoteReset("Soft");
    expect(twoOne.publish).not.toHaveBeenCalled();
  });

  it("applies a pending identity instead of rebooting this instance", () => {
    const { reset, calls } = setup({ renamePending: true });
    reset.applyRemoteReset("Hard");
    expect(calls).toEqual(["rename"]);
  });
});
