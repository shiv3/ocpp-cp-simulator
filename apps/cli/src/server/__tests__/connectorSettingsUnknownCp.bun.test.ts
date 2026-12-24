import { describe, expect, it } from "bun:test";

import { SqliteConnectorSettingsRepository } from "@ocpp-cp-simulator/client/sqlite/SqliteConnectorSettingsRepository";
import type { AutoTrafficConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/AutoTraffic";
import type { AutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { SqliteScenarioRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/SqliteScenarioRepository";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { RegistryChargePointService } from "../RegistryChargePointService";

/**
 * A connector-settings save for an id no charge point has is refused before
 * anything is stored. Before, the auto-traffic save wrote its row and only
 * then failed, and the auto-meter save did not check at all: a station
 * created later under that id inherited the row (and its auto traffic).
 */

const AUTO_METER: AutoMeterValueConfig = {
  enabled: true,
  curvePoints: [
    { time: 0, value: 0 },
    { time: 600, value: 12 },
  ],
  intervalSeconds: 15,
  autoCalculateInterval: false,
  stopAtTargetSoc: true,
};

const AUTO_TRAFFIC: AutoTrafficConfig = {
  enabled: true,
  seed: 1,
  minDurationSec: 60,
  maxDurationSec: 120,
  minGapSec: 60,
  maxGapSec: 120,
  probabilityOfStart: 1,
  requireAuthorize: false,
};

function facade() {
  const database = BunSqliteDatabase.open(":memory:");
  const registry = new CPRegistry(new EventBus(), database);
  const service = new RegistryChargePointService(registry, {
    database,
    configRepository: {
      load: async () => null,
      save: async () => {},
      subscribe: () => () => {},
    },
    scenarioRepository: new SqliteScenarioRepository(database),
    connectorSettingsRepository: new SqliteConnectorSettingsRepository(
      database,
    ),
  });
  return { database, registry, service };
}

describe("connector settings of an unknown charge point", () => {
  it("are refused before a row is written", async () => {
    const { database, registry, service } = facade();
    try {
      await expect(
        service.saveAutoMeterConfig("missing-cp", 1, AUTO_METER),
      ).rejects.toThrow("cpId not found: missing-cp");
      await expect(
        service.saveAutoTrafficConfig("missing-cp", 1, AUTO_TRAFFIC),
      ).rejects.toThrow("cpId not found: missing-cp");
      expect(
        database.all("SELECT * FROM connector_settings WHERE cp_id = ?", [
          "missing-cp",
        ]),
      ).toEqual([]);
    } finally {
      registry.shutdownAll();
      database.close();
    }
  });
});
