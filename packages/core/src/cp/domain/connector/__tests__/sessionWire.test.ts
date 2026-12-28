import { describe, expect, it } from "vitest";

import {
  reduceTransactionPatch,
  type TransactionPatch,
  type TransactionRecord,
} from "../TransactionRecord";
import {
  joinedTransactionOf,
  patchSession,
  reduceSessionWire,
  splitTransaction,
  type SessionWire,
} from "../sessionWire";

const record = (over: Partial<TransactionRecord> = {}): TransactionRecord => ({
  sessionId: "s-1",
  id: 0,
  connectorId: 1,
  tagId: "TAG",
  meterStart: 0,
  meterStop: null,
  startTime: "2026-01-01T00:00:00.000Z",
  stopTime: null,
  meterSent: false,
  ...over,
});

describe("what the protocol adapter keeps about a session", () => {
  it.each<[string, Partial<TransactionRecord>, Omit<SessionWire, "sessionId">]>(
    [
      ["nothing yet", {}, {}],
      ["1.x, answered", { id: 41 }, { v1: { transactionId: 41 } }],
      [
        "1.x, no answer yet",
        { startUnanswered: true },
        { v1: { transactionId: 0, start: "unanswered" } },
      ],
      [
        "1.x, a CALLERROR",
        { startUnanswered: true, startCallError: true },
        { v1: { transactionId: 0, start: "failed" } },
      ],
      [
        "1.x, a CALLERROR in an old row",
        { startCallError: true },
        { v1: { transactionId: 0, start: "failedBeforeUnanswered" } },
      ],
      [
        "2.x",
        {
          cpTransactionId: "s-1",
          cpNextSeqNo: 3,
          cpLastTransactionEventChargingState: "Charging",
        },
        {
          v2: { transactionId: "s-1", nextSeqNo: 3, chargingState: "Charging" },
        },
      ],
    ],
  )(
    "takes the wire fields out of a transaction and puts them back: %s",
    (_name, fields, wire) => {
      const split = splitTransaction(record(fields));
      expect(split.sessionWire).toEqual({ sessionId: "s-1", ...wire });
      for (const field of ["id", ...Object.keys(fields)]) {
        expect(split.transaction).not.toHaveProperty(field);
      }
      expect(joinedTransactionOf(split)).toEqual(record(fields));
    },
  );

  it("counts the events of a transaction", () => {
    const started = reduceSessionWire(
      { sessionId: "s-1" },
      { type: "eventSent", transactionId: "s-1", chargingState: "Charging" },
    );
    expect(reduceSessionWire(started, { type: "eventSent" })).toEqual({
      sessionId: "s-1",
      v2: { transactionId: "s-1", nextSeqNo: 2, chargingState: "Charging" },
    });
  });

  it("an answer after a CALLERROR ends the wait for one", () => {
    const failed = reduceSessionWire(
      { sessionId: "s-1", v1: { transactionId: 0, start: "unanswered" } },
      { type: "startFailed" },
    );
    expect(failed.v1).toEqual({ transactionId: 0, start: "failed" });
    expect(
      reduceSessionWire(failed, { type: "startAnswered", transactionId: 7 }).v1,
    ).toEqual({ transactionId: 7 });
  });
});

describe("a patch of a session", () => {
  const wires: Array<[string, SessionWire | null]> = [
    ["none", null],
    ["no id", { sessionId: "s-1" }],
    ["an id", { sessionId: "s-1", v1: { transactionId: 41 } }],
    ["the id 0", { sessionId: "s-1", v1: { transactionId: 0 } }],
    [
      "a start that failed",
      { sessionId: "s-1", v1: { transactionId: 0, start: "failed" } },
    ],
    [
      "2.x",
      {
        sessionId: "s-1",
        v2: { transactionId: "s-1", nextSeqNo: 3, chargingState: "Charging" },
      },
    ],
    ["another session's", { sessionId: "s-0", v2: {} }],
  ];
  const patches: TransactionPatch[] = [
    {},
    { meterSent: true },
    { stopTime: "2026-01-01T01:00:00.000Z", meterStop: 7 },
    { tagId: undefined },
    { sessionId: "s-2" },
    { id: 42, startUnanswered: undefined, meterSent: true },
    { cpNextSeqNo: 9 },
    { startCallError: true },
  ];
  it.each(wires)(
    "is the same as a patch of the joined transaction, wire: %s",
    (_name, sessionWire) => {
      const { transaction } = splitTransaction(record());
      const kept = { transaction, sessionWire };
      for (const patch of patches) {
        const joined = joinedTransactionOf(kept)!;
        expect(JSON.stringify(patchSession(kept, patch))).toBe(
          JSON.stringify(
            splitTransaction(reduceTransactionPatch(joined, patch)),
          ),
        );
      }
    },
  );

  it("does nothing without a transaction", () => {
    expect(
      patchSession({ transaction: null, sessionWire: null }, { id: 1 }),
    ).toBeNull();
  });
});
