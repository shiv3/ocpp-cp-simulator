import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChargePoint } from "../ChargePoint";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../types/OcppTypes";
import type { Transaction } from "../../connector/Transaction";
import { chargerCapabilitiesProblem } from "../ChargerCapabilities";
import {
  ConfigurationSeedError,
  type ConfigurationSeed,
} from "../configurationSeed";
import { chargerCapabilitiesSchema } from "@ocpp-cp-simulator/contracts/chargerCapabilities";

/**
 * `chargerCapabilities.configuration` seeds the station's real configuration
 * store: the same store ChangeConfiguration, SetVariables and every reader
 * of the station use.
 */
function station(
  seed: ConfigurationSeed | undefined,
  options: { version?: string; database?: null } = {},
): ChargePoint {
  const cp = createChargePoint(
    "CP-SEED",
    DefaultBootNotification,
    1,
    "ws://csms.example/ocpp",
    null,
    null,
    null,
    {},
    [],
    options.version ?? "OCPP-1.6J",
    seed === undefined
      ? {}
      : { chargerCapabilities: { connectors: [], configuration: seed } },
  );
  cp.events.on("error", () => undefined);
  return cp;
}

const value = (cp: ChargePoint, key: string) =>
  cp.configuration.get(key)?.value;

afterEach(() => vi.useRealTimers());

describe("configuration seed: values and rules", () => {
  it("no seed leaves the default configuration unchanged", () => {
    const plain = station(undefined);
    const empty = station({});
    expect(empty.configuration.all()).toEqual(plain.configuration.all());
    plain.dispose();
    empty.dispose();
  });

  it("starts a built-in key at the seeded value, readonly flag included", () => {
    const cp = station({
      keys: [
        { key: "HeartbeatInterval", value: 120 },
        { key: "MeterValueSampleInterval", value: 30, readonly: true },
        { key: "MeterValuesSampledData", value: ["Voltage"] },
      ],
    });
    expect(value(cp, "HeartbeatInterval")).toBe(120);
    expect(value(cp, "MeterValueSampleInterval")).toBe(30);
    expect(value(cp, "MeterValuesSampledData")).toEqual(["Voltage"]);
    expect(cp.configuration.get("MeterValueSampleInterval")?.key.readonly).toBe(
      true,
    );
    // Unlisted keys keep their default.
    expect(value(cp, "ConnectionTimeOut")).toBe(60);
    cp.dispose();
  });

  it("enforces range, allowed values, list length and read-only in ChangeConfiguration", () => {
    const cp = station({
      keys: [
        { key: "HeartbeatInterval", min: 10, max: 600 },
        {
          key: "MeterValuesSampledData",
          value: ["Voltage"],
          allowed: ["Energy.Active.Import.Register", "Voltage"],
          maxItems: 2,
        },
        { key: "ConnectionTimeOut", value: 45, readonly: true },
      ],
    });
    const change = (k: string, v: string) => cp.configuration.applyChange(k, v);
    expect(change("HeartbeatInterval", "9")).toBe("Rejected");
    expect(change("HeartbeatInterval", "601")).toBe("Rejected");
    expect(change("HeartbeatInterval", "10")).toBe("Accepted");
    expect(value(cp, "HeartbeatInterval")).toBe(10);
    expect(change("MeterValuesSampledData", "Current.Import")).toBe("Rejected");
    expect(
      change("MeterValuesSampledData", "Voltage,Energy.Active.Import.Register"),
    ).toBe("Accepted");
    expect(
      change(
        "MeterValuesSampledData",
        "Voltage,Energy.Active.Import.Register,Voltage",
      ),
    ).toBe("Rejected");
    expect(change("ConnectionTimeOut", "50")).toBe("Rejected");
    expect(value(cp, "ConnectionTimeOut")).toBe(45);
    cp.dispose();
  });

  it("a seeded range narrows a built-in range and the built-in range stays", () => {
    // ClockAlignedDataInterval is 0..86400 in the simulator itself.
    const cp = station({
      keys: [{ key: "ClockAlignedDataInterval", min: 60, value: 900 }],
    });
    expect(cp.configuration.applyChange("ClockAlignedDataInterval", "30")).toBe(
      "Rejected",
    );
    expect(
      cp.configuration.applyChange("ClockAlignedDataInterval", "90000"),
    ).toBe("Rejected");
    expect(
      cp.configuration.applyChange("ClockAlignedDataInterval", "300"),
    ).toBe("Accepted");
    cp.dispose();
  });

  it("declares vendor-specific keys, typed, writable or read-only", () => {
    const cp = station({
      keys: [
        { key: "VendorLevel", value: 3, min: 1, max: 5 },
        { key: "VendorMode", value: "eco", allowed: ["eco", "fast"] },
        { key: "VendorFlag", value: true, readonly: true },
        { key: "VendorList", value: ["a"], maxItems: 2 },
      ],
    });
    const { known } = cp.configuration.read([
      "VendorLevel",
      "VendorMode",
      "VendorFlag",
      "VendorList",
    ]);
    expect(known.map((e) => [e.key.name, e.key.type, e.key.readonly])).toEqual([
      ["VendorLevel", "integer", false],
      ["VendorMode", "string", false],
      ["VendorFlag", "boolean", true],
      ["VendorList", "array", false],
    ]);
    expect(cp.configuration.applyChange("VendorLevel", "6")).toBe("Rejected");
    expect(cp.configuration.applyChange("VendorLevel", "5")).toBe("Accepted");
    expect(cp.configuration.applyChange("VendorMode", "slow")).toBe("Rejected");
    expect(cp.configuration.applyChange("VendorMode", "fast")).toBe("Accepted");
    expect(cp.configuration.applyChange("VendorFlag", "false")).toBe(
      "Rejected",
    );
    expect(cp.configuration.applyChange("VendorList", "a,b,c")).toBe(
      "Rejected",
    );
    cp.dispose();
  });

  it("keys reported as unsupported are unknown to every reader", () => {
    const cp = station({
      keys: [{ key: "HeartbeatInterval", value: 60 }],
      unsupported: ["LocalPreAuthorize", "NoSuchKey"],
    });
    const { known, unknown } = cp.configuration.read([
      "LocalPreAuthorize",
      "NoSuchKey",
      "HeartbeatInterval",
    ]);
    expect(unknown).toEqual(["LocalPreAuthorize", "NoSuchKey"]);
    expect(known.map((e) => e.key.name)).toEqual(["HeartbeatInterval"]);
    expect(cp.configuration.applyChange("LocalPreAuthorize", "true")).toBe(
      "NotSupported",
    );
    // The station's own reads fall back to the built-in default.
    expect(cp.configuration.localPreAuthorize()).toBe(false);
    cp.dispose();
  });

  it("lists a standard key the simulator leaves out of the default list (BlinkRepeat)", () => {
    const cp = station({ keys: [{ key: "BlinkRepeat", value: 3 }] });
    expect(value(cp, "BlinkRepeat")).toBe(3);
    expect(cp.configuration.applyChange("BlinkRepeat", "4")).toBe("Accepted");
    cp.dispose();
  });
});

