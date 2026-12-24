import { describe, expect, it } from "vitest";

import {
  STOP_TRANSACTION_REASONS,
  TRANSACTION_STOPPED_REASONS,
  endedStoppedReason,
  endedTriggerReason,
  isRunningTransactionStartedBy,
  toV201StoppedReason,
  type Transaction,
} from "../Transaction";

// 1.6 §7.36 Reason (StopTransaction.req) against 2.0.1 ReasonEnumType
// (TransactionEvent.req transactionInfo.stoppedReason).
describe("toV201StoppedReason", () => {
  it("keeps a reason both vocabularies spell the same", () => {
    for (const reason of [
      "DeAuthorized",
      "EmergencyStop",
      "EVDisconnected",
      "Local",
      "Other",
      "PowerLoss",
      "Reboot",
      "Remote",
    ] as const) {
      expect(toV201StoppedReason(reason)).toBe(reason);
    }
  });

  it("maps the 1.6-only reset and unlock reasons onto the closest 2.0.1 ones", () => {
    expect(toV201StoppedReason("HardReset")).toBe("ImmediateReset");
    expect(toV201StoppedReason("SoftReset")).toBe("Reboot");
    expect(toV201StoppedReason("UnlockCommand")).toBe("Other");
  });

  it("always yields a member of the 2.0.1 vocabulary, for every 1.6 reason", () => {
    for (const reason of STOP_TRANSACTION_REASONS) {
      expect(TRANSACTION_STOPPED_REASONS).toContain(
        toV201StoppedReason(reason),
      );
    }
  });
});

describe("endedStoppedReason / endedTriggerReason", () => {
  it("prefers the 2.0.1 reason the stop named over the mapped 1.6 one", () => {
    expect(
      endedStoppedReason({
        stoppedReason: "SOCLimitReached",
        stopReason: "Local",
      }),
    ).toBe("SOCLimitReached");
  });

  it("falls back to the mapped 1.6 reason", () => {
    expect(
      endedStoppedReason({ stoppedReason: undefined, stopReason: "HardReset" }),
    ).toBe("ImmediateReset");
  });

  it("uses the trigger reason the stop named, else StopAuthorized (E06)", () => {
    expect(endedTriggerReason({ stopTriggerReason: "ResetCommand" })).toBe(
      "ResetCommand",
    );
    expect(endedTriggerReason({ stopTriggerReason: undefined })).toBe(
      "StopAuthorized",
    );
  });
});

describe("isRunningTransactionStartedBy (#527)", () => {
  const start = new Date("2026-01-02T03:04:05.000Z");
  const running = {
    stopTime: null,
    tagId: "TAG",
    startTime: start,
  } as unknown as Transaction;
  const request = { idTag: "TAG", timestamp: start.toISOString() };

  it("recognises the transaction a replayed StartTransaction.req started", () => {
    expect(isRunningTransactionStartedBy(running, request)).toBe(true);
  });

  it("refuses another tag, another start time, a stopped transaction or none", () => {
    expect(
      isRunningTransactionStartedBy(running, { ...request, idTag: "OTHER" }),
    ).toBe(false);
    expect(
      isRunningTransactionStartedBy(running, {
        ...request,
        timestamp: "2026-01-02T03:04:06.000Z",
      }),
    ).toBe(false);
    expect(
      isRunningTransactionStartedBy(
        { ...running, stopTime: new Date() } as unknown as Transaction,
        request,
      ),
    ).toBe(false);
    expect(isRunningTransactionStartedBy(null, request)).toBe(false);
    expect(isRunningTransactionStartedBy(undefined, request)).toBe(false);
  });
});
