import { describe, expect, it } from "vitest";
import type { ChargePoint } from "../charge-point/ChargePoint";
import { defaultConfiguration } from "../charge-point/Configuration";
import { tariffCostConfiguration } from "../charge-point/tariffCostKeys";
import { displayMessageConfiguration } from "../charge-point/displayMessageKeys";
import { externalLimitConfiguration } from "../charge-point/externalLimitKeys";
import { networkFailoverConfiguration } from "../charge-point/networkFailoverKeys";
import {
  createDeviceModelRegistry,
  DEVICE_MODEL,
  deviceModelVariableId,
  type DeviceModelVariableDef,
} from "./DeviceModelRegistry";

/** #604: the registry's metadata, its consistency with the store, #569's rule. */

const cpOf = (ocppVersion: string) =>
  ({
    connectorNumber: 1,
    wsUrl: "ws://csms.example/ocpp/",
    ocppVersion,
    supportsWebSocketPing: true,
  }) as ChargePoint;

/**
 * Variables ReadOnly on 2.x although the 1.6 key they share is writable: the
 * simulator has no 2.x behavior behind a write (#704, #569).
 */
const READ_ONLY_OVER_WRITABLE_KEY = new Set([
  "SecurityCtrlr/SecurityProfile",
  "OCPPCommCtrlr/UnlockOnEVSideDisconnect",
]);
/** Decimal variables kept in a string key (the store has no decimal type);
 *  SetVariables checks the decimal before storing it. */
const DECIMAL_OVER_STRING_KEY = new Set([
  "SmartChargingCtrlr/LimitChangeSignificance",
]);

describe("DEVICE_MODEL", () => {
  it("has the components of #604", () => {
    for (const name of [
      "ChargingStation",
      "ClockCtrlr",
      "DeviceDataCtrlr",
      "TariffCostCtrlr",
      "ISO15118Ctrlr",
      "TxCtrlr",
      "SecurityCtrlr",
    ]) {
      expect(DEVICE_MODEL.hasComponent(name), name).toBe(true);
    }
    expect(DEVICE_MODEL.hasComponent("NoSuchCtrlr")).toBe(false);
  });

  it("reports unit s on every seconds-valued variable, and only on those (#1068)", () => {
    // OCPP 2.0.1 Part 2 §2 / Part 4 §8 and 2.1 Part 2 give `unit s` for exactly
    // these variables that the registry carries.
    const SECONDS = [
      "AlignedDataCtrlr/Interval",
      "AlignedDataCtrlr/TxEndedInterval",
      "AuthCacheCtrlr/LifeTime",
      "OCPPCommCtrlr/HeartbeatInterval",
      "OCPPCommCtrlr/MessageAttemptInterval",
      "OCPPCommCtrlr/MessageTimeout",
      "OCPPCommCtrlr/OfflineThreshold",
      "OCPPCommCtrlr/RetryBackOffRandomRange",
      "OCPPCommCtrlr/RetryBackOffWaitMinimum",
      "OCPPCommCtrlr/WebSocketPingInterval",
      "SampledDataCtrlr/TxEndedInterval",
      "SampledDataCtrlr/TxUpdatedInterval",
      "SecurityCtrlr/CertSigningWaitMinimum",
      "TxCtrlr/EVConnectionTimeOut",
    ];
    const withUnit = DEVICE_MODEL.variables
      .filter((v) => v.unit === "s")
      .map((v) => `${v.component}/${v.variable}`)
      .sort();
    expect(withUnit).toEqual(SECONDS);
    expect(
      DEVICE_MODEL.variables.filter((v) => v.unit && v.unit !== "s"),
    ).toHaveLength(2); // the Wh / W entries, unchanged
  });

  it("never lists a writable variable without simulated behavior (#569)", () => {
    for (const v of DEVICE_MODEL.variables) {
      if (v.mutability === "ReadOnly") {
        expect(v.effect, deviceModelVariableId(v)).toBeUndefined();
      } else {
        expect(v.effect, deviceModelVariableId(v)).toBeTruthy();
        expect(v.persistence, deviceModelVariableId(v)).toBe("Persistent");
      }
    }
  });

  it("registers TxStartPoint / TxStopPoint ReadWrite with the member sets that drive the timing (#697)", () => {
    for (const name of ["TxStartPoint", "TxStopPoint"]) {
      const v = DEVICE_MODEL.find("TxCtrlr", name);
      expect(v?.mutability).toBe("ReadWrite");
      expect(v?.allowedLists?.length).toBeGreaterThan(0);
    }
  });

  it("agrees with the ConfigurationStore keys it maps onto", () => {
    const v201 = new Map(
      defaultConfiguration(cpOf("OCPP-2.0.1")).map((e) => [e.key.name, e]),
    );
    // An optional variable is checked against the keys its option adds; a
    // plain station has none of them.
    const optional = new Map(
      [
        ...tariffCostConfiguration({}),
        ...displayMessageConfiguration("OCPP-2.0.1"),
        ...externalLimitConfiguration(),
        ...networkFailoverConfiguration(),
      ].map((e) => [e.key.name, e]),
    );
    const v16 = new Set(
      defaultConfiguration(cpOf("OCPP-1.6J")).map((e) => e.key.name),
    );
    for (const def of DEVICE_MODEL.variables) {
      const id = deviceModelVariableId(def);
      if (def.persistence === "Volatile") {
        expect(v201.has(def.valueKey), id).toBe(false);
        continue;
      }
      if (def.optional === true) {
        expect(v201.has(def.valueKey), id).toBe(false);
      }
      const entry = (def.optional === true ? optional : v201).get(def.valueKey);
      expect(entry, id).toBeDefined();
      if (!entry) continue;
      if (!READ_ONLY_OVER_WRITABLE_KEY.has(id)) {
        expect(def.mutability === "ReadOnly", id).toBe(entry.key.readonly);
      } else {
        expect(def.mutability, id).toBe("ReadOnly");
        expect(entry.key.readonly, id).toBe(false);
      }
      expect(def.sharedWith16, id).toBe(v16.has(def.valueKey));
      expect(def.min, id).toBe(entry.key.min);
      expect(def.max, id).toBe(entry.key.max);
      expect(def.default, id).toEqual(entry.value);
      const expectedType = {
        integer: "integer",
        boolean: "boolean",
        // A SequenceList (#1155) is kept as a comma separated string.
        string: entry.key.allowed
          ? "OptionList"
          : def.dataType === "SequenceList"
            ? "SequenceList"
            : "string",
        array: "MemberList",
      }[entry.key.type];
      expect(def.dataType, id).toBe(
        DECIMAL_OVER_STRING_KEY.has(id) ? "decimal" : expectedType,
      );
      // A MemberList may advertise values the store does not enforce (the
      // measurands); an OptionList's values are the store's `allowed`.
      if (
        entry.key.allowed !== undefined ||
        (def.dataType !== "MemberList" && def.dataType !== "SequenceList")
      ) {
        expect(def.valuesList, id).toEqual(entry.key.allowed);
      }
    }
  });

  it("keeps ResetRetries read-write on 1.6 and 2.x (Part 2 §2.1.14)", () => {
    const resetRetries = (version: "OCPP-1.6J" | "OCPP-2.0.1") =>
      defaultConfiguration(cpOf(version)).find(
        (e) => e.key.name === "ResetRetries",
      )?.key.readonly;
    expect(resetRetries("OCPP-1.6J")).toBe(false);
    expect(resetRetries("OCPP-2.0.1")).toBe(false);
    expect(DEVICE_MODEL.find("OCPPCommCtrlr", "ResetRetries")?.mutability).toBe(
      "ReadWrite",
    );
  });

  it("reports a valuesList for every MemberList", () => {
    for (const def of DEVICE_MODEL.variables) {
      if (def.dataType === "MemberList") {
        expect(
          def.valuesList?.length,
          deviceModelVariableId(def),
        ).toBeGreaterThan(0);
      }
    }
  });

  it("resolves an instanced variable only with its instance", () => {
    expect(
      DEVICE_MODEL.find("OCPPCommCtrlr", "MessageAttempts"),
    ).toBeUndefined();
    expect(
      DEVICE_MODEL.find("OCPPCommCtrlr", "MessageAttempts", "TransactionEvent")
        ?.valueKey,
    ).toBe("TransactionMessageAttempts");
    expect(
      DEVICE_MODEL.byValueKey("TransactionMessageAttempts")?.variable,
    ).toBe("MessageAttempts");
  });
});

