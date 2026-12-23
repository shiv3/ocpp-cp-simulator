import type { TraceRecord } from "@open-ocpp-trace/core";
import { describe, expect, it } from "vitest";

import {
  insertConnectorId,
  payloadConnectorId,
  payloadTransactionId,
} from "../connectorId";

describe("payloadConnectorId", () => {
  it("reads a top-level integer connectorId, 0 included (the charge point itself)", () => {
    expect(payloadConnectorId({ connectorId: 2 })).toBe(2);
    expect(payloadConnectorId({ connectorId: 0 })).toBe(0);
  });
  it("falls back to evse.connectorId (2.x TransactionEvent and others)", () => {
    expect(payloadConnectorId({ evse: { id: 1, connectorId: 3 } })).toBe(3);
  });
  it("the top-level value wins over the evse one", () => {
    expect(
      payloadConnectorId({ connectorId: 1, evse: { connectorId: 9 } }),
    ).toBe(1);
  });
  it("an invalid top-level value does not hide a valid evse one", () => {
    expect(
      payloadConnectorId({ connectorId: -1, evse: { connectorId: 4 } }),
    ).toBe(4);
  });
  it.each([
    [{ connectorId: -1 }],
    [{ connectorId: 1.5 }],
    [{ connectorId: "1" }],
    [{ connectorId: null }],
    [{ connectorId: NaN }],
    [{ evse: { id: 1 } }],
    [{ evse: 5 }],
    [{ evse: [] }],
    [{ nested: { evse: { connectorId: 2 } } }],
    [{}],
    [[]],
    ["text"],
    [5],
    [null],
    [undefined],
  ])("%j has no connector", (payload) => {
    expect(payloadConnectorId(payload)).toBeUndefined();
  });
});

describe("payloadTransactionId", () => {
  it("reads a numeric transactionId, 0 and negatives included", () => {
    expect(payloadTransactionId({ transactionId: 42 })).toBe(42);
    expect(payloadTransactionId({ transactionId: 0 })).toBe(0);
    expect(payloadTransactionId({ transactionId: -7 })).toBe(-7);
  });
  it("ignores a 2.x string id, other types and non-objects", () => {
    expect(payloadTransactionId({ transactionId: "abc" })).toBeUndefined();
    expect(payloadTransactionId({ transactionId: null })).toBeUndefined();
    expect(
      payloadTransactionId({ transactionInfo: { transactionId: 1 } }),
    ).toBeUndefined();
    expect(payloadTransactionId([{ transactionId: 1 }])).toBeUndefined();
    expect(payloadTransactionId(undefined)).toBeUndefined();
  });
});

describe("insertConnectorId", () => {
  const record = (keys: Record<string, unknown>): TraceRecord =>
    keys as unknown as TraceRecord;

  it("puts connectorId right after chargePointId and keeps the other keys in order", () => {
    const r = record({
      ts: 1,
      chargePointId: "CP1",
      messageId: "m1",
      action: "Heartbeat",
    });
    insertConnectorId(r, 2);
    expect(Object.keys(r)).toEqual([
      "ts",
      "chargePointId",
      "connectorId",
      "messageId",
      "action",
    ]);
    expect((r as unknown as Record<string, unknown>).connectorId).toBe(2);
    expect((r as unknown as Record<string, unknown>).messageId).toBe("m1");
  });

  it("without chargePointId it goes right before messageId", () => {
    const r = record({ ts: 1, messageId: "m1", action: "A" });
    insertConnectorId(r, 0);
    expect(Object.keys(r)).toEqual([
      "ts",
      "connectorId",
      "messageId",
      "action",
    ]);
  });

  it("without either anchor it is appended", () => {
    const r = record({ ts: 1, action: "A" });
    insertConnectorId(r, 1);
    expect(Object.keys(r)).toEqual(["ts", "action", "connectorId"]);
  });

  it("keeps the record's reference and its JSON line byte order", () => {
    const r = record({ chargePointId: "CP1", messageId: "m1" });
    const same = r;
    insertConnectorId(r, 5);
    expect(r).toBe(same);
    expect(JSON.stringify(r)).toBe(
      '{"chargePointId":"CP1","connectorId":5,"messageId":"m1"}',
    );
  });
});
