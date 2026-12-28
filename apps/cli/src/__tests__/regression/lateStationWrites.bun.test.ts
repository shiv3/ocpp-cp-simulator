// A scenario run ends a moment after the station it ran on was taken down. What
// it still wants to store must not reach the database: the rows belong to the
// station that took over, or to nobody.
import { afterEach, expect, it } from "bun:test";
import {
  ScenarioNodeType,
  type ScenarioDefinition,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import {
  startMockCsms,
  type MockCsms,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/__tests__/mockCsms";
import { CPRegistry } from "../../server/CPRegistry";
import { EventBus } from "../../server/eventBus";
import {
  exportSnapshotFile,
  importSnapshotFile,
} from "../../server/registry/snapshotFile";
import { testCpInit } from "../testCpInit";

const CP = "CP-LATE";

/** Writes a value into the register, then waits. */
const parked = {
  id: "parked",
  name: "Parked",
  targetType: "connector",
  targetId: 1,
  nodes: [
    { id: "start", type: ScenarioNodeType.START, data: { label: "S" } },
    {
      id: "meter",
      type: ScenarioNodeType.METER_VALUE,
      data: { label: "M", value: 11, sendMessage: false },
    },
    {
      id: "hold",
      type: ScenarioNodeType.DELAY,
      data: { label: "H", delaySeconds: 3_600 },
    },
    { id: "end", type: ScenarioNodeType.END, data: { label: "E" } },
  ].map((node) => ({ ...node, position: { x: 0, y: 0 } })),
  edges: [
    { id: "e1", source: "start", target: "meter" },
    { id: "e2", source: "meter", target: "hold" },
    { id: "e3", source: "hold", target: "end" },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  defaultExecutionMode: "oneshot",
  enabled: true,
  trigger: { type: "manual" },
} as unknown as ScenarioDefinition;

/** Asks the CSMS, and waits for its answer. */
const starting = {
  ...parked,
  id: "starting",
  nodes: parked.nodes.map((node) =>
    node.id === "hold"
      ? {
          ...node,
          type: ScenarioNodeType.TRANSACTION,
          data: { label: "T", action: "start", tagId: "TAG" },
        }
      : node,
  ),
} as ScenarioDefinition;

let registry: CPRegistry;
let db: BunSqliteDatabase;
let csms: MockCsms | undefined;
const events: string[] = [];
afterEach(async () => {
  registry.shutdownAll();
  await csms?.stop();
  db.close();
  csms = undefined;
  events.length = 0;
});

const position = () =>
  db.all<{ scenario_position_json: string | null }>(
    "SELECT scenario_position_json FROM connector_runtime WHERE cp_id = ?",
    [CP],
  )[0]?.scenario_position_json;

/** Every row of the database, but for the log of a station that runs on. */
const stored = () =>
  Object.fromEntries(
    db
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'logs'",
      )
      .map(({ name }) => [name, db.all(`SELECT * FROM "${name}"`)]),
  );

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Answer what the station sends until it sends `last`, which stays open. */
async function answerUntil(
  { received, replyCallResult }: MockCsms,
  last: string,
) {
  for (let next = 0; ; next++) {
    while (received.length <= next) await Bun.sleep(1);
    const [kind, messageId, action] = received[next]!;
    if (kind !== 2) continue;
    if (action === last) return;
    replyCallResult(
      String(messageId),
      action === "BootNotification"
        ? {
            status: "Accepted",
            currentTime: "2026-01-01T00:00:00.000Z",
            interval: 3_600,
          }
        : {},
    );
  }
}

/** A station whose `scenario` has stored a position and waits. */
async function running(scenario: ScenarioDefinition) {
  db = BunSqliteDatabase.open(":memory:");
  const bus = new EventBus();
  registry = new CPRegistry(bus, db, {} as never);
  bus.subscribe("*", ({ cpId, evt }) => events.push(`${cpId} ${evt.event}`));
  const service = registry.create(
    testCpInit({ cpId: CP, ...(csms && { wsUrl: csms.url }) }),
    { seedDefault: false },
  );
  // A station that is online starts it by itself.
  const id = service.loadScenario(1, scenario);
  if (csms) {
    void service.connect();
    await answerUntil(csms, "Authorize");
  } else service.runScenario(1, id);
  await settle();
  expect(position()).toContain("meter");
}

const TAKEN_DOWN: Record<string, () => void> = {
  deleted: () => void registry.remove(CP),
  replaced: () => void registry.update(testCpInit({ cpId: CP })),
  "replaced by its snapshot": () => {
    const context = registry.restoreContext();
    const file = exportSnapshotFile(context, CP, true);
    // The file is of an earlier moment than what the station holds.
    registry.get(CP)!.chargePoint.getConnector(1)!.meterValue = 77;
    importSnapshotFile(context, CP, file, { replace: true });
  },
};

for (const [how, takeDown] of Object.entries(TAKEN_DOWN)) {
  it(`a run that waits does nothing after its station is ${how}`, async () => {
    await running(parked);
    takeDown();
    const [rows, seen] = [stored(), events.length];
    if (how === "deleted") expect(rows.connector_runtime).toEqual([]);
    await settle();
    expect(stored()).toEqual(rows);
    expect(events.slice(seen)).toEqual([]);
  });
}

it("the connector is the one of the imported file, not of the old station", async () => {
  await running(parked);
  TAKEN_DOWN["replaced by its snapshot"]!();
  await settle();
  const [row] = db.all<{ meter_value_wh: number }>(
    "SELECT meter_value_wh FROM connector_runtime WHERE cp_id = ?",
    [CP],
  );
  expect(row?.meter_value_wh).toBe(11);
});

it("a run that waits for the CSMS does nothing after its station is deleted", async () => {
  csms = startMockCsms();
  await running(starting);
  const { length } = csms.received;
  registry.remove(CP);
  const [rows, seen] = [stored(), events.length];
  await settle();
  expect(stored()).toEqual(rows);
  expect(events.slice(seen)).toEqual([]);
  expect(csms.received.slice(length)).toEqual([]);
});

it("a run that waits for the CSMS does nothing after its station is replaced", async () => {
  csms = startMockCsms();
  await running(starting);
  const { length } = csms.received;
  registry.update(testCpInit({ cpId: CP, wsUrl: csms.url }));
  const [rows, seen] = [stored(), events.length];
  await settle();
  expect(stored()).toEqual(rows);
  expect(events.slice(seen)).toEqual([]);
  expect(csms.received.slice(length)).toEqual([]);
});
