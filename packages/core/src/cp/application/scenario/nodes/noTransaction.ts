import type { NodeRunContext } from "./context";

/**
 * Whether a node that works on the connector's transaction has nothing to
 * work on, so it must be passed over.
 *
 * - `ifNoTransaction: "skip"`: logged, the flow goes on.
 * - A start node ran earlier in this run: the start was denied, or the
 *   station ended the transaction itself (an answer that is not Accepted, a
 *   remote stop, an unlock). What the CSMS did is for the assertions to judge,
 *   so this is logged as a warning and the flow goes on (#181).
 * - Otherwise nothing in the run could have made the transaction: the node
 *   throws `problem`.
 *
 * A host without `onHasTransaction` cannot tell and is never held up.
 */
export function passOverWithoutTransaction(
  ctx: NodeRunContext,
  node: "transaction stop" | "meterValue",
  ifNoTransaction: "fail" | "skip" | undefined,
  problem: string,
): boolean {
  if (ctx.callbacks.onHasTransaction?.() !== false) return false;
  const skip = ifNoTransaction === "skip";
  const startRan = ifNoTransaction === undefined && ctx.transactionStartRan;
  if (!skip && !startRan) {
    throw new Error(
      `${node}: ${problem} (set ifNoTransaction: "skip" if that is expected)`,
    );
  }
  ctx.callbacks.log?.(
    `[${ctx.scenario.name}] ${node}: no transaction on the connector; ${
      skip
        ? "skipped (ifNoTransaction: skip)"
        : "the start of this run was denied or the station has already ended it; continuing scenario"
    }`,
    skip ? "info" : "warn",
  );
  return true;
}
