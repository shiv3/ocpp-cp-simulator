import { afterEach, describe, expect, it } from "bun:test";

import { ScenarioExecutor } from "../../cp/application/scenario/ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../../cp/application/scenario/ScenarioRuntime";
import type {
  ScenarioDefinition,
  ScenarioEvents,
} from "../../cp/application/scenario/ScenarioTypes";
import { peekExternalLimits } from "../../cp/domain/charge-point/ExternalLimitStore";
import { EventEmitter } from "../../cp/shared/EventEmitter";
import { Rig } from "./rig";

/**
 * #931: the `externalLimit` scenario node drives the same lease as
 * `electrical.limit.*`; on OCPP 2.0.1 with ExternalControlSignalsEnabled the
 * station reports it (K12.FR.02, K13.FR.02). Real station, fake CSMS.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

function scenario(
  steps: { type: string; data: Record<string, unknown> }[],
): ScenarioDefinition {
  const nodes = [
    { id: "start", type: "start", data: { label: "Start" } },
    ...steps.map((s, i) => ({ id: `n${i}`, ...s })),
    { id: "end", type: "end", data: { label: "End" } },
  ].map((n, i) => ({ ...n, position: { x: 0, y: i * 100 } }));
  const edges = nodes.slice(1).map((n, i) => ({
    id: `e${i}`,
    source: nodes[i]!.id,
    target: n.id,
  }));
  return {
    id: "external-limit-node",
    name: "external limit node",
    targetType: "connector",
    targetId: 1,
    nodes,
    edges,
  } as unknown as ScenarioDefinition;
}

async function run(rig: Rig, def: ScenarioDefinition): Promise<void> {
  const connector = rig.cp.getConnector(1)!;
  const events = new EventEmitter<ScenarioEvents>();
  const done = new Promise<void>((resolve, reject) => {
    events.on("execution.completed", () => resolve());
    events.on("execution.error", (info) =>
      reject(new Error(JSON.stringify(info))),
    );
  });
  const executor = new ScenarioExecutor(
    def,
    createScenarioExecutorCallbacks({ chargePoint: rig.cp, connector }),
    events,
  );
  const running = executor.start();
  try {
    await done;
  } finally {
    executor.stop();
    await running.catch(() => undefined);
  }
  await rig.csms.settle();
}

describe("externalLimit scenario node (#931)", () => {
  it("sets and clears a limit; 2.0.1 reports both with the switch on", async () => {
    const rig = await Rig.create({
      version: "2.0.1",
      // The switch exists on a station with chargerCapabilities.externalLimits.
      transportOptions: {
        chargerCapabilities: { connectors: [], externalLimits: {} },
      },
    });
    rigs.push(rig);
    const from = rig.csms.mark();
    await run(
      rig,
      scenario([
        {
          type: "configSet",
          data: {
            label: "on",
            key: "ExternalControlSignalsEnabled",
            value: "true",
          },
        },
        {
          type: "externalLimit",
          data: {
            label: "cap",
            action: "set",
            source: "site-ems",
            maxPowerW: 6000,
            ttlMs: 600000,
            limitSource: "SO",
          },
        },
        {
          type: "setState",
          data: { label: "probe", key: "probe", value: 1 },
        },
        {
          type: "externalLimit",
          data: { label: "release", action: "clear", source: "site-ems" },
        },
      ]),
    );
    const sent = rig.csms.frames
      .slice(from)
      .filter((f) => f.dir === "CP>" && f.kind === "call")
      .map((f) => [f.action, f.payload]);
    expect(sent).toEqual([
      [
        "NotifyChargingLimit",
        { chargingLimit: { chargingLimitSource: "SO" }, evseId: 1 },
      ],
      ["ClearedChargingLimit", { chargingLimitSource: "SO", evseId: 1 }],
    ]);
    expect(peekExternalLimits(rig.cp)?.list()).toEqual([]);
  });

  it("a request the store refuses fails the run", async () => {
    const rig = await Rig.create({ version: "1.6" });
    rigs.push(rig);
    let error: unknown;
    await run(
      rig,
      scenario([
        {
          type: "externalLimit",
          data: { label: "bad", action: "set", source: "site-ems" },
        },
      ]),
    ).catch((e) => {
      error = e;
    });
    expect(String(error)).toContain("maxPowerW or maxCurrentA is required");
  });
});
