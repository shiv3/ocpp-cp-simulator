import { describe, expect, it } from "vitest";

import { OCPPAction } from "../../../../domain/types/OcppTypes";
import {
  QUEUED_ON_OCPP16,
  RequestHistory,
  UNKNOWN_TRANSACTION_ID,
  applyStartOutcome,
  isCriticalSecurityEventCall,
  isRetriedOnCallError,
  isStartRequestOf,
  isTransactionRelated,
  requestConnectorId,
  startKey,
  type OCPPRequest,
  type SerialEntry,
  type StartRef,
} from "../outboundRequestsV16";

const ref: StartRef = {
  connectorId: 2,
  idTag: "TAG",
  startedAt: "2026-01-01T00:00:00Z",
};

function entry(
  over: Omit<Partial<SerialEntry>, "payload"> & { payload: unknown },
): SerialEntry {
  return {
    action: OCPPAction.StopTransaction,
    id: "1",
    ...over,
  } as SerialEntry;
}

// 1.6 §4.7 / §4.8 / §4.10: StartTransaction, StopTransaction and MeterValues
// of a transaction are kept while offline; other messages are not.
describe("isTransactionRelated", () => {
  it("is true for exactly the three queued actions", () => {
    expect([...QUEUED_ON_OCPP16].sort()).toEqual(
      [
        OCPPAction.StartTransaction,
        OCPPAction.StopTransaction,
        OCPPAction.MeterValues,
      ].sort(),
    );
    expect(isTransactionRelated(OCPPAction.StartTransaction)).toBe(true);
    expect(isTransactionRelated(OCPPAction.Heartbeat)).toBe(false);
    expect(isTransactionRelated(OCPPAction.StatusNotification)).toBe(false);
    expect(isTransactionRelated(OCPPAction.BootNotification)).toBe(false);
  });
});

// Security whitepaper ed.4 A04.FR.02: critical security events are queued
// while the station is disconnected.
describe("isCriticalSecurityEventCall", () => {
  it("is true only for a SecurityEventNotification of a critical type", () => {
    const call = (action: OCPPAction, type?: string) => ({
      action,
      payload: { type },
    });
    expect(
      isCriticalSecurityEventCall(
        call(OCPPAction.SecurityEventNotification, "ResetOrReboot"),
      ),
    ).toBe(true);
    expect(
      isCriticalSecurityEventCall(
        call(OCPPAction.SecurityEventNotification, "StartupOfTheDevice"),
      ),
    ).toBe(true);
    expect(
      isCriticalSecurityEventCall(
        call(OCPPAction.SecurityEventNotification, "InvalidFirmwareSignature"),
      ),
    ).toBe(false);
    expect(
      isCriticalSecurityEventCall(
        call(OCPPAction.SecurityEventNotification, "VendorSpecific"),
      ),
    ).toBe(false);
    expect(
      isCriticalSecurityEventCall(call(OCPPAction.SecurityEventNotification)),
    ).toBe(false);
    expect(
      isCriticalSecurityEventCall(
        call(OCPPAction.StatusNotification, "ResetOrReboot"),
      ),
    ).toBe(false);
  });
});

// Part 2 §3.7.1 (1.6): a CALLERROR to a transaction-related CALL is retried.
describe("isRetriedOnCallError (#527)", () => {
  it("retries StartTransaction and StopTransaction", () => {
    expect(
      isRetriedOnCallError(
        entry({ action: OCPPAction.StartTransaction, payload: {} }),
      ),
    ).toBe(true);
    expect(
      isRetriedOnCallError(
        entry({ action: OCPPAction.StopTransaction, payload: {} }),
      ),
    ).toBe(true);
  });

  it("retries MeterValues only when it carries a transactionId", () => {
    expect(
      isRetriedOnCallError(
        entry({
          action: OCPPAction.MeterValues,
          payload: { transactionId: 7 },
        }),
      ),
    ).toBe(true);
    expect(
      isRetriedOnCallError(
        entry({ action: OCPPAction.MeterValues, payload: { connectorId: 1 } }),
      ),
    ).toBe(false);
  });

  it("never retries a CALL whose caller waits for the answer, or other actions", () => {
    expect(
      isRetriedOnCallError(
        entry({
          action: OCPPAction.StartTransaction,
          payload: {},
          onDropped: () => {},
        }),
      ),
    ).toBe(false);
    expect(
      isRetriedOnCallError(
        entry({ action: OCPPAction.Heartbeat, payload: {} }),
      ),
    ).toBe(false);
  });
});

describe("requestConnectorId", () => {
  it("prefers the connector the request was sent for, then its payload, then 1", () => {
    expect(
      requestConnectorId({ connectorId: 3, payload: { connectorId: 2 } }),
    ).toBe(3);
    expect(
      requestConnectorId({ connectorId: null, payload: { connectorId: 2 } }),
    ).toBe(2);
    expect(requestConnectorId({ payload: { connectorId: 2 } })).toBe(2);
    expect(requestConnectorId({ payload: {} })).toBe(1);
  });
});

