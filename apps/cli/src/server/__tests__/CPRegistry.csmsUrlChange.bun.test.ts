// Runs under `bun test` because it uses `bun:sqlite` and `Bun.serve`.
import "reflect-metadata";
import { afterEach, describe, expect, it } from "bun:test";

import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { startMockCsms } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/__tests__/mockCsms";
import type { MockCsms } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/__tests__/mockCsms";
import { csmsUrlChangeTimings } from "@ocpp-cp-simulator/core/cp/domain/charge-point/csmsEndpoint";

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";

/** #569: move a 1.6J charge point to another CSMS through SimCsmsUrl. */
const registries: CPRegistry[] = [];
const csmsList: MockCsms[] = [];
const databases: BunSqliteDatabase[] = [];
const probationMs = csmsUrlChangeTimings.probationMs;

afterEach(async () => {
  csmsUrlChangeTimings.probationMs = probationMs;
  while (registries.length > 0) registries.pop()?.shutdownAll();
  while (databases.length > 0) databases.pop()?.close();
  while (csmsList.length > 0) await csmsList.pop()?.stop();
});

const INIT = {
  connectors: 1,
  vendor: "V",
  model: "M",
  basicAuth: null,
  // The station has the SimCsmsUrl keys (chargerCapabilities.csmsUrlChange).
  chargerCapabilities: { connectors: [], csmsUrlChange: {} },
} as const;

function newCsms(): MockCsms {
  // Answers StatusNotification and the other CALLs of a 1.6 boot.
  const csms = startMockCsms({ answerCalls: true });
  csmsList.push(csms);
  return csms;
}

let nextId = 1;
async function call(
  csms: MockCsms,
  action: string,
  payload: unknown,
): Promise<Record<string, unknown>> {
  const id = `csms-${nextId++}`;
  csms.send([2, id, action, payload]);
  const frame = await csms.waitForFrame((f) => f[0] === 3 && f[1] === id);
  return frame[2] as Record<string, unknown>;
}

async function acceptBoot(csms: MockCsms, timeoutMs = 5000): Promise<void> {
  const boot = await csms.waitForCall("BootNotification", timeoutMs);
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-12-24T00:00:00.000Z",
    interval: 300,
  });
}

const change = (csms: MockCsms, key: string, value: string) =>
  call(csms, "ChangeConfiguration", { key, value });

async function configKey(
  csms: MockCsms,
  key: string,
): Promise<{ key: string; readonly: boolean; value?: string } | undefined> {
  const res = await call(csms, "GetConfiguration", { key: [key] });
  return (
    res.configurationKey as Array<{
      key: string;
      readonly: boolean;
      value?: string;
    }>
  )[0];
}

