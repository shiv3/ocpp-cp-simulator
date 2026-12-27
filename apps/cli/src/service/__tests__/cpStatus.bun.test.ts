import { describe, expect, test } from "bun:test";
import {
  getStatus,
  onFirmwareVersionChange,
  onSecurityCredentialsChange,
  type CpStatusHost,
} from "../cpStatus";

type ChangeFn = (key: string, value: unknown) => void;

function hostWith(init: Record<string, unknown>) {
  let onChange: ChangeFn | undefined;
  let unsubscribed = 0;
  let fwListener: (() => void) | undefined;
  const connectors = new Map<number, unknown>();
  const chargePoint = {
    id: "CP1",
    status: "Available",
    error: "",
    connectors,
    heartbeat: { intervalSeconds: 30, lastSentAt: null as Date | null },
    networkSimSummary: () => ({ mode: "off" }),
    modemState: () => undefined as unknown,
    configuration: {
      onChange(fn: ChangeFn) {
        onChange = fn;
        return () => {
          unsubscribed++;
        };
      },
    },
    events: {
      on(_name: string, fn: () => void) {
        fwListener = fn;
        return () => {};
      },
    },
  };
  const host = { chargePoint, init } as unknown as CpStatusHost;
  return {
    host,
    chargePoint,
    connectors,
    change: (k: string, v: unknown) => onChange?.(k, v),
    fire: () => fwListener?.(),
    unsubscribed: () => unsubscribed,
  };
}

describe("getStatus", () => {
  test("an empty charge point has no connectors and defaults the version", () => {
    const { host } = hostWith({ wsUrl: "ws://x", connectors: 0 });
    const s = getStatus(host);
    expect(s.id).toBe("CP1");
    expect(s.connectors).toEqual([]);
    expect(s.config!.ocppVersion).toBe("OCPP-1.6J");
    expect(s.config!.bootNotification).toBeNull();
    expect(s.heartbeat).toEqual({ intervalSeconds: 30, lastSentAt: null });
    expect("modem" in s).toBe(false);
  });

  test("an explicit ocpp version is reported as is", () => {
    const { host } = hostWith({ ocppVersion: "OCPP-2.0.1" });
    expect(getStatus(host).config!.ocppVersion).toBe("OCPP-2.0.1");
  });

  test("a connector with no transaction reports nulls for the transaction", () => {
    const { host, connectors } = hostWith({});
    connectors.set(1, {
      id: 1,
      status: "Available",
      availability: "Operative",
      meterValue: 0,
      transaction: null,
      soc: null,
      mode: "manual",
      autoResetToAvailable: true,
      autoMeterValueConfig: {},
      evSettings: {},
      chargingProfile: undefined,
      chargingProfiles: [],
      evConnection: "unplugged",
      vehicleSnapshot: () => null,
    });
    const [c] = getStatus(host).connectors;
    expect(c.transactionId).toBeNull();
    expect(c.transactionStartTime).toBeNull();
    expect(c.transactionTagId).toBeNull();
    expect(c.transactionBatteryCapacityKwh).toBeNull();
    expect(c.chargingProfile).toBeNull();
  });

  test("a running transaction reports its id, ISO start time and tag", () => {
    const { host, connectors } = hostWith({});
    connectors.set(1, {
      id: 1,
      status: "Charging",
      transaction: {
        id: 42,
        startTime: new Date("2026-12-24T00:00:00.000Z"),
        tagId: "TAG",
        batteryCapacityKwh: 60,
        meterStart: 100,
      },
      chargingProfiles: [],
      vehicleSnapshot: () => null,
      operatingPoint: () => ({ acceptedW: 11_000 }),
    });
    const [c] = getStatus(host).connectors;
    expect(c.transactionId).toBe(42);
    expect(c.transactionStartTime).toBe("2026-12-24T00:00:00.000Z");
    expect(c.transactionTagId).toBe("TAG");
    expect(c.transactionBatteryCapacityKwh).toBe(60);
    expect(c.metering).toEqual({
      powerW: 11_000,
      meterStartWh: 100,
      energyFromPower: false,
    });
  });

  test("heartbeat lastSentAt is an ISO string once sent", () => {
    const { host, chargePoint } = hostWith({});
    chargePoint.heartbeat.lastSentAt = new Date("2026-12-24T01:02:03.000Z");
    expect(getStatus(host).heartbeat!.lastSentAt).toBe(
      "2026-12-24T01:02:03.000Z",
    );
  });

  test("modem state is included only when there is one", () => {
    const { host, chargePoint } = hostWith({});
    chargePoint.modemState = () => ({ registered: true });
    expect(getStatus(host).modem).toEqual({ registered: true } as never);
  });

  test("behaviors and params are copied, and left out when unset", () => {
    const behaviors = ["a"];
    const params = { a: { x: 1 } };
    const { host } = hostWith({ behaviors, behaviorParams: params });
    const cfg = getStatus(host).config!;
    expect(cfg.behaviors).toEqual(["a"]);
    expect(cfg.behaviors).not.toBe(behaviors);
    expect(cfg.behaviorParams).toEqual(params);
    expect(cfg.behaviorParams).not.toBe(params);
    const { host: bare } = hostWith({});
    const bareCfg = getStatus(bare).config!;
    expect("behaviors" in bareCfg).toBe(false);
    expect("behaviorParams" in bareCfg).toBe(false);
  });
});

