import { describe, expect, it } from "vitest";

import { ScenarioExecutor } from "../ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import type { ScenarioDefinition } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { newChargePoint } from "../../../../test/newChargePoint";

function timeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function waitUntil(predicate: () => boolean, ms = 500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > ms) {
      throw new Error("Timed out waiting for predicate");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function triggerScenario(action: string, timeoutSec = 0): ScenarioDefinition {
  const now = new Date().toISOString();
  return {
    id: `test-csms-call-trigger-${action}`,
    name: `csmsCallTrigger ${action}`,
    targetType: "connector",
    targetId: 1,
    trigger: { type: "manual" },
    defaultExecutionMode: "oneshot",
    enabled: true,
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: "start-1",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start", triggerOn: "connect" },
      },
      {
        id: "wait-call",
        type: ScenarioNodeType.CSMS_CALL_TRIGGER,
        position: { x: 0, y: 100 },
        data: { label: `Wait for ${action}`, action, timeout: timeoutSec },
      },
      {
        id: "end-1",
        type: ScenarioNodeType.END,
        position: { x: 0, y: 200 },
        data: { label: "End" },
      },
    ],
    edges: [
      { id: "e1", source: "start-1", target: "wait-call" },
      { id: "e2", source: "wait-call", target: "end-1" },
    ],
  };
}

