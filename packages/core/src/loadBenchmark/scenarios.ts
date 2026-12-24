import type { ScenarioDefinition } from "../cp/application/scenario/ScenarioTypes";
import { ceilingA } from "./bounds";
import type { LoadBenchmarkPlan, PlannedSession } from "./types";

/** A scenario of one plug-in and the second the run starts it at. */
export interface PlannedScenario {
  readonly sessionId: string;
  readonly cpId: string;
  readonly connectorId: number;
  /** Seconds from the run start: start the scenario on `cpId` then. */
  readonly startAtSeconds: number;
  readonly scenario: ScenarioDefinition;
}

const CREATED = "2026-01-01T00:00:00.000Z";

/**
 * The scenario of one session: plug in, start a transaction with the
 * priority-carrying idTag, stay until departure, stop, unplug. The vehicle is
 * the scenario's `evSettings` (phases, voltage, ceiling). The scenario holds no
 * time of day: the run starts it at `startAtSeconds`, so the same plan replays
 * on a virtual clock or a scaled one.
 */
export function sessionScenario(
  plan: LoadBenchmarkPlan,
  session: PlannedSession,
): ScenarioDefinition {
  const stay = Math.max(1, session.departAtSeconds - session.arriveAtSeconds);
  const ceilingKw =
    (ceilingA(plan, session) * session.phases * plan.spec.voltageV) / 1000;
  const node = (id: string, type: string, data: Record<string, unknown>) => ({
    id,
    type,
    position: { x: 0, y: nodes.length * 100 },
    data: { label: id, ...data },
  });
  const nodes: ScenarioDefinition["nodes"] = [];
  const add = (id: string, type: string, data: Record<string, unknown> = {}) =>
    nodes.push(node(id, type, data) as ScenarioDefinition["nodes"][number]);
  add("start", "start");
  add("plug-in", "connectorPlug", { action: "plugin" });
  add("start-tx", "transaction", { action: "start", tagId: session.idTag });
  add("stay", "delay", { delaySeconds: stay });
  add("stop-tx", "transaction", { action: "stop", stopReason: "Local" });
  add("plug-out", "connectorPlug", { action: "plugout" });
  add("end", "end");
  const edges = nodes.slice(1).map((n, i) => ({
    id: `${nodes[i].id}->${n.id}`,
    source: nodes[i].id,
    target: n.id,
  }));
  return {
    id: `bench-${session.id}`,
    name: `Load benchmark ${session.id}`,
    description: `Priority ${session.priority}, ${session.phases} phase, ${ceilingA(plan, session)} A ceiling. Start ${session.arriveAtSeconds} s into the run.`,
    targetType: "connector",
    targetId: session.connectorId,
    evSettings: {
      modelName: `bench-${session.phases}p-${session.vehicleMaxCurrentA}A`,
      batteryCapacityKwh: 400,
      maxChargingPowerKw: ceilingKw,
      initialSoc: 10,
      targetSoc: 100,
      currentType: "AC",
      phases: session.phases,
      voltageV: plan.spec.voltageV,
    },
    nodes,
    edges,
    createdAt: CREATED,
    updatedAt: CREATED,
  } as ScenarioDefinition;
}

/** Every session of the plan as a scenario with its start second, in plan order. */
export function planScenarios(plan: LoadBenchmarkPlan): PlannedScenario[] {
  return plan.sessions.map((session) => ({
    sessionId: session.id,
    cpId: session.cpId,
    connectorId: session.connectorId,
    startAtSeconds: session.arriveAtSeconds,
    scenario: sessionScenario(plan, session),
  }));
}