describe("SimCsmsUrl (#569)", () => {
  it("is absent without chargerCapabilities.csmsUrlChange: GetConfiguration is as without the feature", async () => {
    const a = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      {
        cpId: "CP-NONE",
        wsUrl: a.url,
        connectors: 1,
        vendor: "V",
        model: "M",
        basicAuth: null,
      },
      { seedDefault: false },
    );
    await registry
      .get("CP-NONE")
      ?.connect()
      .catch(() => undefined);
    await acceptBoot(a);

    const all = await call(a, "GetConfiguration", {});
    const listed = (all.configurationKey as Array<{ key: string }>).map(
      (k) => k.key,
    );
    const names = [
      "SimCsmsUrlChange",
      "SimCsmsUrl",
      "SimCsmsUrlPending",
      "SimOcppVersion",
      "SimOcppVersionPending",
    ];
    expect(listed.filter((k) => names.includes(k))).toEqual([]);
    const direct = await call(a, "GetConfiguration", { key: names });
    expect(direct.configurationKey ?? []).toEqual([]);
    expect(direct.unknownKey).toEqual(names);
    expect((await change(a, "SimCsmsUrl", "ws://localhost:1/x")).status).toBe(
      "NotSupported",
    );
  });

  it("is off by default with the capability: read-only for the CSMS and every write Rejected", async () => {
    const a = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      { cpId: "CP-OFF", wsUrl: a.url, ...INIT },
      { seedDefault: false },
    );
    await registry
      .get("CP-OFF")
      ?.connect()
      .catch(() => undefined);
    await acceptBoot(a);

    expect(await configKey(a, "SimCsmsUrlChange")).toEqual({
      key: "SimCsmsUrlChange",
      readonly: true,
      value: "false",
    });
    expect(await configKey(a, "SimCsmsUrl")).toEqual({
      key: "SimCsmsUrl",
      readonly: true,
      value: a.url,
    });
    expect(await configKey(a, "SimCsmsUrlPending")).toEqual({
      key: "SimCsmsUrlPending",
      readonly: true,
      value: "",
    });
    // The CSMS can neither switch it on nor write the URL.
    expect((await change(a, "SimCsmsUrlChange", "true")).status).toBe(
      "Rejected",
    );
    expect(
      (await change(a, "SimCsmsUrl", "ws://localhost:1/other")).status,
    ).toBe("Rejected");
    expect((await configKey(a, "SimCsmsUrlPending"))?.value).toBe("");
  });

  it("stages the URL, keeps the connection until Reset, then boots at the new CSMS with the configuration kept", async () => {
    const a = newCsms();
    const b = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      { cpId: "CP-MOVE", wsUrl: a.url, ...INIT },
      { seedDefault: false },
    );
    // The operator opts in.
    expect(
      registry.get("CP-MOVE")?.setConfigurationKey("SimCsmsUrlChange", "true"),
    ).toBe("Accepted");
    await registry
      .get("CP-MOVE")
      ?.connect()
      .catch(() => undefined);
    await acceptBoot(a);

    expect((await configKey(a, "SimCsmsUrl"))?.readonly).toBe(false);
    for (const bad of [
      "http://localhost:1/",
      "not a url",
      "ws://localhost:1/?x=1",
      "ws://localhost:1/#f",
      "ws://user:pw@localhost:1/",
      `ws://localhost:1/${"x".repeat(500)}`,
    ]) {
      expect((await change(a, "SimCsmsUrl", bad)).status).toBe("Rejected");
    }
    // The active URL: Accepted, nothing pending.
    expect((await change(a, "SimCsmsUrl", a.url)).status).toBe("Accepted");
    expect((await configKey(a, "SimCsmsUrlPending"))?.value).toBe("");

    expect((await change(a, "MeterValueSampleInterval", "123")).status).toBe(
      "Accepted",
    );
    const target = `${b.url}ocpp`;
    expect((await change(a, "SimCsmsUrl", target)).status).toBe(
      "RebootRequired",
    );
    // Accepted, not active: still on A, which reports both.
    expect((await configKey(a, "SimCsmsUrl"))?.value).toBe(a.url);
    expect((await configKey(a, "SimCsmsUrlPending"))?.value).toBe(target);
    expect(b.openCount()).toBe(0);

    const reset = await call(a, "Reset", { type: "Soft" });
    expect(reset.status).toBe("Accepted");
    await acceptBoot(b);
    expect(b.requestPaths).toEqual(["/ocpp/CP-MOVE"]);

    expect((await configKey(b, "SimCsmsUrl"))?.value).toBe(target);
    expect((await configKey(b, "SimCsmsUrlPending"))?.value).toBe("");
    expect((await configKey(b, "SimCsmsUrlChange"))?.value).toBe("true");
    expect((await configKey(b, "MeterValueSampleInterval"))?.value).toBe("123");
  });

  it("goes back to the last known good URL when the new CSMS never accepts a boot", async () => {
    csmsUrlChangeTimings.probationMs = 800;
    const a = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      { cpId: "CP-BACK", wsUrl: a.url, ...INIT },
      { seedDefault: false },
    );
    registry.get("CP-BACK")?.setConfigurationKey("SimCsmsUrlChange", "true");
    await registry
      .get("CP-BACK")
      ?.connect()
      .catch(() => undefined);
    await acceptBoot(a);

    // Nothing listens there.
    expect(
      (await change(a, "SimCsmsUrl", "ws://127.0.0.1:9/nowhere")).status,
    ).toBe("RebootRequired");
    const opensBefore = a.openCount();
    const boots = () => a.received.filter((f) => f[2] === "BootNotification");
    const bootsBefore = boots().length;
    expect((await call(a, "Reset", { type: "Hard" })).status).toBe("Accepted");
    // The station leaves A, fails to reach the new URL, and comes back.
    const back = await a.waitForFrame(
      (f) => f[2] === "BootNotification" && boots().length > bootsBefore,
      5000,
    );
    a.replyCallResult(back[1] as string, {
      status: "Accepted",
      currentTime: "2026-12-24T00:00:00.000Z",
      interval: 300,
    });
    expect(a.openCount()).toBeGreaterThan(opensBefore);
    expect(a.requestPaths.at(-1)).toBe("/CP-BACK");
    expect((await configKey(a, "SimCsmsUrl"))?.value).toBe(a.url);
    expect((await configKey(a, "SimCsmsUrlPending"))?.value).toBe("");
  });

  it("a simulator restart applies a pending URL (state database)", async () => {
    const b = newCsms();
    const db = BunSqliteDatabase.open(":memory:");
    databases.push(db);
    const registry = new CPRegistry(new EventBus(), db);
    registries.push(registry);
    registry.create(
      { cpId: "CP-RST", wsUrl: "ws://127.0.0.1:9/", ...INIT },
      { seedDefault: false },
    );
    const svc = registry.get("CP-RST");
    expect(svc?.setConfigurationKey("SimCsmsUrlChange", "true")).toBe(
      "Accepted",
    );
    expect(
      svc?.chargePoint.configuration.applyChange("SimCsmsUrl", b.url),
    ).toBe("RebootRequired");
    registry.shutdownAll();

    const restored = new CPRegistry(new EventBus(), db);
    registries.push(restored);
    expect(restored.restoreFromDatabase()).toEqual(["CP-RST"]);
    await acceptBoot(b);
    expect(b.requestPaths).toEqual(["/CP-RST"]);
    expect(
      db.get<{ ws_url: string }>(
        "SELECT ws_url FROM charge_points WHERE cp_id = 'CP-RST'",
      )?.ws_url,
    ).toBe(b.url);
    expect(
      restored.get("CP-RST")?.chargePoint.csmsUrlChange.pendingUrl,
    ).toBeNull();
  });

  it.each([
    ["damaged", "{"],
    ["missing csmsUrlChange", '{"connectors":[]}'],
    ["null", "null"],
  ])(
    "a restart does not apply a pending URL when the stored chargerCapabilities is %s",
    (_name, stored) => {
      const b = newCsms();
      const db = BunSqliteDatabase.open(":memory:");
      databases.push(db);
      const registry = new CPRegistry(new EventBus(), db);
      registries.push(registry);
      registry.create(
        { cpId: "CP-CAP", wsUrl: "ws://127.0.0.1:9/", ...INIT },
        { seedDefault: false },
      );
      const svc = registry.get("CP-CAP");
      svc?.setConfigurationKey("SimCsmsUrlChange", "true");
      svc?.chargePoint.configuration.applyChange("SimCsmsUrl", b.url);
      registry.shutdownAll();
      db.run(
        "UPDATE charge_points SET charger_capabilities = ? WHERE cp_id = 'CP-CAP'",
        [stored],
      );

      const restored = new CPRegistry(new EventBus(), db);
      registries.push(restored);
      restored.restoreFromDatabase({ connect: false });
      expect(
        db.get<{ ws_url: string }>(
          "SELECT ws_url FROM charge_points WHERE cp_id = 'CP-CAP'",
        )?.ws_url,
      ).toBe("ws://127.0.0.1:9/");
    },
  );

  it("SimOcppVersion: staged with the URL, one Reset applies both", async () => {
    const a = newCsms();
    const b = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      { cpId: "CP-VER", wsUrl: a.url, ...INIT },
      { seedDefault: false },
    );
    registry.get("CP-VER")?.setConfigurationKey("SimCsmsUrlChange", "true");
    await registry
      .get("CP-VER")
      ?.connect()
      .catch(() => undefined);
    await acceptBoot(a);

    expect(await configKey(a, "SimOcppVersion")).toEqual({
      key: "SimOcppVersion",
      readonly: false,
      value: "OCPP-1.6J",
    });
    for (const bad of ["OCPP-1.5", "OCPP-1.6S", "OCPP-2.0", "2.0.1", ""]) {
      expect((await change(a, "SimOcppVersion", bad)).status).toBe("Rejected");
    }
    expect((await change(a, "SimOcppVersion", "OCPP-1.6J")).status).toBe(
      "Accepted",
    );
    expect((await change(a, "SimOcppVersion", "OCPP-2.0.1")).status).toBe(
      "RebootRequired",
    );
    expect((await change(a, "SimCsmsUrl", b.url)).status).toBe(
      "RebootRequired",
    );
    expect((await configKey(a, "SimOcppVersion"))?.value).toBe("OCPP-1.6J");
    expect((await configKey(a, "SimOcppVersionPending"))?.value).toBe(
      "OCPP-2.0.1",
    );

    expect((await call(a, "Reset", { type: "Soft" })).status).toBe("Accepted");
    const boot = await b.waitForCall("BootNotification", 5000);
    // A 2.0.1 BootNotification, offered with the ocpp2.0.1 subprotocol.
    expect(boot.payload).toHaveProperty("chargingStation");
    expect(b.upgradeRequests[0]?.protocols).toContain("ocpp2.0.1");
    expect(registry.get("CP-VER")?.getInit().ocppVersion).toBe("OCPP-2.0.1");
  });

  it("SimOcppVersion alone keeps the URL and falls back to 1.6J when the CSMS never accepts", async () => {
    csmsUrlChangeTimings.probationMs = 800;
    const a = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      { cpId: "CP-VER2", wsUrl: a.url, ...INIT },
      { seedDefault: false },
    );
    registry.get("CP-VER2")?.setConfigurationKey("SimCsmsUrlChange", "true");
    await registry
      .get("CP-VER2")
      ?.connect()
      .catch(() => undefined);
    await acceptBoot(a);
    expect((await change(a, "SimOcppVersion", "OCPP-2.1")).status).toBe(
      "RebootRequired",
    );
    const boots = () => a.received.filter((f) => f[2] === "BootNotification");
    const bootsBefore = boots().length;
    expect((await call(a, "Reset", { type: "Soft" })).status).toBe("Accepted");
    // The 2.1 boot reaches A (same URL) and is never answered ...
    await a.waitForFrame(
      (f) =>
        f[2] === "BootNotification" &&
        boots().length > bootsBefore &&
        typeof (f[3] as { chargingStation?: unknown }).chargingStation ===
          "object",
      5000,
    );
    expect(registry.get("CP-VER2")?.getInit().ocppVersion).toBe("OCPP-2.1");
    // ... so the station comes back as 1.6J.
    const back = await a.waitForFrame(
      (f) =>
        f[2] === "BootNotification" &&
        typeof (f[3] as { chargePointVendor?: unknown }).chargePointVendor ===
          "string" &&
        boots().length > bootsBefore + 1,
      5000,
    );
    a.replyCallResult(back[1] as string, {
      status: "Accepted",
      currentTime: "2026-12-24T00:00:00.000Z",
      interval: 300,
    });
    expect(registry.get("CP-VER2")?.getInit().ocppVersion).toBe("OCPP-1.6J");
    expect((await configKey(a, "SimOcppVersionPending"))?.value).toBe("");
  });

  it("leaves OCPP 2.x and SOAP stations without the keys", async () => {
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      {
        cpId: "CP-201",
        wsUrl: "ws://127.0.0.1:9/",
        ocppVersion: "OCPP-2.0.1",
        ...INIT,
      },
      { seedDefault: false },
    );
    const configuration = registry.get("CP-201")?.chargePoint.configuration;
    expect(configuration?.read(["SimCsmsUrl"]).unknown).toEqual(["SimCsmsUrl"]);
  });
});
