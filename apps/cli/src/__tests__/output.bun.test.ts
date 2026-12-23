import { describe, expect, it } from "bun:test";
import {
  formatEvent,
  formatStatus,
  toJsonEvent,
  toJsonResponse,
} from "../output";
import { writeLine } from "../jsonLines";
import type { ChargePointStatus } from "../types";

const status = (extra: Partial<ChargePointStatus> = {}): ChargePointStatus =>
  ({
    id: "CP1",
    status: "Connected",
    error: "",
    connectors: [],
    ...extra,
  }) as ChargePointStatus;

describe("formatStatus", () => {
  it("is one header line for a charge point without connectors or error", () => {
    expect(formatStatus(status())).toBe("ChargePoint: CP1  Status: Connected");
  });
  it("adds the error line only when there is an error", () => {
    expect(formatStatus(status({ error: "boom" }))).toContain(
      "\n  Error: boom",
    );
    expect(formatStatus(status())).not.toContain("Error");
  });
  it("lists connectors with availability, meter value and transaction (0 counts as a transaction)", () => {
    const out = formatStatus(
      status({
        connectors: [
          {
            id: 1,
            status: "Charging",
            availability: "Operative",
            meterValue: 1200,
            transactionId: 0,
          },
          {
            id: 2,
            status: "Available",
            availability: "Inoperative",
            meterValue: 0,
            transactionId: null,
          },
        ] as never,
      }),
    );
    expect(out.split("\n")).toEqual([
      "ChargePoint: CP1  Status: Connected",
      "  Connector 1: Charging (Operative)  Meter: 1200 Wh  TX#0",
      "  Connector 2: Available (Inoperative)  Meter: 0 Wh",
    ]);
  });
});

describe("formatEvent", () => {
  it.each([
    [
      "connector_status",
      { connectorId: 1, previousStatus: "Available", status: "Preparing" },
      "[EVENT] connector 1: Available -> Preparing",
    ],
    ["connected", {}, "[EVENT] connected to CSMS"],
    [
      "disconnected",
      { code: 1006, reason: "gone" },
      "[EVENT] disconnected (code: 1006, reason: gone)",
    ],
    [
      "status_change",
      { status: "Booting" },
      "[EVENT] charge point status: Booting",
    ],
    ["error", { error: "x" }, "[EVENT] error: x"],
    [
      "transaction_started",
      { connectorId: 2, tagId: "T" },
      "[EVENT] transaction started on connector 2 (tag: T)",
    ],
    [
      "transaction_stopped",
      { connectorId: 2 },
      "[EVENT] transaction stopped on connector 2",
    ],
    [
      "meter_value",
      { connectorId: 1, meterValue: 5 },
      "[EVENT] connector 1 meter: 5 Wh",
    ],
  ])("%s", (event, data, line) => {
    expect(formatEvent(event, data)).toBe(line);
  });
  it("prints an unknown event with its data as JSON", () => {
    expect(formatEvent("custom", { a: 1 })).toBe('[EVENT] custom: {"a":1}');
  });
});

describe("toJsonResponse", () => {
  it("ok without data has no data key; ok with data carries it (falsy values included)", () => {
    expect(toJsonResponse("1", true)).toEqual({ id: "1", ok: true });
    expect(toJsonResponse("1", true, 0)).toEqual({
      id: "1",
      ok: true,
      data: 0,
    });
    expect(toJsonResponse(null, true, null)).toEqual({
      id: null,
      ok: true,
      data: null,
    });
  });
  it("an error carries the text of whatever was thrown", () => {
    expect(toJsonResponse("2", false, new Error("bad"))).toEqual({
      id: "2",
      ok: false,
      error: "Error: bad",
    });
    expect(toJsonResponse("2", false, "plain")).toEqual({
      id: "2",
      ok: false,
      error: "plain",
    });
    expect(toJsonResponse("2", false)).toEqual({
      id: "2",
      ok: false,
      error: "undefined",
    });
  });
});

describe("toJsonEvent", () => {
  it("has the event, its data and an ISO timestamp", () => {
    const e = toJsonEvent("connected", { a: 1 });
    expect(e.event).toBe("connected");
    expect(e.data).toEqual({ a: 1 });
    expect(new Date(e.timestamp).toISOString()).toBe(e.timestamp);
  });
});

describe("writeLine", () => {
  it("writes one JSON document per call through console.log", () => {
    const lines: string[] = [];
    const real = console.log;
    console.log = (l: string) => void lines.push(l);
    try {
      writeLine({ a: 1, s: "x\ny" });
    } finally {
      console.log = real;
    }
    expect(lines).toEqual(['{"a":1,"s":"x\\ny"}']);
  });
});