/** A station with extra capability blocks, transport options or a CpoName. */
function stationWith(
  seed: ConfigurationSeed,
  extra: {
    version?: string;
    capabilities?: Record<string, unknown>;
    transport?: Record<string, unknown>;
    cpoName?: string;
  },
): ChargePoint {
  const cp = createChargePoint(
    "CP-SEED-X",
    DefaultBootNotification,
    1,
    "ws://csms.example/ocpp",
    null,
    null,
    null,
    {},
    [],
    extra.version ?? "OCPP-1.6J",
    {
      ...extra.transport,
      chargerCapabilities: {
        connectors: [],
        configuration: seed,
        ...extra.capabilities,
      },
    },
    undefined,
    undefined,
    extra.cpoName,
  );
  cp.events.on("error", () => undefined);
  return cp;
}

describe("configuration seed: the station options and the keys a feature defines", () => {
  it("a station option beats a seeded read-only flag and is applied", () => {
    const cp = stationWith(
      { keys: [{ key: "WebSocketPingInterval", value: 5, readonly: true }] },
      { transport: { ws: { pingIntervalSeconds: 20 } } },
    );
    expect(value(cp, "WebSocketPingInterval")).toBe(20);
    expect(cp.configuration.applyChange("WebSocketPingInterval", "30")).toBe(
      "Rejected",
    );
    cp.dispose();
  });

  it("refuses a station option the seeded range or allowed values forbid", () => {
    expect(() =>
      stationWith(
        { keys: [{ key: "WebSocketPingInterval", value: 5, max: 10 }] },
        { transport: { ws: { pingIntervalSeconds: 20 } } },
      ),
    ).toThrow(/ws\.pingIntervalSeconds.*WebSocketPingInterval/);
    expect(() =>
      stationWith(
        { keys: [{ key: "CpoName", value: "A", allowed: ["A", "B"] }] },
        { cpoName: "C" },
      ),
    ).toThrow(/cpoName.*CpoName/);
    expect(() =>
      stationWith({ unsupported: ["CpoName"] }, { cpoName: "C" }),
    ).toThrow(/cpoName.*CpoName/);
  });

  it("a key an enabled feature defines can be seeded", () => {
    const cp = stationWith(
      {
        keys: [
          { key: "TariffCostCurrency", value: "JPY" },
          { key: "TariffFallbackMessage", value: "Pay at the desk" },
        ],
      },
      { version: "OCPP-2.0.1", capabilities: { tariffCost: {} } },
    );
    expect(value(cp, "TariffCostCurrency")).toBe("JPY");
    expect(value(cp, "TariffFallbackMessage")).toBe("Pay at the desk");
    cp.dispose();
  });

  it("a seeded rule on a feature key holds, and a seed for a feature that is off is refused", () => {
    const cp = stationWith(
      {
        keys: [{ key: "TariffCostCurrency", value: "JPY", readonly: true }],
      },
      { version: "OCPP-2.0.1", capabilities: { tariffCost: {} } },
    );
    expect(cp.configuration.applyChange("TariffCostCurrency", "USD")).toBe(
      "Rejected",
    );
    cp.dispose();
    expect(() =>
      stationWith(
        { keys: [{ key: "TariffCostCurrency", value: "JPY" }] },
        { version: "OCPP-2.0.1" },
      ),
    ).toThrow(/station feature that is off/);
  });

  it("a key reported unsupported stays unknown when a feature defines it later", () => {
    const cp = stationWith(
      { unsupported: ["TariffCostCurrency"] },
      { version: "OCPP-2.0.1", capabilities: { tariffCost: {} } },
    );
    expect(cp.configuration.get("TariffCostCurrency")).toBeUndefined();
    expect(cp.configuration.applyChange("TariffCostCurrency", "USD")).toBe(
      "NotSupported",
    );
    expect(cp.configuration.get("TariffFallbackMessage")).toBeDefined();
    cp.dispose();
  });

  it("refuses an unsupported key that powerSharing declares as its limit", () => {
    expect(() =>
      stationWith(
        { unsupported: ["SiteLimit"] },
        {
          capabilities: {
            powerSharing: { currentLimit: { key: "SiteLimit", valueA: 32 } },
          },
        },
      ),
    ).toThrow(/SiteLimit.*unsupported/);
  });
});