describe("createDeviceModelRegistry", () => {
  const components = [{ name: "C", summary: "c" }];
  const base: DeviceModelVariableDef = {
    component: "C",
    variable: "V",
    valueKey: "K",
    sharedWith16: false,
    mutability: "ReadOnly",
    dataType: "integer",
    persistence: "Persistent",
  };
  const build = (...vars: DeviceModelVariableDef[]) =>
    createDeviceModelRegistry(components, vars);

  it("accepts a consistent definition", () => {
    const registry = build({ ...base, min: 1, max: 5, default: 3 });
    expect(registry.find("C", "V")?.valueKey).toBe("K");
    expect(registry.variablesOf("C")).toHaveLength(1);
  });

  it.each<[string, DeviceModelVariableDef[], RegExp]>([
    ["duplicate", [base, base], /duplicate variable/],
    ["unknown component", [{ ...base, component: "X" }], /unknown component/],
    [
      "writable without effect",
      [{ ...base, mutability: "ReadWrite" }],
      /needs its effect/,
    ],
    [
      "writable volatile",
      [
        {
          ...base,
          mutability: "ReadWrite",
          effect: "e",
          persistence: "Volatile",
        },
      ],
      /volatile variable is read-only/,
    ],
    [
      "bounds on a string",
      [{ ...base, dataType: "string", min: 1 }],
      /non-numeric/,
    ],
    ["default out of range", [{ ...base, max: 2, default: 3 }], /above max/],
    [
      "valuesList without OptionList or MemberList",
      [{ ...base, valuesList: ["a"] }],
      /valuesList goes with OptionList, MemberList and SequenceList/,
    ],
    [
      "default outside valuesList",
      [{ ...base, dataType: "OptionList", valuesList: ["a"], default: "b" }],
      /outside valuesList/,
    ],
    [
      "a MemberList without valuesList",
      [{ ...base, dataType: "MemberList" }],
      /valuesList goes with OptionList, MemberList and SequenceList/,
    ],
    [
      "a MemberList default outside valuesList",
      [
        {
          ...base,
          dataType: "MemberList",
          valuesList: ["a", "b"],
          default: "a,c",
        },
      ],
      /outside valuesList/,
    ],
    ["shared key", [base, { ...base, variable: "W" }], /already registered/],
  ])("refuses %s", (_name, vars, message) => {
    expect(() => build(...vars)).toThrow(message);
  });
});
