/**
 * One browser tab owns the Local-mode stations (Web Locks API).
 *
 * The simulator's database is one blob in IndexedDB: each tab loads its own copy
 * and writes the whole dump back, so two tabs running the same stations would
 * run two connections under one identity and overwrite each other's rows. The
 * tab that holds this lock runs the stations; any other tab does not open the
 * database and does not build a station. Browsers without Web Locks keep
 * today's behaviour (no ownership check).
 */

export const LOCAL_MODE_LOCK_NAME = "ocpp-cp-simulator:local-mode";

export type LocalModeOwnership =
  /** This tab holds the lock until `release()` or the tab closes. */
  | { readonly status: "owner"; release(): void }
  /** Another tab holds it. */
  | { readonly status: "other-tab" }
  /** No Web Locks: nothing to check. */
  | { readonly status: "unsupported" };

export async function acquireLocalModeOwnership(
  locks: Pick<LockManager, "request"> | undefined = typeof navigator ===
  "undefined"
    ? undefined
    : navigator.locks,
): Promise<LocalModeOwnership> {
  if (!locks || typeof locks.request !== "function") {
    return { status: "unsupported" };
  }
  return new Promise<LocalModeOwnership>((resolve) => {
    locks
      .request(LOCAL_MODE_LOCK_NAME, { ifAvailable: true }, (lock) => {
        if (lock === null) {
          resolve({ status: "other-tab" });
          return undefined;
        }
        // Held for as long as this promise is pending: until `release()`, or
        // until the tab goes away (the browser frees the lock then).
        return new Promise<void>((release) => {
          resolve({ status: "owner", release: () => release() });
        });
      })
      .catch(() => resolve({ status: "unsupported" }));
  });
}
