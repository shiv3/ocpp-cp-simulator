import { describe, expect, it } from "vitest";

import type { Transaction } from "../Transaction";
import {
  applyPatchToTransaction,
  patchOfFields,
  recordOfTransaction,
  reduceTransactionPatch,
  transactionOfRecord,
} from "../TransactionRecord";

const start = new Date("2026-01-01T00:00:00.000Z");

function tx(over: Record<string, unknown> = {}): Transaction {
  return {
    id: 5,
    connectorId: 1,
    tagId: "TAG",
    startTime: start,
    stopTime: null,
    meterStart: 100,
    ...over,
  } as unknown as Transaction;
}

describe("TransactionRecord (charger engine state is plain JSON)", () => {
  it("encodes the two instants as ISO strings and leaves unset fields out", () => {
    const record = recordOfTransaction(tx({ stopReason: undefined }));
    expect(record.startTime).toBe("2026-01-01T00:00:00.000Z");
    expect(record.stopTime).toBeNull();
    expect("stopReason" in record).toBe(false);
    expect(JSON.parse(JSON.stringify(record))).toEqual(record);
  });

  it("encodes an invalid Date as null instead of throwing", () => {
    const record = recordOfTransaction(tx({ stopTime: new Date("nope") }));
    expect(record.stopTime).toBeNull();
  });

  it("round-trips a transaction through a record", () => {
    const stopped = tx({ stopTime: new Date("2026-01-01T01:00:00.000Z") });
    const back = transactionOfRecord(recordOfTransaction(stopped));
    expect(back).toEqual({ ...stopped, sessionId: expect.any(String) });
    expect(back.startTime).toBeInstanceOf(Date);
  });

  it("names a transaction that has no session id", () => {
    const named = (over: Record<string, unknown>) =>
      recordOfTransaction(tx(over)).sessionId;
    expect(named({ sessionId: "s-1", cpTransactionId: "tx-1" })).toBe("s-1");
    expect(named({ cpTransactionId: "tx-1" })).toBe("tx-1");
    expect(named({})).toBe("1@2026-01-01T00:00:00.000Z");
  });

  it("does not hand back the same object", () => {
    const original = tx();
    expect(recordOfTransaction(original)).not.toBe(original);
    expect(transactionOfRecord(recordOfTransaction(original))).not.toBe(
      original,
    );
  });
});

describe("transaction patches", () => {
  it("encodes Date fields of a patch", () => {
    const stop = new Date("2026-01-01T02:00:00.000Z");
    expect(patchOfFields({ stopTime: stop, meterStop: 250 })).toEqual({
      stopTime: "2026-01-01T02:00:00.000Z",
      meterStop: 250,
    });
  });

  it("reduces a record by a patch without mutating it; undefined deletes a field", () => {
    const record = recordOfTransaction(tx({ stopReason: "Local" }));
    const next = reduceTransactionPatch(record, {
      meterStop: 300,
      stopReason: undefined,
    });
    expect(next).toMatchObject({ meterStop: 300 });
    expect("stopReason" in next).toBe(false);
    expect(record.stopReason).toBe("Local");
    expect("meterStop" in record).toBe(false);
  });

  it("brings a live transaction up to date in place, decoding the instants", () => {
    const live = tx({ stopReason: "Local" });
    applyPatchToTransaction(live, {
      stopTime: "2026-01-01T03:00:00.000Z",
      stopReason: undefined,
      meterStop: 9,
    });
    expect(live.stopTime).toEqual(new Date("2026-01-01T03:00:00.000Z"));
    expect("stopReason" in live).toBe(false);
    expect((live as unknown as { meterStop: number }).meterStop).toBe(9);
  });

  it("applies the same patch to a record and to a live transaction alike", () => {
    const patch = patchOfFields({
      stopTime: new Date("2026-01-01T04:00:00.000Z"),
    });
    const live = tx();
    applyPatchToTransaction(live, patch);
    const record = reduceTransactionPatch(recordOfTransaction(tx()), patch);
    expect(recordOfTransaction(live)).toEqual(record);
  });
});
