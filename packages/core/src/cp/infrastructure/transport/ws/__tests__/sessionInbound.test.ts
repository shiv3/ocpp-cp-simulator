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
    const ex = exchange();
    const done = inbound.handle("raw", "a", () => inbound.opened("a", ex));
    expect(await settled(done)).toBe(false);
    ex.close();
    expect(await settled(done)).toBe(true);
  });

  it("lets a CALL go at once when its dispatch opened no exchange", async () => {
    const inbound = new SessionInbound();
    expect(await settled(inbound.handle("raw", "a", () => {}))).toBe(true);
  });

  it("ignores an exchange opened for another id, or outside a dispatch", async () => {
    const inbound = new SessionInbound();
    const ex = exchange();
    const done = inbound.handle("raw", "a", () => inbound.opened("b", ex));
    inbound.opened("a", ex);
    expect(await settled(done)).toBe(true);
  });

  it("lets the older CALL of a reused id go, and keeps the newer one", async () => {
    const inbound = new SessionInbound();
    const first = exchange();
    const second = exchange();
    const older = inbound.handle("raw", "a", () => inbound.opened("a", first));
    const newer = inbound.handle("raw", "a", () => inbound.opened("a", second));
    expect(await settled(older)).toBe(true);
    first.close();
    expect(await settled(newer)).toBe(false);
    second.close();
    expect(await settled(newer)).toBe(true);
  });

  it("lets every CALL go when the session ends", async () => {
    const inbound = new SessionInbound();
    const done = inbound.handle("raw", "a", () =>
      inbound.opened("a", exchange()),
    );
    inbound.clear();
    expect(await settled(done)).toBe(true);
  });

  it("passes a throw of the dispatch on, and keeps no state of that CALL", async () => {
    const inbound = new SessionInbound();
    expect(() =>
      inbound.handle("raw", "a", () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    const ex = exchange();
    const next = inbound.handle("raw", "b", () => inbound.opened("b", ex));
    inbound.opened("a", exchange());
    expect(await settled(next)).toBe(false);
    ex.close();
    expect(await settled(next)).toBe(true);
  });
});
