import { describe, expect, it } from "vitest";
import { AdmittedCalls } from "../admittedCalls";

describe("AdmittedCalls", () => {
  it("hands a CALL's text over once, and holds its id until the station is done", async () => {
    const admitted = new AdmittedCalls();
    expect(admitted.admit("a", "raw-a")).toBe(true);
    let finish!: () => void;
    const handled: string[] = [];
    const answer = admitted.answer(
      "a",
      (raw) => {
        handled.push(raw);
        return new Promise<void>((resolve) => (finish = resolve));
      },
      () => {},
    );
    await Promise.resolve();
    expect(handled).toEqual(["raw-a"]);
    // Still answered by the station: a reused id is not the SDK's.
    expect(admitted.admit("a", "raw-a2")).toBe(false);
    finish();
    await answer;
    expect(admitted.admit("a", "raw-a3")).toBe(true);
  });

  it("answers a CALL admitted without its text as a fault, and tells of it", async () => {
    const admitted = new AdmittedCalls();
    const faults: string[] = [];
    const handled: string[] = [];
    await expect(
      admitted.answer(
        "x",
        async (raw) => {
          handled.push(raw);
        },
        (message) => faults.push(message),
      ),
    ).rejects.toThrow('admitted the CALL "x" without its text');
    expect(handled).toEqual([]);
    expect(faults).toHaveLength(1);
  });

  it("keeps the id of a CALL the SDK refused before its middleware, until the connection ends", () => {
    const admitted = new AdmittedCalls();
    expect(admitted.admit("a", "first")).toBe(true);
    // No middleware ran for it: the next CALL of that id is the station's,
    // and its text does not replace the first one's.
    expect(admitted.admit("a", "second")).toBe(false);
    expect(admitted.take("a")).toBe("first");
    admitted.clear();
    expect(admitted.take("a")).toBeUndefined();
    expect(admitted.admit("a", "third")).toBe(true);
    expect(admitted.take("a")).toBe("third");
  });

  it("lets the id go when the station's handling throws", async () => {
    const admitted = new AdmittedCalls();
    admitted.admit("a", "raw");
    await expect(
      admitted.answer(
        "a",
        () => Promise.reject(new Error("boom")),
        () => {},
      ),
    ).rejects.toThrow("boom");
    expect(admitted.admit("a", "raw")).toBe(true);
  });
});
