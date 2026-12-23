import { describe, expect, it } from "bun:test";

import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import { handleJsonCommand } from "../../jsonMode";
import type { RegistryChargePointService } from "../../server/RegistryChargePointService";
import { CPRegistry } from "../../server/CPRegistry";
import { EventBus } from "../../server/eventBus";
import { createRuntimeDeps, runRpc } from "../../server/socketServer";

/**
 * SPEC-01: JSON Lines (the TCK's surface) and the daemon RPC run the same
 * "canonical" command table through two handlers. This drives both from ONE
 * table, each against a recording stand-in for the daemon-side service (what
 * `--json` mode and the daemon both call), and requires the same verdict
 * (accepted / refused), the same calls into the service, and the same result.
 */

const CP_ID = "CP-PARITY";
/** What the stand-in draws from its idTag pool (#299). */
const POOL_TAG = "POOL-TAG";

interface Case {
  readonly name: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
  /** Return values of the stand-in's methods. */
  readonly returns?: Record<string, unknown>;
  /** What the call must answer on both surfaces; `"refused"` for an error. */
  readonly expect: unknown;
}

const CASES: readonly Case[] = [
  {
    name: "disconnect forwards stopTransactions and reason",
    method: "disconnect",
    params: { stopTransactions: true, reason: "Local" },
    expect: null,
  },
  {
    name: "disconnect without options",
    method: "disconnect",
    params: {},
    expect: null,
  },
  {
    name: "start_transaction answers the started outcome (#813)",
    method: "start_transaction",
    params: { connector: 1, tagId: "TAG-1" },
    returns: { startTransaction: { started: true } },
    expect: { started: true },
  },
  {
    name: "start_transaction answers a refused start with its status",
    method: "start_transaction",
    params: { connector: 1, tagId: "TAG-1", idTokenType: "Central" },
    returns: {
      startTransaction: { started: false, denialStatus: "Invalid" },
    },
    expect: { started: false, denialStatus: "Invalid" },
  },
  {
    name: "start_transaction without tagId draws from the pool (#299)",
    method: "start_transaction",
    params: { connector: 2 },
    returns: { startTransaction: { started: true } },
    expect: { started: true },
  },
  {
    name: "start_transaction refuses an empty tagId",
    method: "start_transaction",
    params: { connector: 1, tagId: "" },
    expect: "refused",
  },
  {
    name: "start_transaction refuses connector 0",
    method: "start_transaction",
    params: { connector: 0, tagId: "TAG-1" },
    expect: "refused",
  },
  {
    name: "authorize without tagId draws from the pool (#299)",
    method: "authorize",
    params: {},
    expect: null,
  },
  {
    name: "authorize with a tagId",
    method: "authorize",
    params: { tagId: "TAG-2", idTokenType: "ISO14443" },
    expect: null,
  },
  {
    name: "run_scenario forwards strict and awaitArmed",
    method: "run_scenario",
    params: { connector: 1, scenarioId: "s1", strict: true, awaitArmed: true },
    expect: null,
  },
  {
    name: "run_scenario without options",
    method: "run_scenario",
    params: { connector: 1, scenarioId: "s1" },
    expect: null,
  },
  {
    name: "run_scenario refuses a non-boolean awaitArmed",
    method: "run_scenario",
    params: { connector: 1, scenarioId: "s1", awaitArmed: "yes" },
    expect: "refused",
  },
  {
    name: "run_scenario_file forwards strict",
    method: "run_scenario_file",
    params: { connector: 1, file: "/tmp/parity.json", strict: false },
    returns: { runScenarioFile: { scenarioId: "f1" } },
    expect: { scenarioId: "f1" },
  },
  {
    name: "run_scenario_template refuses maxDurationSeconds past one day",
    method: "run_scenario_template",
    params: { connector: 1, templateId: "t", maxDurationSeconds: 86_401 },
    expect: "refused",
  },
  {
    name: "run_scenario_template accepts one day",
    method: "run_scenario_template",
    params: { connector: 1, templateId: "t", maxDurationSeconds: 86_400 },
    returns: { runScenarioTemplate: { scenarioId: "t1" } },
    expect: { scenarioId: "t1" },
  },
];

/** A call into the stand-in, with what JSON cannot carry dropped (callbacks,
 *  trailing `undefined` arguments, `undefined` members). */
type Recorded = [string, ...unknown[]];

function standIn(returns: Record<string, unknown> = {}): {
  service: RegistryChargePointService & ChargePointService;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const service = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string" || prop === "then") return undefined;
        if (prop === "resolveIdTag") {
          // Not recorded: the daemon resolves every tag, JSON Lines only a
          // missing one. What reaches the next call is what counts.
          return (_id: string, tagId?: string) => tagId ?? POOL_TAG;
        }
        return async (...args: unknown[]) => {
          while (args.length > 0 && args[args.length - 1] === undefined) {
            args.pop();
          }
          calls.push(JSON.parse(JSON.stringify([prop, ...args])) as Recorded);
          return returns[prop];
        };
      },
    },
  ) as RegistryChargePointService & ChargePointService;
  return { service, calls };
}

type Outcome =
  | { ok: true; result: unknown; calls: Recorded[] }
  | { ok: false; calls: Recorded[] };

async function overJsonLines(c: Case): Promise<Outcome> {
  const { service, calls } = standIn(c.returns);
  try {
    const result = await handleJsonCommand(
      { chargePointService: service, cpId: CP_ID },
      { command: c.method, params: structuredClone(c.params) },
    );
    // What the JSON Lines writer puts on the line.
    return { ok: true, result: result ?? null, calls };
  } catch {
    return { ok: false, calls };
  }
}

async function overRpc(c: Case): Promise<Outcome> {
  const { service, calls } = standIn(c.returns);
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  const deps = createRuntimeDeps({
    registry,
    bus,
    database: null,
    chargePointService: service,
  });
  try {
    const result = await runRpc(deps, {
      cpId: CP_ID,
      method: c.method,
      params: structuredClone(c.params),
    });
    // What the socket.io ack carries.
    return { ok: true, result: result ?? null, calls };
  } catch {
    return { ok: false, calls };
  }
}

describe("JSON Lines and the daemon RPC agree (one table, both surfaces)", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const jsonLines = await overJsonLines(c);
      const rpc = await overRpc(c);
      if (c.expect === "refused") {
        expect(jsonLines.ok, "JSON Lines refuses").toBe(false);
        expect(rpc.ok, "RPC refuses").toBe(false);
        expect(jsonLines.calls).toEqual([]);
        expect(rpc.calls).toEqual([]);
        return;
      }
      expect(jsonLines).toMatchObject({ ok: true, result: c.expect });
      expect(rpc).toMatchObject({ ok: true, result: c.expect });
      expect(jsonLines.calls).toEqual(rpc.calls);
      expect(rpc.calls.length).toBeGreaterThan(0);
    });
  }

  it("passes the pool's tag and the run options to the service", async () => {
    const start = await overJsonLines(CASES[4]!);
    expect(start.calls).toEqual([["startTransaction", CP_ID, 2, POOL_TAG, {}]]);
    const run = await overJsonLines(CASES[9]!);
    expect(run.calls).toEqual([
      ["runScenario", CP_ID, 1, "s1", { strict: true, awaitArmed: true }],
    ]);
  });
});