describe("csmsCallTrigger node (issue #110)", () => {
  it("parks until the matching incoming call arrives, ignores others", async () => {
    const cp = newChargePoint("CP-TRIG-RESET");
    const connector = cp.getConnector(1)!;
    const executor = new ScenarioExecutor(
      triggerScenario("Reset"),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    const execution = executor.start();

    try {
      // Wait for the csmsCallTrigger node to attach its listener before firing events
      await waitUntil(
        () => cp.events.listenerCount("incomingCallReceived") > 0,
      );

      // parked: a non-matching action must not release it
      cp.notifyIncomingCall("GetConfiguration", {});
      await new Promise((resolve) => setTimeout(resolve, 50));
      let done = false;
      void execution.then(() => (done = true));
      // Yield to microtasks to allow the then callback to fire if the promise has resolved
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(done).toBe(false);

      cp.notifyIncomingCall("Reset", { type: "Hard" });
      await timeout(execution, 1000);
    } finally {
      executor.stop();
      await timeout(
        execution.catch(() => undefined),
        500,
      ).catch(() => undefined);
    }
  });

  it("rejects when the timeout elapses without a matching call", async () => {
    const cp = newChargePoint("CP-TRIG-TIMEOUT");
    const connector = cp.getConnector(1)!;
    const errors: Error[] = [];
    const callbacks = {
      ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
      onError: (e: Error) => errors.push(e),
    };
    const executor = new ScenarioExecutor(
      triggerScenario("ClearCache", 1),
      callbacks,
    );

    await timeout(executor.start(), 3000);
    expect(
      errors.some((e) =>
        /Timeout waiting for CSMS call ClearCache/.test(e.message),
      ),
    ).toBe(true);
  });
});

function payloadTriggerScenario(
  action: string,
  payload: Record<string, unknown> | unknown,
  timeoutSec = 0,
): ScenarioDefinition {
  const base = triggerScenario(action, timeoutSec);
  return {
    ...base,
    id: `${base.id}-payload`,
    nodes: base.nodes.map((n) =>
      n.id === "wait-call" ? { ...n, data: { ...n.data, payload } } : n,
    ),
  };
}

describe("csmsCallTrigger payload condition (issue #240)", () => {
  it("ignores right-action calls whose payload does not match, releases on match", async () => {
    const cp = newChargePoint("CP-TRIG-PAYLOAD");
    const connector = cp.getConnector(1)!;
    const executor = new ScenarioExecutor(
      payloadTriggerScenario("ChangeConfiguration", {
        key: "HeartbeatInterval",
      }),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    const execution = executor.start();
    try {
      await waitUntil(
        () => cp.events.listenerCount("incomingCallReceived") > 0,
      );

      // Right action, wrong payload: must NOT release (and must keep listening).
      cp.notifyIncomingCall("ChangeConfiguration", {
        key: "MeterValueSampleInterval",
        value: "5",
      });
      await new Promise((r) => setTimeout(r, 50));
      let done = false;
      void execution.then(() => (done = true));
      await new Promise((r) => setTimeout(r, 0));
      expect(done).toBe(false);

      // Matching subset (extra keys ignored) releases the wait.
      cp.notifyIncomingCall("ChangeConfiguration", {
        key: "HeartbeatInterval",
        value: "30",
      });
      await timeout(execution, 1000);
    } finally {
      executor.stop();
      await timeout(
        execution.catch(() => undefined),
        500,
      ).catch(() => undefined);
    }
  });

  it("mentions the payload condition in the timeout error", async () => {
    const cp = newChargePoint("CP-TRIG-PAYLOAD-TO");
    const connector = cp.getConnector(1)!;
    const errors: Error[] = [];
    const callbacks = {
      ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
      onError: (e: Error) => errors.push(e),
    };
    const executor = new ScenarioExecutor(
      payloadTriggerScenario("ClearCache", { x: 1 }, 1),
      callbacks,
    );
    await timeout(executor.start(), 3000);
    expect(
      errors.some((e) =>
        /Timeout waiting for CSMS call ClearCache matching payload \(1s\)/.test(
          e.message,
        ),
      ),
    ).toBe(true);
  });

  it("fails fast when the payload condition is not a plain object", async () => {
    const cp = newChargePoint("CP-TRIG-PAYLOAD-BAD");
    const connector = cp.getConnector(1)!;
    const errors: Error[] = [];
    const callbacks = {
      ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
      onError: (e: Error) => errors.push(e),
    };
    const executor = new ScenarioExecutor(
      payloadTriggerScenario("Reset", ["not", "an", "object"]),
      callbacks,
    );
    await timeout(executor.start(), 2000);
    expect(
      errors.some((e) =>
        /payload condition must be a JSON object/.test(e.message),
      ),
    ).toBe(true);
  });

  it("fails fast on a malformed $match matcher in the payload condition", async () => {
    const cp = newChargePoint("CP-TRIG-MATCH-BAD");
    const connector = cp.getConnector(1)!;
    const errors: Error[] = [];
    const callbacks = {
      ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
      onError: (e: Error) => errors.push(e),
    };
    const executor = new ScenarioExecutor(
      payloadTriggerScenario("Reset", { type: { $match: { nope: 1 } } }),
      callbacks,
    );
    await timeout(executor.start(), 2000);
    expect(errors.some((e) => /csmsCallTrigger\(Reset\)/.test(e.message))).toBe(
      true,
    );
  });

  it("#349: a node spelled in 1.6 releases on the 2.0.1 CALL of the same action", async () => {
    const cp = newChargePoint("CP-TRIG-201", { version: "OCPP-2.0.1" });
    const connector = cp.getConnector(1)!;
    const executor = new ScenarioExecutor(
      triggerScenario("RemoteStartTransaction"),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    const execution = executor.start();

    try {
      await waitUntil(
        () => cp.events.listenerCount("incomingCallReceived") > 0,
      );
      // A different action, in the 2.0.1 spelling, leaves the node parked.
      cp.notifyIncomingCall("RequestStopTransaction", { transactionId: "t" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      let done = false;
      void execution.then(() => (done = true));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(done).toBe(false);

      // The 2.0.1 wire name of the awaited 1.6 action releases it.
      cp.notifyIncomingCall("RequestStartTransaction", { evseId: 1 });
      await timeout(execution, 1000);
    } finally {
      executor.stop();
      await timeout(
        execution.catch(() => undefined),
        500,
      ).catch(() => undefined);
    }
  });

  it("#349: on a 1.6 station a folded pair stays two distinct messages", async () => {
    const cp = newChargePoint("CP-TRIG-16-FOLD");
    const connector = cp.getConnector(1)!;
    const executor = new ScenarioExecutor(
      triggerScenario("TriggerMessage"),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    const execution = executor.start();
    try {
      await waitUntil(
        () => cp.events.listenerCount("incomingCallReceived") > 0,
      );
      // ExtendedTriggerMessage is its own 1.6 Whitepaper message; the node
      // named TriggerMessage must not release on it.
      cp.notifyIncomingCall("ExtendedTriggerMessage", {
        requestedMessage: "Heartbeat",
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      let done = false;
      void execution.then(() => (done = true));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(done).toBe(false);
      cp.notifyIncomingCall("TriggerMessage", {
        requestedMessage: "Heartbeat",
      });
      await timeout(execution, 1000);
    } finally {
      executor.stop();
      await timeout(
        execution.catch(() => undefined),
        500,
      ).catch(() => undefined);
    }
  });
});

function scopedTriggerScenario(
  action: string,
  scope: Record<string, unknown>,
  timeoutSec = 0,
): ScenarioDefinition {
  const base = triggerScenario(action, timeoutSec);
  return {
    ...base,
    id: `${base.id}-scoped`,
    nodes: base.nodes.map((n) =>
      n.id === "wait-call" ? { ...n, data: { ...n.data, ...scope } } : n,
    ),
  };
}

describe("csmsCallTrigger connector scope", () => {
  it("a call for another connector does not release a wait scoped to connector 1", async () => {
    const cp = newChargePoint("CP-TRIG-SCOPE");
    const connector = cp.getConnector(1)!;
    const executor = new ScenarioExecutor(
      scopedTriggerScenario("UnlockConnector", { connectorId: 1 }),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    const execution = executor.start();
    try {
      await waitUntil(
        () => cp.events.listenerCount("incomingCallReceived") > 0,
      );
      cp.notifyIncomingCall("UnlockConnector", { connectorId: 2 });
      await new Promise((r) => setTimeout(r, 50));
      let done = false;
      void execution.then(() => (done = true));
      await new Promise((r) => setTimeout(r, 0));
      expect(done).toBe(false);

      cp.notifyIncomingCall("UnlockConnector", { connectorId: 1 });
      await timeout(execution, 1000);
    } finally {
      executor.stop();
      await timeout(
        execution.catch(() => undefined),
        500,
      ).catch(() => undefined);
    }
  });

  it("an EVSE scope reads evseId and evse.id", async () => {
    const cp = newChargePoint("CP-TRIG-SCOPE-EVSE", {
      version: "OCPP-2.0.1",
    });
    const connector = cp.getConnector(1)!;
    const executor = new ScenarioExecutor(
      scopedTriggerScenario("TriggerMessage", { evseId: 1 }),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    const execution = executor.start();
    try {
      await waitUntil(
        () => cp.events.listenerCount("incomingCallReceived") > 0,
      );
      cp.notifyIncomingCall("TriggerMessage", {
        requestedMessage: "StatusNotification",
        evse: { id: 2 },
      });
      cp.notifyIncomingCall("TriggerMessage", {
        requestedMessage: "Heartbeat",
      });
      await new Promise((r) => setTimeout(r, 50));
      let done = false;
      void execution.then(() => (done = true));
      await new Promise((r) => setTimeout(r, 0));
      expect(done).toBe(false);

      cp.notifyIncomingCall("TriggerMessage", {
        requestedMessage: "StatusNotification",
        evse: { id: 1, connectorId: 1 },
      });
      await timeout(execution, 1000);
    } finally {
      executor.stop();
      await timeout(
        execution.catch(() => undefined),
        500,
      ).catch(() => undefined);
    }
  });

  it("refuses a scope with behavior replace instead of ignoring it", async () => {
    const cp = newChargePoint("CP-TRIG-SCOPE-REPLACE");
    const connector = cp.getConnector(1)!;
    const errors: Error[] = [];
    const executor = new ScenarioExecutor(
      scopedTriggerScenario("UnlockConnector", {
        connectorId: 1,
        behavior: "replace",
      }),
      {
        ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
        onError: (e: Error) => errors.push(e),
      },
    );
    await timeout(executor.start(), 1000);
    expect(
      errors.some((e) =>
        /connectorId\/evseId need behavior "observe"/.test(e.message),
      ),
    ).toBe(true);
  });
});
