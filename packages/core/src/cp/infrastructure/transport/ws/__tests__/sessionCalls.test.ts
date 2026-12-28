import { describe, expect, it, vi } from "vitest";
import type { Settlement } from "../../network-sim";
import { SessionCalls } from "../sessionCalls";
import type { OcppWebSocketHost } from "../socketHost";
import type { SessionCallOutcome, StationSession } from "../stationSession";

/**
 * Lot 5: the serial queue hands a CALL to the session and waits for a
 * settlement before it times or releases it. A CALL the session ends without
 * ever writing it must still settle, or the queue waits for good; one it
 * wrote settles once.
 */

const gen = { gen: 1, closeCause: null };

function hostWith(
  call: StationSession["call"],
): OcppWebSocketHost & { handled: unknown[] } {
  const handled: unknown[] = [];
  return {
    session: { call } as unknown as StationSession,
    currentGeneration: gen,
    isConnected: () => true,
    messageHandler: (...args: unknown[]) => handled.push(args),
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
    handled,
  } as unknown as OcppWebSocketHost & { handled: unknown[] };
}

async function run(
  outcome: SessionCallOutcome,
  written: boolean,
): Promise<Settlement[]> {
  const settlements: Settlement[] = [];
  const host = hostWith(async (_id, _action, _payload, options) => {
    if (written) options.onSettled({ outcome: "written" });
    return outcome;
  });
  const taken = new SessionCalls(host).call(
    "id-1",
    "Heartbeat",
    {},
    gen as never,
    {
      responseMs: 30_000,
      settled: (s) => settlements.push(s),
      timedOut: () => {},
      handed: () => {},
    },
  );
  expect(taken).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return settlements;
}

describe("SessionCalls.call settlements", () => {
  it("a CALL the session never wrote settles write_failed", async () => {
    expect(
      await run({ ok: false, error: { kind: "queue-full" } }, false),
    ).toEqual([{ outcome: "write_failed" }]);
  });

  it("a CALL it wrote settles once, whatever became of it", async () => {
    const closed: SessionCallOutcome = {
      ok: false,
      error: { kind: "closed", cause: new Error("gone") },
    };
    expect(await run(closed, true)).toEqual([{ outcome: "written" }]);
    expect(await run({ ok: true, value: {} }, true)).toEqual([
      { outcome: "written" },
    ]);
  });

  it("no session: not taken, for the station to send it itself", () => {
    const host = hostWith(async () => ({ ok: true, value: {} }));
    (host as { session: unknown }).session = null;
    expect(
      new SessionCalls(host).call("id-1", "Heartbeat", {}, gen as never, {
        responseMs: 30_000,
        settled: () => {},
        timedOut: () => {},
        handed: () => {},
      }),
    ).toBe(false);
  });
});
