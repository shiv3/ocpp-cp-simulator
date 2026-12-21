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

  it("retries Pending with the CSMS interval clamped to 1-30 s", async () => {
    const { s, resent } = station([
      pending(0),
      pending(7),
      pending(900),
      accepted,
    ]);
    const waits: number[] = [];
    await awaitRegistration(s, { sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([1000, 7000, 30_000]);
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

  it("clamps non-finite intervals to the minimum", () => {
    expect(pendingWaitSeconds(Number.NaN, 1, 30)).toBe(1);
    expect(pendingWaitSeconds(-4, 1, 30)).toBe(1);
    expect(pendingWaitSeconds(31, 1, 30)).toBe(30);
  });
});
