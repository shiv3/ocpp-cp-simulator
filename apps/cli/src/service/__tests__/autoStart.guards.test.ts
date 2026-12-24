import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import {
  ScenarioNodeType,
  type ScenarioDefinition,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  handleStatusChangeAutoTrigger,
  tryAutoStartForConnector,
  type AutoStartHost,
} from "../autoStart";

// The run-time gates of the daemon's auto-start (doc comments of
// tryAutoStartForConnector and handleStatusChangeAutoTrigger in
// service/autoStart.ts, and of matchAutoStart in core): the charge point must
// be Available, one scenario runs per connector at a time, a re-emitted
// trigger does not restart an unchanged scenario, and one scenario fires per
// trigger. autoStartDisabledSibling.bun.test.ts covers disabled siblings.

function startScenario(
  id: string,
  start: Record<string, unknown> = {},
  extra: Partial<ScenarioDefinition> = {},
): ScenarioDefinition {
  return {
    id,
    name: id,
    nodes: [
      {
        id: "start",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start", ...start },
      },
    ],
    edges: [],
    ...extra,
  } as unknown as ScenarioDefinition;
}

function statusChangeScenario(
  id: string,
  conditions: { fromStatus?: OCPPStatus; toStatus?: OCPPStatus },
): ScenarioDefinition {
  return startScenario(id, {}, {
    trigger: { type: "statusChange", conditions },
  } as Partial<ScenarioDefinition>);
}

function host(
  scenarios: Array<[ScenarioDefinition, number]>,
  status: OCPPStatus = OCPPStatus.Available,
) {
  const connectors = new Map(
    [1, 2].map((id) => [
      id,
      { id, lastAutoStartedScenarioKey: null as string | null },
    ]),
  );
  const runs: Array<[number, string]> = [];
  let fail = false;
  const h = {
    chargePoint: { status, connectors },
    executors: new Map(),
    scenarios: new Map(
      scenarios.map(([definition, connectorId]) => [
        definition.id,
        { definition, connectorId },
      ]),
    ),
    runScenario: (connectorId: number, scenarioId: string) => {
      if (fail) throw new Error("cannot run");
      runs.push([connectorId, scenarioId]);
    },
  };
  return {
    host: h as unknown as AutoStartHost,
    runs,
    connectors,
    executors: h.executors,
    setStatus: (s: OCPPStatus) => (h.chargePoint.status = s),
    failRuns: (v: boolean) => (fail = v),
  };
}

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("tryAutoStartForConnector", () => {
  it("runs the first matching scenario of the connector once; a re-emitted trigger does not restart it", () => {
    const t = host([
      [startScenario("a"), 1],
      [startScenario("b"), 1],
      [startScenario("other"), 2],
    ]);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([[1, "a"]]);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([[1, "a"]]);
  });

  it("does nothing unless the charge point is Available", () => {
    const t = host([[startScenario("a"), 1]], OCPPStatus.Unavailable);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([]);
    t.setStatus(OCPPStatus.Available);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([[1, "a"]]);
  });

  it("does not start while another scenario of the connector is running", () => {
    const t = host([
      [startScenario("running", { triggerOn: "status" }), 1],
      [startScenario("a"), 1],
    ]);
    t.executors.set("running", {});
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([]);
  });

  it("a status-triggered Start fires only when the connector reaches its targetStatus", () => {
    const t = host([
      [
        startScenario("s", {
          triggerOn: "status",
          targetStatus: OCPPStatus.Charging,
        }),
        1,
      ],
    ]);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    tryAutoStartForConnector(t.host, 1, "status", OCPPStatus.Preparing);
    expect(t.runs).toEqual([]);
    tryAutoStartForConnector(t.host, 1, "status", OCPPStatus.Charging);
    expect(t.runs).toEqual([[1, "s"]]);
  });

  it("an edited scenario (new structure) fires again on the next trigger", () => {
    const t = host([[startScenario("a"), 1]]);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    const entry = (
      t.host.scenarios as Map<string, { definition: ScenarioDefinition }>
    ).get("a")!;
    entry.definition = {
      ...entry.definition,
      nodes: [
        ...entry.definition.nodes,
        {
          id: "end",
          type: ScenarioNodeType.END,
          position: { x: 0, y: 0 },
          data: { label: "End" },
        },
      ],
    } as ScenarioDefinition;
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([
      [1, "a"],
      [1, "a"],
    ]);
  });

  it("a run that throws releases the dedup key, so the next trigger retries", () => {
    const t = host([[startScenario("a"), 1]]);
    t.failRuns(true);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.connectors.get(1)!.lastAutoStartedScenarioKey).toBeNull();
    t.failRuns(false);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([[1, "a"]]);
  });

  it("a scenario without a nodes array is skipped and the next one still runs", () => {
    const broken = { id: "broken", name: "broken", edges: [] } as never;
    const t = host([
      [broken, 1],
      [startScenario("a"), 1],
    ]);
    tryAutoStartForConnector(t.host, 1, "connect", null);
    expect(t.runs).toEqual([[1, "a"]]);
  });
});

describe("handleStatusChangeAutoTrigger", () => {
  it("runs the first scenario whose statusChange conditions match, once per transition", () => {
    const t = host([
      [
        statusChangeScenario("plug", {
          fromStatus: OCPPStatus.Available,
          toStatus: OCPPStatus.Preparing,
        }),
        1,
      ],
      [statusChangeScenario("any", {}), 1],
    ]);
    handleStatusChangeAutoTrigger(
      t.host,
      1,
      OCPPStatus.Available,
      OCPPStatus.Preparing,
    );
    expect(t.runs).toEqual([[1, "plug"]]);
  });

  it("skips scenarios whose fromStatus or toStatus differ, and those of other connectors", () => {
    const t = host([
      [statusChangeScenario("to", { toStatus: OCPPStatus.Charging }), 1],
      [statusChangeScenario("from", { fromStatus: OCPPStatus.Faulted }), 1],
      [statusChangeScenario("c2", {}), 2],
    ]);
    handleStatusChangeAutoTrigger(
      t.host,
      1,
      OCPPStatus.Available,
      OCPPStatus.Preparing,
    );
    expect(t.runs).toEqual([]);
  });

  it("does not restart a scenario that is running", () => {
    const t = host([[statusChangeScenario("plug", {}), 1]]);
    t.executors.set("plug", {});
    handleStatusChangeAutoTrigger(
      t.host,
      1,
      OCPPStatus.Available,
      OCPPStatus.Preparing,
    );
    expect(t.runs).toEqual([]);
  });

  it("does nothing unless the charge point is Available", () => {
    const t = host(
      [[statusChangeScenario("plug", {}), 1]],
      OCPPStatus.Unavailable,
    );
    handleStatusChangeAutoTrigger(
      t.host,
      1,
      OCPPStatus.Available,
      OCPPStatus.Preparing,
    );
    expect(t.runs).toEqual([]);
  });

  it("a manual scenario is not a statusChange trigger", () => {
    const t = host([[startScenario("manual"), 1]]);
    handleStatusChangeAutoTrigger(
      t.host,
      1,
      OCPPStatus.Available,
      OCPPStatus.Preparing,
    );
    expect(t.runs).toEqual([]);
  });
});
