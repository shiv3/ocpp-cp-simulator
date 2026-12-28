import { describe, expect, it } from "vitest";
import { SessionInbound } from "../sessionInbound";

/** An exchange that the test closes. */
function exchange() {
  const listeners: Array<() => void> = [];
  return {
    onClosed: (listener: () => void) => listeners.push(listener),
    close: () => {
      for (const listener of listeners.splice(0)) listener();
    },
  };
}

const settled = async (promise: Promise<void>) => {
  let done = false;
  void promise.then(() => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return done;
};

describe("SessionInbound", () => {
  it("holds a CALL until its exchange is done", async () => {
    const inbound = new SessionInbound();
    const session = {};
    const ex = exchange();
    const done = inbound.handle(
      "raw",
      "a",
      () => inbound.opened("a", ex),
      session,
    );
    expect(await settled(done)).toBe(false);
    ex.close();
    expect(await settled(done)).toBe(true);
  });

  it("lets a CALL go at once when its dispatch opened no exchange", async () => {
    const inbound = new SessionInbound();
    const session = {};
    expect(await settled(inbound.handle("raw", "a", () => {}, session))).toBe(
      true,
    );
  });

  it("ignores an exchange opened for another id, or outside a dispatch", async () => {
    const inbound = new SessionInbound();
    const session = {};
    const ex = exchange();
    const done = inbound.handle(
      "raw",
      "a",
      () => inbound.opened("b", ex),
      session,
    );
    inbound.opened("a", ex);
    expect(await settled(done)).toBe(true);
  });

  it("lets go only the CALLs of the session that ended", async () => {
    const inbound = new SessionInbound();
    const ended = {};
    const next = {};
    const old = inbound.handle(
      "raw",
      "a",
      () => inbound.opened("a", exchange()),
      ended,
    );
    const ex = exchange();
    const kept = inbound.handle(
      "raw",
      "a",
      () => inbound.opened("a", ex),
      next,
    );
    inbound.clear(ended);
    expect(await settled(old)).toBe(true);
    expect(await settled(kept)).toBe(false);
    ex.close();
    expect(await settled(kept)).toBe(true);
  });

  it("lets every CALL go when the session ends", async () => {
    const inbound = new SessionInbound();
    const session = {};
    const done = inbound.handle(
      "raw",
      "a",
      () => inbound.opened("a", exchange()),
      session,
    );
    inbound.clear(session);
    expect(await settled(done)).toBe(true);
  });

  it("passes a throw of the dispatch on as its rejection, and keeps no state of that CALL", async () => {
    const inbound = new SessionInbound();
    const session = {};
    let failed: Promise<void> | undefined;
    expect(() => {
      failed = inbound.handle(
        "raw",
        "a",
        () => {
          throw new Error("boom");
        },
        session,
      );
    }).not.toThrow();
    await expect(failed).rejects.toThrow("boom");
    const ex = exchange();
    const next = inbound.handle(
      "raw",
      "b",
      () => inbound.opened("b", ex),
      session,
    );
    inbound.opened("a", exchange());
    expect(await settled(next)).toBe(false);
    ex.close();
    expect(await settled(next)).toBe(true);
  });
});
