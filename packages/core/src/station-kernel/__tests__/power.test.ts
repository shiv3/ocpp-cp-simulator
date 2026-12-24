import { describe, expect, it } from "vitest";
import {
  armRestore,
  finishRecovery,
  loseNow,
  planRecovery,
  restoreNow,
  type PowerLossValue,
} from "../power";

const loss = (n = 1): PowerLossValue => ({
  at: 1000,
  transactions: Array.from({ length: n }, (_, i) => ({
    connectorId: i + 1,
    transactionId: 10 + i,
  })),
});
const v16 = { is201: false, is21: false };

describe("power slice", () => {
  it("a loss sets the loss and drops a pending recovery", () => {
    const pending = { loss: loss(), options: {}, restoredAt: 5 };
    const s = loseNow({ recovery: pending }, loss(2));
    expect(s.loss).toEqual(loss(2));
    expect(s.recovery).toBeUndefined();
  });

  it("restoring clears the loss and the armed options, and keeps the recovery", () => {
    const armed = armRestore(loseNow(undefined, loss()), {
      transactions: "end",
    });
    const pending = { loss: loss(), options: {}, restoredAt: 5 };
    expect(restoreNow(armed, pending)).toEqual({ recovery: pending });
  });

  it("is absent again when nothing is pending", () => {
    const s = loseNow(undefined, loss(0));
    expect(restoreNow(s, null)).toBeUndefined();
    const pending = { loss: loss(), options: {}, restoredAt: 5 };
    expect(finishRecovery(restoreNow(s, pending))).toBeUndefined();
  });

  it("round trips through JSON and does not change its input", () => {
    const s = armRestore(loseNow(undefined, loss(2)), {
      txResumptionTimeoutSeconds: 30,
    });
    const copy = JSON.stringify(s);
    restoreNow(s, null);
    expect(JSON.stringify(s)).toBe(copy);
    expect(JSON.parse(copy)).toEqual(s);
  });

  it("plans the recovery by version", () => {
    expect(planRecovery(loss(), 0, {}, v16)).toBe("resume");
    expect(planRecovery(loss(), 0, {}, { is201: true, is21: false })).toBe(
      "end",
    );
    expect(planRecovery(loss(), 0, { transactions: "end" }, v16)).toBe("end");
    const v21 = { is201: false, is21: true };
    expect(planRecovery(loss(), 5000, {}, v21)).toBe("end");
    expect(
      planRecovery(loss(), 5000, { txResumptionTimeoutSeconds: 10 }, v21),
    ).toBe("resume");
    expect(
      planRecovery(loss(), 15000, { txResumptionTimeoutSeconds: 10 }, v21),
    ).toBe("end");
    expect(planRecovery(loss(0), 0, {}, v16)).toBe("resume");
  });
});
