import { beforeAll, describe, expect, it, vi } from "vitest";

import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { WireSimulatorConfig } from "@ocpp-cp-simulator/contracts/events";
import type { LocalChargePointService } from "../local/LocalChargePointService";
import type { useChargePoints as UseChargePoints } from "./useChargePoints";

/**
 * #550: in browser local mode the shared config's `txUpdatedMeterValues`
 * reaches every local charge point, on creation and on a later change.
 */
function localConfig(
  overrides: Partial<WireSimulatorConfig> = {},
): WireSimulatorConfig {
  return {
    wsURL: "ws://localhost:9000/ocpp/",
    ChargePointID: "CP-550",
    connectorNumber: 1,
    tagID: "TAG",
    ocppVersion: "OCPP-2.0.1",
    basicAuthSettings: { enabled: false, username: "" },
    autoMeterValueSetting: { enabled: false, interval: 30, value: 10 },
    Experimental: {
      ChargePointIDs: [{ ChargePointID: "CP-550", ConnectorNumber: 1 }],
      TagIDs: [],
    },
    BootNotification: null,
    ...overrides,
  };
}

// The hook is driven by hand: react is mocked, no renderer exists. The mocks
// read the current test's service and collect its effects through this holder
// (hoisted, as vi.mock is), so no state outlives a test.
const driver = vi.hoisted(() => ({
  service: undefined as unknown,
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, () => {}],
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void | (() => void)) => {
    driver.effects.push(effect);
  },
}));
vi.mock("../providers/DataProvider", () => ({
  useDataContext: () => ({ chargePointService: driver.service, mode: "local" }),
}));

function chargePointOf(service: LocalChargePointService, id: string) {
  return (
    service as unknown as {
      getExistingChargePointOrThrow(id: string): ChargePoint;
    }
  ).getExistingChargePointOrThrow(id);
}

describe("useChargePoints local mode txUpdatedMeterValues (#550)", () => {
  // The modules are loaded once. The hook checks `instanceof`, so the service
  // class must come from the module instance the hook imports. The cold load
  // of the whole core graph can exceed the default 5 s under a parallel run
  // (#1141), hence the generous hook timeout.
  let Service: typeof LocalChargePointService;
  let useChargePoints: typeof UseChargePoints;

  beforeAll(async () => {
    ({ LocalChargePointService: Service } =
      await import("../local/LocalChargePointService"));
    ({ useChargePoints } = await import("./useChargePoints"));
  }, 60_000);

  function runEffect(
    service: LocalChargePointService,
    config: WireSimulatorConfig,
  ) {
    driver.service = service;
    driver.effects = [];
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useChargePoints(config);
    driver.effects[0]();
  }

  it("passes the option to the charge points and applies a later change", async () => {
    const service = new Service();
    runEffect(service, localConfig({ txUpdatedMeterValues: true }));
    await vi.waitFor(() =>
      expect(chargePointOf(service, "CP-550").txUpdatedMeterValues).toBe(true),
    );

    runEffect(service, localConfig({ txUpdatedMeterValues: false }));
    await vi.waitFor(() =>
      expect(chargePointOf(service, "CP-550").txUpdatedMeterValues).toBe(false),
    );
  });

  it("leaves it on (#551 default) when the config does not carry it", async () => {
    const service = new Service();
    runEffect(service, localConfig());
    await vi.waitFor(() =>
      expect(chargePointOf(service, "CP-550").txUpdatedMeterValues).toBe(true),
    );
  });
});
