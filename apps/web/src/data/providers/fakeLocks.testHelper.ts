/** An exclusive Web Lock with a FIFO queue and `signal` support, as a
 *  browser has it. `queued` counts requests still waiting. */
export function fakeLocks() {
  let held = false;
  const queue: Array<{
    grant: () => void;
    cancel: (e: unknown) => void;
  }> = [];
  const next = (): void => {
    if (held) return;
    queue.shift()?.grant();
  };
  const locks = {
    request: (
      _name: string,
      options: { signal?: AbortSignal },
      callback: (lock: object | null) => Promise<void> | undefined,
    ) =>
      new Promise<void>((resolve, reject) => {
        const entry = {
          grant: () => {
            held = true;
            Promise.resolve(callback({}))
              .then(resolve, reject)
              .finally(() => {
                held = false;
                next();
              });
          },
          cancel: (e: unknown) => reject(e),
        };
        options.signal?.addEventListener("abort", () => {
          const i = queue.indexOf(entry);
          if (i >= 0) {
            queue.splice(i, 1);
            entry.cancel(new DOMException("aborted", "AbortError"));
          }
        });
        queue.push(entry);
        next();
      }),
  } as unknown as Pick<LockManager, "request">;
  return { locks, queued: () => queue.length };
}
