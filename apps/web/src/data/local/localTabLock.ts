/**
 * One browser tab per origin runs Local mode (ARCH-15 step 1).
 *
 * Local mode makes the page a station host: it loads the sql.js database
 * from one IndexedDB blob, writes the whole blob back, and connects the
 * configured station identities to the CSMS. Two tabs of the same origin
 * would both do that, the last writer winning and the CSMS seeing the same
 * identity twice. This module claims an exclusive Web Locks API lock for
 * the lifetime of the Local mode session so a second tab can tell it is
 * second.
 *
 * Not wired yet: the caller (the data provider) decides what a tab without
 * the lock does (a read-only notice is the proposal). Where the Web Locks
 * API is missing (an old browser, a non-secure context) the claim succeeds
 * with `supported: false`, which is today's behaviour.
 */

/** The lock name every Local mode tab of an origin competes for. */
export const LOCAL_MODE_LOCK_NAME = "ocpp-cp-sim-local";

/** The part of `LockManager` this module uses (injected in tests). */
export interface LocalModeLockManager {
  request(
    name: string,
    options: { mode?: "exclusive"; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<void>,
  ): Promise<unknown>;
}

export interface LocalModeLock {
  /** True when this tab owns Local mode (or the API is unavailable). */
  readonly held: boolean;
  /** False when the Web Locks API is not available here. */
  readonly supported: boolean;
  /** Give the lock up (idempotent); a no-op when not held. */
  release(): void;
}

function defaultLockManager(): LocalModeLockManager | null {
  const nav = (globalThis as { navigator?: { locks?: LocalModeLockManager } })
    .navigator;
  return nav?.locks ?? null;
}

/**
 * Try to become the Local mode tab of this origin without waiting: resolves
 * at once with `held: false` when another tab holds the lock. A held lock
 * lasts until `release()` or until the tab closes (the browser drops it).
 */
export function claimLocalModeLock(
  locks: LocalModeLockManager | null = defaultLockManager(),
): Promise<LocalModeLock> {
  if (!locks) {
    return Promise.resolve({
      held: true,
      supported: false,
      release: () => undefined,
    });
  }
  return new Promise<LocalModeLock>((resolve, reject) => {
    let settled = false;
    locks
      .request(
        LOCAL_MODE_LOCK_NAME,
        { mode: "exclusive", ifAvailable: true },
        (lock) => {
          settled = true;
          if (!lock) {
            resolve({ held: false, supported: true, release: () => undefined });
            return Promise.resolve();
          }
          return new Promise<void>((releaseLock) => {
            let released = false;
            resolve({
              held: true,
              supported: true,
              release: () => {
                if (released) return;
                released = true;
                releaseLock();
              },
            });
          });
        },
      )
      .catch((err: unknown) => {
        if (!settled) reject(err);
      });
  });
}
