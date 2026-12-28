import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import type {
  ClockInfo,
  Params,
  Result,
} from "@ocpp-cp-simulator/contracts/index";
import { checkpointAll } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/checkpoints";
import type { SteppedResult } from "@ocpp-cp-simulator/core/cp/infrastructure/time/steppedTime";
import {
  processClockInfo,
  processSteppedTime,
  retargetProcessClock,
} from "../../timeScale";

// `clock.get` / `clock.set`: the shared simulated clock of a daemon run with
// --time-scale and/or --time-origin (docs/concepts/simulated-time.md).

export function getClock(): ClockInfo {
  return processClockInfo();
}

export function setClock(params: Params<"clock.set">): ClockInfo {
  if (processSteppedTime()) {
    throw new RpcFailure(
      "invalid_params",
      "the clock is stepped (--time-mode stepped): it moves only on clock.advance",
    );
  }
  const now =
    params.now === undefined
      ? undefined
      : typeof params.now === "number"
        ? params.now
        : Date.parse(params.now);
  try {
    retargetProcessClock({
      ...(params.scale === undefined ? {} : { scale: params.scale }),
      ...(now === undefined ? {} : { now }),
    });
  } catch (err) {
    if (err instanceof RangeError) {
      throw new RpcFailure("invalid_params", err.message);
    }
    throw err;
  }
  return processClockInfo();
}

const iso = (ms: number): string => new Date(ms).toISOString();

function toWire(result: SteppedResult): Result<"clock.advance"> {
  return {
    now: iso(result.now),
    fired: result.fired,
    sent: result.sent,
    received: result.received,
    settled: result.settled,
    nextDueAt: result.nextDueAt === null ? null : iso(result.nextDueAt),
    ...(result.outstanding
      ? {
          outstanding: result.outstanding.map((o) => ({
            cpId: o.cpId,
            direction: o.direction,
            messageId: o.messageId,
            action: o.action,
            since: iso(o.since),
            ignored: o.ignored,
            gaveUp: o.gaveUp,
          })),
        }
      : {}),
  };
}

function stepOptions(params: {
  budgetMs?: number | undefined;
  quietMs?: number | undefined;
  ignoreUnanswered?: string[] | undefined;
}): { budgetMs?: number; quietMs?: number; ignoreUnanswered?: string[] } {
  return {
    ...(params.budgetMs === undefined ? {} : { budgetMs: params.budgetMs }),
    ...(params.quietMs === undefined ? {} : { quietMs: params.quietMs }),
    ...(params.ignoreUnanswered === undefined
      ? {}
      : { ignoreUnanswered: params.ignoreUnanswered }),
  };
}

function stepped() {
  const time = processSteppedTime();
  if (!time) {
    throw new RpcFailure(
      "invalid_params",
      "the daemon's clock is not stepped; start it with --time-mode stepped",
    );
  }
  return time;
}

/** `clock.advance`: move the stepped clock and wait until the stations are quiet. */
export async function advanceClock(
  params: Params<"clock.advance">,
): Promise<Result<"clock.advance">> {
  const time = stepped();
  try {
    const to =
      params.to === undefined
        ? undefined
        : typeof params.to === "number"
          ? params.to
          : Date.parse(params.to);
    const result = await time.advance(
      to === undefined ? { by: params.by as number } : { to },
      stepOptions(params),
    );
    // Whoever drives the clock finds in the database what the answer stands
    // for.
    checkpointAll();
    return toWire(result);
  } catch (err) {
    if (err instanceof RangeError) {
      throw new RpcFailure("invalid_params", err.message);
    }
    throw err;
  }
}

/** `clock.settle`: run what is due now and wait for quiet, without moving time. */
export async function settleClock(
  params: Params<"clock.settle">,
): Promise<Result<"clock.settle">> {
  const result = await stepped().settle(stepOptions(params));
  checkpointAll();
  return toWire(result);
}