describe("configuration seed: what is refused (no silent ignoring)", () => {
  const refuses = (
    seed: ConfigurationSeed,
    message: RegExp,
    version = "OCPP-1.6J",
  ) => {
    expect(() => station(seed, { version })).toThrow(ConfigurationSeedError);
    expect(() => station(seed, { version })).toThrow(message);
  };

  it("a built-in key of another type", () => {
    refuses(
      { keys: [{ key: "HeartbeatInterval", type: "string", value: "x" }] },
      /integer key, not string/,
    );
  });

  it("a value of the wrong type or outside the key's own range", () => {
    refuses(
      {
        keys: [
          { key: "HeartbeatInterval", value: "fast" as unknown as number },
        ],
      },
      /does not match type integer/,
    );
    refuses(
      { keys: [{ key: "HeartbeatInterval", value: 5, min: 10 }] },
      /breaks the key's own range/,
    );
  });

  it("a constraint that does not fit the built-in type of the key", () => {
    refuses(
      { keys: [{ key: "HeartbeatInterval", allowed: ["1", "2"] }] },
      /allowed applies to a string or list key/,
    );
    refuses(
      { keys: [{ key: "AuthorizeRemoteTxRequests", min: 0 }] },
      /min applies to an integer key/,
    );
    refuses(
      { keys: [{ key: "HeartbeatInterval", maxItems: 3 }] },
      /maxItems applies to a list key/,
    );
    refuses(
      { keys: [{ key: "SignedMeterDataMode", max: 5 }] },
      /max applies to an integer key/,
    );
  });

  it("making a read-only built-in key writable", () => {
    refuses(
      { keys: [{ key: "NumberOfConnectors", readonly: false }] },
      /cannot be made writable/,
    );
  });

  it("widening a built-in bound", () => {
    refuses(
      { keys: [{ key: "ClockAlignedDataInterval", min: -1 }] },
      /below the key's own minimum 0/,
    );
    refuses(
      { keys: [{ key: "ClockAlignedDataInterval", max: 100000 }] },
      /above the key's own maximum 86400/,
    );
    refuses(
      {
        keys: [{ key: "SignedMeterDataMode", allowed: ["valid", "nonsense"] }],
      },
      /allowed lists a value the key itself does not accept/,
    );
  });

  it("a key the station options own", () => {
    for (const key of ["SecurityProfile", "AuthorizationKey", "OcppServer"]) {
      refuses({ keys: [{ key, value: "x" }] }, /station options/);
    }
    refuses({ unsupported: ["SecurityProfile"] }, /station needs it/);
  });

  it("the read-only flag of a key an access key governs", () => {
    refuses(
      { keys: [{ key: "AuthorizeRemoteTxRequests", readonly: true }] },
      /AuthorizeRemoteTxRequestsReadOnly/,
    );
  });

  it("a vendor key without a value, and a key of a feature that is off", () => {
    refuses({ keys: [{ key: "VendorKey" }] }, /needs a value/);
    refuses(
      { keys: [{ key: "TxStartPoint", value: ["Authorized"] }] },
      /station feature that is off or to another OCPP version/,
    );
  });

  it("a vendor-specific key on an OCPP 2.x station", () => {
    refuses(
      { keys: [{ key: "VendorKey", value: 1 }] },
      /OCPP 1\.6 only/,
      "OCPP-2.0.1",
    );
  });

  it("seed problems found before a station exists", () => {
    const problem = (configuration: unknown) =>
      chargerCapabilitiesProblem({ connectors: [], configuration });
    expect(
      problem({
        keys: [
          { key: "A", value: 1 },
          { key: "A", value: 2 },
        ],
      }),
    ).toMatch(/twice/);
    expect(
      problem({ keys: [{ key: "A", value: 1 }], unsupported: ["A"] }),
    ).toMatch(/both in keys and in unsupported/);
    expect(problem({ keys: [{ key: "A", value: 1, min: 9, max: 3 }] })).toMatch(
      /min is above max/,
    );
    expect(problem({ keys: [{ key: "A", value: "x", min: 1 }] })).toMatch(
      /applies to an integer key/,
    );
    expect(problem({ keys: [{ key: "has space", value: 1 }] })).toMatch(
      /printable ASCII/,
    );
    expect(problem({ keys: [{ key: "A", value: 1, extra: 1 }] })).toMatch(
      /not a field/,
    );
    expect(problem({ keys: [{ key: "A", value: 1 }] })).toBeNull();
  });

  it("the control-plane schema accepts the block and rejects stray fields", () => {
    const base = {
      connectors: [],
      configuration: { keys: [{ key: "A", value: 1 }], unsupported: ["B"] },
    };
    expect(chargerCapabilitiesSchema.safeParse(base).success).toBe(true);
    expect(
      chargerCapabilitiesSchema.safeParse({
        connectors: [],
        configuration: { keys: [{ key: "A", value: 1, nope: true }] },
      }).success,
    ).toBe(false);
  });
});