describe("RequestHistory", () => {
  const request = (id: string) => ({ id }) as unknown as OCPPRequest;

  it("tracks the latest request as the current one", () => {
    const history = new RequestHistory();
    expect(history.current()).toBeUndefined();
    history.add(request("a"));
    history.add(request("b"));
    expect(history.current()?.id).toBe("b");
    expect(history.get("a")?.id).toBe("a");
  });

  it("forgets a removed request", () => {
    const history = new RequestHistory();
    history.add(request("a"));
    history.remove("a");
    expect(history.get("a")).toBeUndefined();
    expect(history.current()).toBeUndefined();
  });
});

describe("startKey / isStartRequestOf (#565)", () => {
  it("keys a transaction by connector, tag and start time", () => {
    expect(startKey(ref)).not.toBe(startKey({ ...ref, connectorId: 1 }));
    expect(startKey(ref)).not.toBe(startKey({ ...ref, idTag: "OTHER" }));
    expect(startKey(ref)).not.toBe(
      startKey({ ...ref, startedAt: "2026-01-01T00:00:01Z" }),
    );
    expect(startKey(ref)).toBe(startKey({ ...ref }));
  });

  it("recognises the StartTransaction.req a reference stands for", () => {
    const start = {
      action: OCPPAction.StartTransaction,
      payload: {
        connectorId: 2,
        idTag: "TAG",
        timestamp: "2026-01-01T00:00:00Z",
      },
    };
    expect(isStartRequestOf(ref, start)).toBe(true);
    expect(
      isStartRequestOf(ref, { ...start, action: OCPPAction.StopTransaction }),
    ).toBe(false);
    expect(
      isStartRequestOf(ref, {
        ...start,
        payload: { ...start.payload, idTag: "X" },
      }),
    ).toBe(false);
    expect(
      isStartRequestOf(ref, {
        ...start,
        payload: { ...start.payload, timestamp: "other" },
      }),
    ).toBe(false);
    expect(
      isStartRequestOf(ref, {
        ...start,
        payload: { ...start.payload, connectorId: 1 },
      }),
    ).toBe(false);
  });

  it("takes the connector from the request, not its payload, when the queue row has one", () => {
    expect(
      isStartRequestOf(ref, {
        action: OCPPAction.StartTransaction,
        connectorId: 2,
        payload: {
          idTag: "TAG",
          timestamp: "2026-01-01T00:00:00Z",
          connectorId: 1,
        },
      }),
    ).toBe(true);
  });
});

// 1.6 errata 3.18: a transaction whose StartTransaction.req was discarded is
// reported with transactionId -1.
describe("applyStartOutcome (#565)", () => {
  it("leaves an entry without a start reference alone", () => {
    const e = entry({ payload: { transactionId: UNKNOWN_TRANSACTION_ID } });
    applyStartOutcome(e, new Map([[startKey(ref), 5]]));
    expect((e.payload as { transactionId: number }).transactionId).toBe(-1);
  });

  it("leaves an entry alone while the start has no outcome yet", () => {
    const e = entry({ payload: { transactionId: -1 }, startRef: ref });
    applyStartOutcome(e, new Map());
    expect((e.payload as { transactionId: number }).transactionId).toBe(-1);
  });

  it("gives a MeterValues the id the start got, and keeps the outcome for later messages", () => {
    const outcomes = new Map([[startKey(ref), 42]]);
    const e = entry({
      action: OCPPAction.MeterValues,
      payload: { transactionId: -1, meterValue: [] },
      wire: { transactionId: -1, meterValue: [] } as never,
      startRef: ref,
    });
    applyStartOutcome(e, outcomes);
    expect((e.payload as { transactionId: number }).transactionId).toBe(42);
    expect((e.wire as { transactionId: number }).transactionId).toBe(42);
    expect(outcomes.has(startKey(ref))).toBe(true);
  });

  it("does not touch a wire payload a behavior rewrote to another id", () => {
    const e = entry({
      action: OCPPAction.MeterValues,
      payload: { transactionId: -1 },
      wire: { transactionId: 999 } as never,
      startRef: ref,
    });
    applyStartOutcome(e, new Map([[startKey(ref), 42]]));
    expect((e.wire as { transactionId: number }).transactionId).toBe(999);
  });

  it("forgets the outcome once the StopTransaction has used it", () => {
    const outcomes = new Map([[startKey(ref), 42]]);
    const e = entry({
      action: OCPPAction.StopTransaction,
      payload: { transactionId: -1 },
      startRef: ref,
    });
    applyStartOutcome(e, outcomes);
    expect((e.payload as { transactionId: number }).transactionId).toBe(42);
    expect(outcomes.size).toBe(0);
  });

  it("does not add a transactionId to a payload that has none", () => {
    const e = entry({
      action: OCPPAction.MeterValues,
      payload: {},
      startRef: ref,
    });
    applyStartOutcome(e, new Map([[startKey(ref), 42]]));
    expect(e.payload).toEqual({});
  });
});
