import { describe, expect, it } from "vitest";
import { SessionInbound } from "../sessionInbound";

/**
 * An exchange that the test closes. `fail` answers it, as `CallExchange`'s
 * does while open, unless `failing` says it throws or leaves it open.
 */
function exchange(failing: "answers" | "throws" | "stays open" = "answers") {
  const listeners: Array<() => void> = [];
  const ex = {
    state: "open",
    failures: [] as unknown[],
    abandoned: 0,
    onClosed: (listener: () => void) => {
      if (ex.state !== "open") listener();
      else listeners.push(listener);
    },
    close: (state = "answered") => {
      ex.state = state;
      for (const listener of listeners.splice(0)) listener();
    },
    fail: (error: unknown) => {
      if (ex.state !== "open") return;
      ex.failures.push(error);
      if (failing === "throws") throw new Error("not written either");
      if (failing === "answers") ex.close();
    },
    abandon: () => {
      if (ex.state !== "open") return;
      ex.abandoned++;
      ex.close("abandoned");
    },
  };
  return ex;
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

  it("fails the exchange of a CALL whose dispatch throws after opening it, and the SDK answers nothing", async () => {
    const inbound = new SessionInbound();
    const session = {};
    const ex = exchange();
    const boom = new Error("the gate failed");
    const done = inbound.handle(
      "raw",
      "a",
      () => {
        inbound.opened("a", ex);
        throw boom;
      },
      session,
    );
    // Resolved, not rejected: the exchange answered, so the SDK must not.
    expect(await settled(done)).toBe(true);
    expect(ex.failures).toEqual([boom]);
    expect(ex.state).toBe("answered");
    expect(ex.abandoned).toBe(0);
  });

  for (const failing of ["throws", "stays open"] as const) {
    it(`abandons the exchange when its failure ${failing}, so no later answer is sent`, async () => {
      const inbound = new SessionInbound();
      const ex = exchange(failing);
      const done = inbound.handle(
        "raw",
        "a",
        () => {
          inbound.opened("a", ex);
          throw new Error("boom");
        },
        {},
      );
      expect(await settled(done)).toBe(true);
      expect(ex.failures).toHaveLength(1);
      expect(ex.state).toBe("abandoned");
    });
  }

  it("leaves an exchange already answered as it is when the dispatch throws after", async () => {
    const inbound = new SessionInbound();
    const ex = exchange();
    const done = inbound.handle(
      "raw",
      "a",
      () => {
        inbound.opened("a", ex);
        ex.close();
        throw new Error("after the answer");
      },
      {},
    );
    expect(await settled(done)).toBe(true);
    expect(ex.failures).toEqual([]);
    expect(ex.abandoned).toBe(0);
  });
});