describe("configuration seed: the station acts on it", () => {
  const samplers = (cp: ChargePoint) =>
    (cp as unknown as { _periodicSamplers: Map<number, unknown> })
      ._periodicSamplers;
  const begin = (cp: ChargePoint): void => {
    cp.getConnector(1)!.beginTransaction({
      id: 5,
      connectorId: 1,
      tagId: "TAG",
      meterStart: 0,
      meterStop: null,
      startTime: new Date(),
      stopTime: null,
      meterSent: false,
    } as Transaction);
  };

  it("a seeded MeterValueSampleInterval sets the sampling cadence", () => {
    vi.useFakeTimers();
    const cp = station({
      keys: [{ key: "MeterValueSampleInterval", value: 7 }],
    });
    const sent = vi
      .spyOn(cp, "sendScheduledMeterValue")
      .mockImplementation(() => undefined);
    begin(cp);
    vi.advanceTimersByTime(6_999);
    expect(sent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sent).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(7_000);
    expect(sent).toHaveBeenCalledTimes(2);
    cp.dispose();
  });

  it("a seeded MeterValueSampleInterval of 0 arms no sampler", () => {
    const cp = station({
      keys: [{ key: "MeterValueSampleInterval", value: 0 }],
    });
    begin(cp);
    expect(samplers(cp).size).toBe(0);
    cp.dispose();
  });

  it("a seeded ClockAlignedDataInterval reaches the aligned scheduler", () => {
    const cp = station({
      keys: [{ key: "ClockAlignedDataInterval", value: 900 }],
    });
    expect(cp.configuration.clockAlignedDataInterval()).toBe(900);
    cp.dispose();
  });
});
