import { afterEach, describe, expect, it, mock } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  VirtualClock,
  type SimClock,
} from "@ocpp-cp-simulator/core/cp/shared/clock";

/**
 * A `cp.update` rebuild replaces the station: the old instance must stop
 * every timer of its own, and the periodic 1.6 MeterValues sampler of a
 * transaction it was running above all. Before, that sampler kept firing on
 * the discarded instance and queued MeterValues rows under the same `cp_id`
 * (the boot gate is closed), which the next start would replay to the CSMS
 * for a transaction the rebuild had already reported as interrupted (#447).
 */

const clock = new VirtualClock();
let instances = 0;
// Each charge point gets its own scoped view of one virtual clock, so the
// timers of the old and the new instance can be told apart.
mock.module("../../timeScale", () => ({
  MAX_TIME_SCALE: 10_000,
  setProcessTimeScale: () => {},
  getProcessTimeScale: () => 1,
  processClock: (): SimClock => clock,
  processSteppedTime: () => null,
  processSimulationOptions: (): { clock: SimClock } => ({
    clock: clock.scoped(`cp-${++instances}`),
  }),
}));

const { BunSqliteDatabase } =
  await import("@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase");
const { CPRegistry } = await import("../CPRegistry");
const { EventBus } = await import("../eventBus");

const dbPaths: string[] = [];
afterEach(() => {
  for (const path of dbPaths.splice(0)) {
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(path + suffix, { force: true });
  }
});

const CP_INIT = {
  cpId: "CP-UPD",
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 1,
  vendor: "test",
  model: "test",
  basicAuth: null,
};

interface ConfigurableCp {
  _chargePoint: {
    configuration: { applyChange(key: string, value: string): unknown };
  };
}

function configure(svc: unknown): void {
  const cp = (svc as ConfigurableCp)._chargePoint;
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  cp.configuration.applyChange("MeterValueSampleInterval", "1");
}

describe("cp.update retires the replaced station", () => {
  it("stops the old instance's periodic MeterValues sampler", async () => {
    const path = resolve(
      tmpdir(),
      `test-update-retire-${Date.now()}-${Math.random().toString(36).slice(2)}.db`,
    );
    dbPaths.push(path);
    const database = BunSqliteDatabase.open(path);
    const registry = new CPRegistry(new EventBus(), database);
    try {
      const svc = registry.create(CP_INIT, { seedDefault: false });
      configure(svc);
      svc.startTransaction(1, "TAG-UPD");
      await clock.advanceBy(3_000);
      const meterRows = () =>
        database.all<{ n: number }>(
          "SELECT COUNT(*) AS n FROM pending_messages WHERE cp_id = ? AND action = 'MeterValues'",
          [CP_INIT.cpId],
        )[0]!.n;
      // The sampler runs offline before the update (§3.7): the test sees it.
      expect(meterRows()).toBeGreaterThan(0);

      // A changed connector count: the replacement starts clean (an update of
      // the same shape carries the transaction over, see updateOpenState).
      registry.update({ ...CP_INIT, connectors: 2 });
      const afterUpdate = meterRows();
      await clock.advanceBy(10_000);

      // Nothing more from the discarded instance.
      expect(meterRows()).toBe(afterUpdate);
      // The replacement still reports the lost transaction as interrupted.
      expect(
        registry.chargingSessions.list({ cpId: CP_INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "interrupted" }]);
    } finally {
      registry.shutdownAll();
      database.close();
    }
  });

  it("leaves one sampler, not two, after an update of the same shape", async () => {
    const path = resolve(
      tmpdir(),
      `test-update-one-sampler-${Date.now()}-${Math.random().toString(36).slice(2)}.db`,
    );
    dbPaths.push(path);
    const database = BunSqliteDatabase.open(path);
    const registry = new CPRegistry(new EventBus(), database);
    try {
      const svc = registry.create(CP_INIT, { seedDefault: false });
      configure(svc);
      svc.startTransaction(1, "TAG-UPD");
      await clock.advanceBy(3_000);
      const meterRows = () =>
        database.all<{ n: number }>(
          "SELECT COUNT(*) AS n FROM pending_messages WHERE cp_id = ? AND action = 'MeterValues'",
          [CP_INIT.cpId],
        )[0]!.n;
      // What the one running sampler adds over ten seconds.
      const beforeWindow = meterRows();
      await clock.advanceBy(10_000);
      const perWindow = meterRows() - beforeWindow;
      expect(perWindow).toBeGreaterThan(0);

      // The transaction goes on in the replacement, which samples it itself.
      registry.update({ ...CP_INIT, vendor: "test-2" });
      const afterUpdate = meterRows();
      await clock.advanceBy(10_000);

      expect(meterRows() - afterUpdate).toBe(perWindow);
    } finally {
      registry.shutdownAll();
      database.close();
    }
  });
});
