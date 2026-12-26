// Runs under `bun test`: a real station with a fake CSMS on a real socket, and
// the `bun:sqlite` built-in for the persistence precedence.
import { afterEach, describe, expect, it } from "bun:test";

import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { createChargePoint } from "../../cp/infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../cp/domain/types/OcppTypes";
import { makeChargePoint } from "../../cp/domain/charge-point/__tests__/chargePointFixtures";
import type { ConfigurationSeed } from "../../cp/domain/charge-point/configurationSeed";
import { Rig } from "./rig";

/**
 * `chargerCapabilities.configuration`: a seeded key is the key the station
 * answers for on the wire, and the rules of the seed hold for the CSMS.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const seeded = (
  version: "1.6" | "2.0.1",
  configuration: ConfigurationSeed,
  responders?: Parameters<typeof Rig.create>[0]["responders"],
) =>
  Rig.create({
    version,
    responders,
    transportOptions: {
      chargerCapabilities: { connectors: [], configuration },
    },
  }).then((rig) => {
    rigs.push(rig);
    return rig;
  });

const payloadOf = (frame: { payload: unknown }) =>
  frame.payload as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("OCPP 1.6: GetConfiguration and ChangeConfiguration", () => {
  it("reports the seeded keys and lists unsupported ones as unknown", async () => {
    const rig = await seeded("1.6", {
      keys: [
        { key: "ConnectionTimeOut", value: 120 },
        { key: "VendorMode", value: "eco", allowed: ["eco", "fast"] },
        { key: "VendorSerial", value: "A1", readonly: true },
      ],
      unsupported: ["LocalPreAuthorize"],
    });
    const all = payloadOf(await rig.csms.call("GetConfiguration", {}));
    const byKey = Object.fromEntries(
      (
        all.configurationKey as {
          key: string;
          readonly: boolean;
          value: string;
        }[]
      ).map((k) => [k.key, k]),
    );
    expect(byKey.ConnectionTimeOut).toEqual({
      key: "ConnectionTimeOut",
      readonly: false,
      value: "120",
    });
    expect(byKey.VendorSerial).toEqual({
      key: "VendorSerial",
      readonly: true,
      value: "A1",
    });
    expect(byKey.LocalPreAuthorize).toBeUndefined();

    const some = payloadOf(
      await rig.csms.call("GetConfiguration", {
        key: ["LocalPreAuthorize", "VendorMode"],
      }),
    );
    expect(some.unknownKey).toEqual(["LocalPreAuthorize"]);
    expect(some.configurationKey).toEqual([
      { key: "VendorMode", readonly: false, value: "eco" },
    ]);
  });

  it("answers ChangeConfiguration by the seeded rules", async () => {
    const rig = await seeded("1.6", {
      keys: [
        { key: "HeartbeatInterval", min: 10, max: 600 },
        { key: "ConnectionTimeOut", value: 45, readonly: true },
        { key: "VendorMode", value: "eco", allowed: ["eco", "fast"] },
      ],
      unsupported: ["LocalPreAuthorize"],
    });
    const status = async (key: string, value: string) =>
      payloadOf(await rig.csms.call("ChangeConfiguration", { key, value }))
        .status;
    expect(await status("HeartbeatInterval", "5")).toBe("Rejected");
    expect(await status("HeartbeatInterval", "700")).toBe("Rejected");
    expect(await status("HeartbeatInterval", "30")).toBe("Accepted");
    expect(await status("ConnectionTimeOut", "50")).toBe("Rejected");
    expect(await status("VendorMode", "slow")).toBe("Rejected");
    expect(await status("VendorMode", "fast")).toBe("Accepted");
    expect(await status("LocalPreAuthorize", "true")).toBe("NotSupported");
    const now = payloadOf(
      await rig.csms.call("GetConfiguration", {
        key: ["HeartbeatInterval", "ConnectionTimeOut", "VendorMode"],
      }),
    );
    expect(
      (now.configurationKey as { key: string; value: string }[]).map((k) => [
        k.key,
        k.value,
      ]),
    ).toEqual([
      ["HeartbeatInterval", "30"],
      ["ConnectionTimeOut", "45"],
      ["VendorMode", "fast"],
    ]);
  });
});

describe("OCPP 2.0.1: GetVariables and SetVariables", () => {
  const variable = (name: string, component = "OCPPCommCtrlr") => ({
    component: { name: component },
    variable: { name },
  });

  it("enforces seeded range and read-only through SetVariables", async () => {
    const rig = await seeded("2.0.1", {
      keys: [
        { key: "HeartbeatInterval", min: 10, max: 600 },
        // SampledDataCtrlr.TxUpdatedInterval
        { key: "MeterValueSampleInterval", value: 30, readonly: true },
      ],
    });
    const set = async (name: string, component: string, value: string) =>
      payloadOf(
        await rig.csms.call("SetVariables", {
          setVariableData: [
            { ...variable(name, component), attributeValue: value },
          ],
        }),
      ).setVariableResult[0];
    expect(
      (await set("HeartbeatInterval", "OCPPCommCtrlr", "5")).attributeStatus,
    ).toBe("Rejected");
    expect(
      (await set("HeartbeatInterval", "OCPPCommCtrlr", "30")).attributeStatus,
    ).toBe("Accepted");
    const readOnly = await set("TxUpdatedInterval", "SampledDataCtrlr", "60");
    expect(readOnly.attributeStatus).toBe("Rejected");
    expect(readOnly.attributeStatusInfo.reasonCode).toBe("ReadOnly");
    const got = payloadOf(
      await rig.csms.call("GetVariables", {
        getVariableData: [
          variable("HeartbeatInterval"),
          variable("TxUpdatedInterval", "SampledDataCtrlr"),
        ],
      }),
    ).getVariableResult;
    expect(
      got.map((g: { attributeValue: string }) => g.attributeValue),
    ).toEqual(["30", "30"]);
  });

  it("a key reported as unsupported is not a variable of the station", async () => {
    const rig = await seeded("2.0.1", { unsupported: ["OfflineThreshold"] });
    const got = payloadOf(
      await rig.csms.call("GetVariables", {
        getVariableData: [variable("OfflineThreshold")],
      }),
    ).getVariableResult[0];
    expect(got.attributeStatus).toBe("UnknownVariable");
    const set = payloadOf(
      await rig.csms.call("SetVariables", {
        setVariableData: [
          { ...variable("OfflineThreshold"), attributeValue: "20" },
        ],
      }),
    ).setVariableResult[0];
    expect(set.attributeStatus).toBe("UnknownVariable");
  });
});

describe("the station acts on a seeded key", () => {
  it("OCPP 2.0.1: a seeded HeartbeatInterval drives the heartbeat when the boot answer gives none", async () => {
    const rig = await seeded(
      "2.0.1",
      { keys: [{ key: "HeartbeatInterval", value: 1 }] },
      {
        BootNotification: () => ({
          status: "Accepted",
          currentTime: new Date().toISOString(),
          interval: 0,
        }),
      },
    );
    const beat = await rig.csms.waitForCall("Heartbeat", { timeoutMs: 5_000 });
    expect(beat.action).toBe("Heartbeat");
  });
});

describe("precedence with the state database", () => {
  const withSeed = (
    db: BunSqliteDatabase,
    keys: NonNullable<ConfigurationSeed["keys"]>,
  ) =>
    makeChargePoint({
      id: "cp-seed-precedence",
      database: db,
      chargerCapabilities: { connectors: [], configuration: { keys } },
    });

  it("a value the CSMS changed and the database kept beats the seed, while it still fits", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const first = withSeed(db, [{ key: "HeartbeatInterval", value: 120 }]);
      expect(first.configuration.getInteger("HeartbeatInterval")).toBe(120);
      expect(first.configuration.applyChange("HeartbeatInterval", "200")).toBe(
        "Accepted",
      );
      first.dispose();

      // Same seed: the kept value wins.
      const same = withSeed(db, [{ key: "HeartbeatInterval", value: 120 }]);
      expect(same.configuration.getInteger("HeartbeatInterval")).toBe(200);
      same.dispose();

      // The seed now forbids that value: it is dropped, the seed value stands.
      const narrower = withSeed(db, [
        { key: "HeartbeatInterval", value: 400, min: 300 },
      ]);
      expect(narrower.configuration.getInteger("HeartbeatInterval")).toBe(400);
      narrower.dispose();

      // The seed makes the key read-only: a kept override is not put back.
      const locked = withSeed(db, [
        { key: "HeartbeatInterval", value: 90, readonly: true },
      ]);
      expect(locked.configuration.getInteger("HeartbeatInterval")).toBe(90);
      locked.dispose();
    } finally {
      db.close();
    }
  });

  it("the station option for a key beats the seed", () => {
    const cp = createChargePoint(
      "cp-seed-option",
      DefaultBootNotification,
      1,
      "ws://localhost:8080",
      null,
      null,
      null,
      {},
      [],
      "OCPP-1.6J",
      {
        ws: { pingIntervalSeconds: 20 },
        chargerCapabilities: {
          connectors: [],
          configuration: {
            keys: [{ key: "WebSocketPingInterval", value: 5 }],
          },
        },
      },
    );
    try {
      expect(cp.configuration.getInteger("WebSocketPingInterval")).toBe(20);
    } finally {
      cp.dispose();
    }
  });
});
