import { describe, expect, it } from "bun:test";
import { openCsms } from "./memoryCsms";

// The waits of the memory CSMS (#1831 review): `waitForCall(action)` returns
// the next CALL of `action` that no earlier wait returned, whether it is
// already recorded or still to come, and each call waits for its own.
const heartbeat = (id: string) => JSON.stringify([2, id, "Heartbeat", {}]);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `promise`, or "pending" once `ms` pass without it settling. */
const within = <T>(promise: Promise<T>, ms = 500) =>
  Promise.race([promise, pause(ms).then(() => "pending" as const)]);

function link() {
  const { station, csms } = openCsms("ws://memory-csms.test/CP-WAITS", {
    version: "1.6",
    answers: { Heartbeat: { currentTime: new Date(0).toISOString() } },
  });
  station.subscribe({ message: () => {}, closed: () => {} });
  return { send: (id: string) => station.write(heartbeat(id)), csms };
}

describe("memory CSMS waitForCall", () => {
  it("returns recorded CALLs of an action in order, one per wait", async () => {
    const { send, csms } = link();
    await send("hb-1");
    await send("hb-2");
    expect((await csms.waitForCall("Heartbeat")).messageId).toBe("hb-1");
    expect((await csms.waitForCall("Heartbeat")).messageId).toBe("hb-2");
  });

  it("waits for a repeated action sent after the wait, earlier ones recorded", async () => {
    const { send, csms } = link();
    await send("hb-1");
    expect((await csms.waitForCall("Heartbeat")).messageId).toBe("hb-1");
    const second = csms.waitForCall("Heartbeat");
    expect(await within(second, 50)).toBe("pending");
    await send("hb-2");
    expect(await within(second)).toMatchObject({ messageId: "hb-2" });
    const third = csms.waitForCall("Heartbeat");
    await send("hb-3");
    expect(await within(third)).toMatchObject({ messageId: "hb-3" });
  });

  it("serves waits made before any CALL, each its own occurrence", async () => {
    const { send, csms } = link();
    const waits = [1, 2, 3].map(() => csms.waitForCall("Heartbeat"));
    for (const id of ["hb-1", "hb-2", "hb-3"]) await send(id);
    const got = await Promise.all(waits.map((w) => within(w)));
    expect(got.map((m) => (m === "pending" ? m : m.messageId))).toEqual([
      "hb-1",
      "hb-2",
      "hb-3",
    ]);
  });

  it("counts only the action it waits for", async () => {
    const { send, csms } = link();
    await send("hb-1");
    const auth = csms.waitForCall("Authorize");
    await send("hb-2");
    expect(await within(auth, 50)).toBe("pending");
    expect((await csms.waitForCall("Heartbeat")).messageId).toBe("hb-1");
    expect((await csms.waitForCall("Heartbeat")).messageId).toBe("hb-2");
  });
});
