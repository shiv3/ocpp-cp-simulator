import { describe, expect, it } from "vitest";
import type { TraceRecord } from "@open-ocpp-trace/core";
import { insertConnectorId } from "../connectorId";

const asRecord = (value: Record<string, unknown>) =>
  value as unknown as TraceRecord;

describe("insertConnectorId", () => {
  it("puts connectorId right after chargePointId", () => {
    const record = asRecord({
      timestamp: "t",
      chargePointId: "CP1",
      messageId: "m1",
      action: "Heartbeat",
    });
    insertConnectorId(record, 3);
    expect(Object.keys(record)).toEqual([
      "timestamp",
      "chargePointId",
      "connectorId",
      "messageId",
      "action",
    ]);
  });

  it("puts connectorId before messageId when there is no chargePointId", () => {
    const record = asRecord({ timestamp: "t", messageId: "m1" });
    insertConnectorId(record, 2);
    expect(Object.keys(record)).toEqual([
      "timestamp",
      "connectorId",
      "messageId",
    ]);
  });

  it("gives a record that already has a connectorId the new value, in the slot, once", () => {
    const record = asRecord({
      chargePointId: "CP1",
      messageId: "m1",
      payload: {},
      connectorId: 1,
    });
    insertConnectorId(record, 3);
    expect(record.connectorId).toBe(3);
    expect(Object.keys(record)).toEqual([
      "chargePointId",
      "connectorId",
      "messageId",
      "payload",
    ]);
  });

  it("replaces an existing connectorId that sits in the slot already", () => {
    const record = asRecord({
      chargePointId: "CP1",
      connectorId: 1,
      messageId: "m1",
    });
    insertConnectorId(record, 3);
    expect(record.connectorId).toBe(3);
    expect(Object.keys(record)).toEqual([
      "chargePointId",
      "connectorId",
      "messageId",
    ]);
  });
});
