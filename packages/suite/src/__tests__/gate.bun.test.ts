import { describe, expect, it } from "bun:test";
import { awaitRegistration, pendingWaitSeconds } from "../gate";
import { SetupError, type BootAnswer, type Station } from "../driver";

function station(answers: Array<BootAnswer | null>): {
  s: Station;
  resent: () => number;
} {
  let resent = 0;
  const queue = [...answers];
  return {
    resent: () => resent,
    s: {
      nextBootAnswer: async () => queue.shift() ?? null,
      resendBoot: async () => void resent++,
      runTemplate: async () => {
        throw new Error("not used");
      },
      close: async () => undefined,
    },
  };
}

const pending = (intervalSeconds: number): BootAnswer => ({
  status: "Pending",
  intervalSeconds,
});
const accepted: BootAnswer = { status: "Accepted", intervalSeconds: 300 };

describe("awaitRegistration", () => {
  it("continues on Accepted without waiting", async () => {
    const { s } = station([accepted]);
    const waits: number[] = [];
    await awaitRegistration(s, { sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([]);
  });

  it("retries Pending with the CSMS interval clamped to 1-30 s, 10 s when it gave none", async () => {
    const { s, resent } = station([
      pending(7),
      pending(900),
      pending(0),
      accepted,
    ]);
    const waits: number[] = [];
    await awaitRegistration(s, { sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([7000, 30_000, 10_000]);
    expect(resent()).toBe(3);
  });

  it("gives up when the third retry is still Pending", async () => {
    const { s, resent } = station([
      pending(5),
      pending(5),
      pending(5),
      pending(5),
    ]);
    const error = await awaitRegistration(s, {
      sleep: async () => undefined,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toContain("Pending after 3 retries");
    expect(resent()).toBe(3);
  });

  it("stops on Rejected", async () => {
    const { s } = station([{ status: "Rejected", intervalSeconds: 10 }]);
    await expect(awaitRegistration(s)).rejects.toThrow("Rejected");
  });

  it("stops when no answer comes", async () => {
    const { s } = station([null]);
    await expect(awaitRegistration(s, { bootTimeoutMs: 2000 })).rejects.toThrow(
      "no BootNotification answer",
    );
  });

  it("a missing, zero, negative or non-finite interval means the 10 s default", () => {
    expect(pendingWaitSeconds(Number.NaN, 1, 30)).toBe(10);
    expect(pendingWaitSeconds(0, 1, 30)).toBe(10);
    expect(pendingWaitSeconds(-4, 1, 30)).toBe(10);
    expect(pendingWaitSeconds(31, 1, 30)).toBe(30);
    expect(pendingWaitSeconds(0.2, 1, 30)).toBe(1);
    expect(pendingWaitSeconds(0, 1, 30, 50)).toBe(30);
  });

  it("a CALLERROR to BootNotification is a setup error with its code, without waiting", async () => {
    const { s, resent } = station([
      { status: "Error", intervalSeconds: 0, errorCode: "InternalError" },
    ]);
    const started = Date.now();
    await expect(
      awaitRegistration(s, { bootTimeoutMs: 30_000 }),
    ).rejects.toThrow("InternalError");
    expect(Date.now() - started).toBeLessThan(500);
    expect(resent()).toBe(0);
  });
});
