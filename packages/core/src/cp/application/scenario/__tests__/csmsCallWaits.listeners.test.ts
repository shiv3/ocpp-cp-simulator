import { describe, expect, it } from "vitest";
import { waitForCsmsCall, waitForCsmsCallReplacing } from "../csmsCallWaits";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import { drainMicrotasks } from "../../../shared/clock";

// waitForCsmsCall / waitForCsmsCallReplacing (doc comments in
// csmsCallWaits.ts): the wait listens to `incomingCallReceived` and
// `disconnected` only while it is open. The release on a matching call and
// the payload condition are covered at node level in csmsCallTrigger.test.ts;
// this file pins the listener lifecycle and the fail-fast paths.

type Listener = (data: never) => void;

function fakeChargePoint(
  opts: { canReceive?: boolean; soap?: boolean; version?: string } = {},
) {
  const listeners = new Map<string, Set<Listener>>();
  const events = {
    on(name: string, fn: Listener) {
      let set = listeners.get(name);
      if (!set) listeners.set(name, (set = new Set()));
      set.add(fn);
      return () => events.off(name, fn);
    },
    off(name: string, fn: Listener) {
      listeners.get(name)?.delete(fn);
    },
    emit(name: string, data?: unknown) {
      for (const fn of [...(listeners.get(name) ?? [])])
        (fn as (d: unknown) => void)(data);
    },
  };
  const cp = {
    events,
    ocppVersion: opts.version ?? "OCPP-1.6J",
    canReceiveCsmsCall: () => opts.canReceive ?? true,
    isSoapChargePoint: () => opts.soap ?? false,
  } as unknown as ChargePoint;
  const count = (name: string) => listeners.get(name)?.size ?? 0;
  return { cp, events, count };
}

async function settled(p: Promise<unknown>): Promise<string> {
  let state = "pending";
  p.then(
    () => (state = "resolved"),
    () => (state = "rejected"),
  );
  await drainMicrotasks();
  return state;
}

describe("waitForCsmsCall listener lifecycle", () => {
  it("removes both listeners once the call it waits for arrives", async () => {
    const { cp, events, count } = fakeChargePoint();
    const wait = waitForCsmsCall(cp, "Reset");
    expect(count("incomingCallReceived")).toBe(1);
    expect(count("disconnected")).toBe(1);
    events.emit("incomingCallReceived", { action: "Heartbeat", payload: {} });
    expect(count("incomingCallReceived")).toBe(1);
    events.emit("incomingCallReceived", {
      action: "Reset",
      payload: { type: "Soft" },
    });
    await expect(wait.promise).resolves.toEqual({
      action: "Reset",
      payload: { type: "Soft" },
    });
    expect(count("incomingCallReceived")).toBe(0);
    expect(count("disconnected")).toBe(0);
  });

  it("a payload value may be a $match matcher (captures by operator, not equality)", async () => {
    const { cp, events } = fakeChargePoint();
    const wait = waitForCsmsCall(cp, "ChangeConfiguration", {
      key: "ConnectorSwitch3to1PhaseSupported",
      value: { $match: { includes: "Power" } },
    });
    events.emit("incomingCallReceived", {
      action: "ChangeConfiguration",
      payload: { key: "ConnectorSwitch3to1PhaseSupported", value: "Energy" },
    });
    expect(await settled(wait.promise)).toBe("pending");
    events.emit("incomingCallReceived", {
      action: "ChangeConfiguration",
      payload: {
        key: "ConnectorSwitch3to1PhaseSupported",
        value: "Power.Offered,Energy",
      },
    });
    expect(await settled(wait.promise)).toBe("resolved");
  });

  it("an absent key is matched by exists: false", async () => {
    const { cp, events } = fakeChargePoint();
    const wait = waitForCsmsCall(cp, "GetConfiguration", {
      key: { $match: { exists: false } },
    });
    events.emit("incomingCallReceived", {
      action: "GetConfiguration",
      payload: { key: ["A"] },
    });
    expect(await settled(wait.promise)).toBe("pending");
    events.emit("incomingCallReceived", {
      action: "GetConfiguration",
      payload: {},
    });
    expect(await settled(wait.promise)).toBe("resolved");
  });

  it("a disconnect rejects the wait and removes both listeners", async () => {
    const { cp, events, count } = fakeChargePoint();
    const wait = waitForCsmsCall(cp, "Reset");
    events.emit("disconnected");
    await expect(wait.promise).rejects.toThrow(
      "Disconnected while waiting for CSMS call Reset",
    );
    expect(count("incomingCallReceived")).toBe(0);
    expect(count("disconnected")).toBe(0);
  });

  it("cancel() removes both listeners and a later matching call no longer settles the wait", async () => {
    const { cp, events, count } = fakeChargePoint();
    const wait = waitForCsmsCall(cp, "Reset", { type: "Hard" });
    wait.cancel();
    expect(count("incomingCallReceived")).toBe(0);
    expect(count("disconnected")).toBe(0);
    events.emit("incomingCallReceived", {
      action: "Reset",
      payload: { type: "Hard" },
    });
    events.emit("disconnected");
    expect(await settled(wait.promise)).toBe("pending");
    // cancelling twice is harmless
    wait.cancel();
  });

  it("a call whose payload does not match leaves the listeners in place (#240)", async () => {
    const { cp, events, count } = fakeChargePoint();
    const wait = waitForCsmsCall(cp, "Reset", { type: "Hard" });
    events.emit("incomingCallReceived", {
      action: "Reset",
      payload: { type: "Soft" },
    });
    expect(await settled(wait.promise)).toBe("pending");
    expect(count("incomingCallReceived")).toBe(1);
    expect(count("disconnected")).toBe(1);
    wait.cancel();
  });

  it("fails at once, without listening, when the transport cannot receive the call", async () => {
    const { cp, count } = fakeChargePoint({ canReceive: false });
    const wait = waitForCsmsCall(cp, "Reset");
    expect(count("incomingCallReceived")).toBe(0);
    expect(count("disconnected")).toBe(0);
    await expect(wait.promise).rejects.toThrow(/would wait forever/);
  });
});

describe("waitForCsmsCallReplacing fail-fast paths", () => {
  const connector = { id: 1 } as unknown as Connector;
  const replace = { scenarioId: "s", nodeId: "n" } as never;

  // Doc comment: SOAP stations have no behavior registry in front of their
  // handlers, so the wait fails instead of falling back to the default.
  it("a SOAP station fails with a message naming the version", async () => {
    const { cp } = fakeChargePoint({ soap: true, version: "OCPP-1.6S" });
    const wait = waitForCsmsCallReplacing(
      cp,
      connector,
      "Reset",
      undefined,
      replace,
      new Map(),
    );
    await expect(wait.promise).rejects.toThrow(
      'behavior "replace" needs an OCPP-J station; OCPP-1.6S is SOAP',
    );
  });

  it("a transport that cannot receive the call fails without arming a rule", async () => {
    const { cp, count } = fakeChargePoint({ canReceive: false });
    const wait = waitForCsmsCallReplacing(
      cp,
      connector,
      "Reset",
      undefined,
      replace,
      new Map(),
    );
    await expect(wait.promise).rejects.toThrow(/would wait forever/);
    expect(count("disconnected")).toBe(0);
  });
});