describe("onSecurityCredentialsChange", () => {
  test("an AuthorizationKey change updates init and tells the listener", () => {
    const h = hostWith({ ocppVersion: "OCPP-1.6J", wsUrl: "ws://x" });
    const seen: unknown[] = [];
    onSecurityCredentialsChange(h.host, (c) => seen.push(c));
    h.change("AuthorizationKey", "k1");
    expect(seen).toEqual([{ authorizationKey: "k1" }]);
    expect(h.host.init.authorizationKey).toBe("k1");
    expect(h.host.init.wsUrl).toBe("ws://x");
  });

  test("a SecurityProfile change of 0..3 is taken", () => {
    const h = hostWith({});
    const seen: unknown[] = [];
    onSecurityCredentialsChange(h.host, (c) => seen.push(c));
    for (const p of [0, 1, 2, 3]) h.change("SecurityProfile", p);
    expect(seen).toEqual([
      { securityProfile: 0 },
      { securityProfile: 1 },
      { securityProfile: 2 },
      { securityProfile: 3 },
    ]);
    expect(h.host.init.securityProfile).toBe(3);
  });

  test("values that are not a profile or a string are ignored", () => {
    const h = hostWith({});
    const seen: unknown[] = [];
    onSecurityCredentialsChange(h.host, (c) => seen.push(c));
    h.change("SecurityProfile", 4);
    h.change("SecurityProfile", "2");
    h.change("AuthorizationKey", 5);
    h.change("HeartbeatInterval", 10);
    expect(seen).toEqual([]);
    expect(h.host.init.securityProfile).toBeUndefined();
  });

  test("OCPP 2.x has no such keys: nothing is subscribed", () => {
    for (const v of ["OCPP-2.0.1", "OCPP-2.1"]) {
      const h = hostWith({ ocppVersion: v });
      const off = onSecurityCredentialsChange(h.host, () => {});
      h.change("AuthorizationKey", "k");
      expect(h.host.init.authorizationKey).toBeUndefined();
      expect(off()).toBeUndefined();
    }
  });

  test("the returned function unsubscribes", () => {
    const h = hostWith({});
    const off = onSecurityCredentialsChange(h.host, () => {});
    off();
    expect(h.unsubscribed()).toBe(1);
  });
});

describe("onFirmwareVersionChange", () => {
  test("hands the boot data of init to the listener", () => {
    const boot = { chargePointVendor: "V", firmwareVersion: "2" };
    const h = hostWith({ bootNotification: boot });
    const seen: unknown[] = [];
    onFirmwareVersionChange(h.host, (b) => seen.push(b));
    h.fire();
    expect(seen).toEqual([boot]);
  });

  test("without boot data the listener is not called", () => {
    const h = hostWith({});
    let calls = 0;
    onFirmwareVersionChange(h.host, () => calls++);
    h.fire();
    expect(calls).toBe(0);
  });

  test("reads init at fire time, so a newer version is seen", () => {
    const h = hostWith({ bootNotification: { firmwareVersion: "1" } });
    const seen: unknown[] = [];
    onFirmwareVersionChange(h.host, (b) => seen.push(b));
    h.host.init = { bootNotification: { firmwareVersion: "2" } } as never;
    h.fire();
    expect(seen).toEqual([{ firmwareVersion: "2" }]);
  });
});
