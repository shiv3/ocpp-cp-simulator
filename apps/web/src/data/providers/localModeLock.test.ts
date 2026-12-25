import { describe, expect, it } from "vitest";
import { acquireLocalModeOwnership } from "./localModeLock";

/** The part of the Web Locks API the module uses: an exclusive lock that
 *  `ifAvailable` answers `null` for while it is held. */
function fakeLocks() {
  let held = false;
  return {
    request: (
      _name: string,
      _options: { ifAvailable: boolean },
      callback: (lock: object | null) => Promise<void> | undefined,
    ) => {
      if (held) {
        callback(null);
        return Promise.resolve();
      }
      held = true;
      return Promise.resolve(callback({})).finally(() => {
        held = false;
      });
    },
  } as unknown as Pick<LockManager, "request">;
}

describe("acquireLocalModeOwnership", () => {
  it("the first tab owns the stations, a second does not until the first lets go", async () => {
    const locks = fakeLocks();
    const first = await acquireLocalModeOwnership(locks);
    expect(first.status).toBe("owner");
    const second = await acquireLocalModeOwnership(locks);
    expect(second.status).toBe("other-tab");
    if (first.status === "owner") first.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const third = await acquireLocalModeOwnership(locks);
    expect(third.status).toBe("owner");
  });

  it("keeps today's behaviour without Web Locks, or when the request fails", async () => {
    expect((await acquireLocalModeOwnership(undefined)).status).toBe(
      "unsupported",
    );
    const broken = {
      request: () => Promise.reject(new Error("SecurityError")),
    } as unknown as Pick<LockManager, "request">;
    expect((await acquireLocalModeOwnership(broken)).status).toBe(
      "unsupported",
    );
  });
});
