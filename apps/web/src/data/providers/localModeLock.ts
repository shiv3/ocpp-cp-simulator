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

/** How long a request waits for another document to let go. A reload frees
 *  the old page's lock a moment after the new page asks, and React.StrictMode
 *  mounts twice: only a lock still held after this is another tab. */
export const LOCAL_MODE_LOCK_WAIT_MS = 1500;

export type LocalModeOwnership =
  /** This tab holds the lock until `release()` or the tab closes. */
  | { readonly status: "owner"; release(): void }
  /** Another tab still held it when the wait ran out. */
  | { readonly status: "other-tab" }
  /** No Web Locks: nothing to check. */
  | { readonly status: "unsupported" }
  /** The caller gave up (`signal`); nothing is held and nothing is queued. */
  | { readonly status: "cancelled" };

export interface AcquireOptions {
  readonly locks?: Pick<LockManager, "request">;
  readonly waitMs?: number;
  /** Abort to stop waiting; the queued request is withdrawn. */
  readonly signal?: AbortSignal;
}

export async function acquireLocalModeOwnership(
  options: AcquireOptions = {},
): Promise<LocalModeOwnership> {
  const locks =
    options.locks ??
    (typeof navigator === "undefined" ? undefined : navigator.locks);
  if (!locks || typeof locks.request !== "function") {
    return { status: "unsupported" };
  }
  const waitMs = options.waitMs ?? LOCAL_MODE_LOCK_WAIT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, waitMs);
  const onCallerAbort = (): void => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", onCallerAbort, { once: true });
  const settle = (): void => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onCallerAbort);
  };
  return new Promise<LocalModeOwnership>((resolve) => {
    locks
      .request(LOCAL_MODE_LOCK_NAME, { signal: controller.signal }, (lock) => {
        settle();
        if (lock === null) {
          resolve({ status: "unsupported" });
          return undefined;
        }
        // Held for as long as this promise is pending: until `release()`,
        // or until the tab goes away (the browser frees the lock then).
        return new Promise<void>((release) => {
          resolve({ status: "owner", release: () => release() });
        });
      })
      .catch((error: unknown) => {
        settle();
        if (error instanceof DOMException && error.name === "AbortError") {
          resolve({ status: timedOut ? "other-tab" : "cancelled" });
          return;
        }
        resolve({ status: "unsupported" });
      });
  });
}
