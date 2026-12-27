// Runs under `bun test` because it uses `bun:sqlite` and `Bun.serve`.
import "reflect-metadata";
import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { startMockCsms } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/__tests__/mockCsms";
import type { MockCsms } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/__tests__/mockCsms";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";

/**
 * One simulator process serving stations of several CSMSs: the wire identity
 * (`ocppIdentity`) is separate from the process-wide `cpId`, and a CSMS that is
 * dead or slow does not hold back the stations of the others.
 */
const registries: CPRegistry[] = [];
const csmsList: MockCsms[] = [];
const databases: BunSqliteDatabase[] = [];

afterEach(async () => {
  while (registries.length > 0) registries.pop()?.shutdownAll();
  while (databases.length > 0) databases.pop()?.close();
  while (csmsList.length > 0) await csmsList.pop()?.stop();
});

const INIT = {
  connectors: 1,
  vendor: "V",
  model: "M",
  basicAuth: null,
} as const;

function newCsms(): MockCsms {
  const csms = startMockCsms({ answerCalls: true });
  csmsList.push(csms);
  return csms;
}

function chargePointOf(registry: CPRegistry, cpId: string): ChargePoint {
  const svc = registry.get(cpId);
  if (!svc) throw new Error(`no charge point ${cpId}`);
  return (svc as unknown as { _chargePoint: ChargePoint })._chargePoint;
}

function accept(csms: MockCsms, messageId: string): void {
  csms.replyCallResult(messageId, {
    status: "Accepted",
    currentTime: "2026-12-27T00:00:00.000Z",
    interval: 300,
  });
}

describe("a separate OCPP identity beside cpId", () => {
  it("dials under the identity, keeps cpId as the key, and the same identity on two CSMSs does not clash", async () => {
    const a = newCsms();
    const b = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    registry.create(
      { cpId: "site-a-1", ocppIdentity: "CP001", wsUrl: a.url, ...INIT },
      { seedDefault: false },
    );
    registry.create(
      { cpId: "site-b-1", ocppIdentity: "CP001", wsUrl: b.url, ...INIT },
      { seedDefault: false },
    );
    // No identity: exactly today's behaviour, the id is on the wire.
    registry.create(
      { cpId: "plain-1", wsUrl: a.url, ...INIT },
      { seedDefault: false },
    );
    for (const id of ["site-a-1", "site-b-1", "plain-1"]) {
      registry
        .get(id)
        ?.connect()
        .catch(() => undefined);
    }
    for (const csms of [a, b]) {
      const boot = await csms.waitForCall("BootNotification");
      accept(csms, boot.messageId);
    }
    await a.waitForFrame(
      (f) => f[2] === "BootNotification" && a.requestPaths.length === 2,
    );

    expect([...a.requestPaths].sort()).toEqual(["/CP001", "/plain-1"]);
    expect(b.requestPaths).toEqual(["/CP001"]);
    expect([...registry.list()].sort()).toEqual([
      "plain-1",
      "site-a-1",
      "site-b-1",
    ]);
    expect(chargePointOf(registry, "site-a-1").ocppIdentity).toBe("CP001");
    expect(chargePointOf(registry, "plain-1").ocppIdentity).toBe("plain-1");
    expect(
      chargePointOf(registry, "site-a-1").configuration.getString(
        "ChargePointIdentity",
      ),
    ).toBe("CP001");
    expect(registry.get("site-a-1")?.getInit().ocppIdentity).toBe("CP001");
    expect(registry.get("plain-1")?.getInit().ocppIdentity).toBeUndefined();
  });

  it("is stored and restored; a row without one restores as before", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    databases.push(db);
    const first = new CPRegistry(new EventBus(), db);
    registries.push(first);
    first.create(
      {
        cpId: "site-a-1",
        ocppIdentity: "CP001",
        wsUrl: "ws://127.0.0.1:9/",
        ...INIT,
      },
      { seedDefault: false },
    );
    first.create(
      { cpId: "plain-1", wsUrl: "ws://127.0.0.1:9/", ...INIT },
      { seedDefault: false },
    );
    expect(
      db.get<{ ocpp_identity: string | null }>(
        "SELECT ocpp_identity FROM charge_points WHERE cp_id = 'site-a-1'",
      )?.ocpp_identity,
    ).toBe("CP001");
    expect(
      db.get<{ ocpp_identity: string | null }>(
        "SELECT ocpp_identity FROM charge_points WHERE cp_id = 'plain-1'",
      )?.ocpp_identity,
    ).toBeNull();
    first.shutdownAll();
    registries.pop();

    const restored = new CPRegistry(new EventBus(), db);
    registries.push(restored);
    expect(restored.restoreFromDatabase({ connect: false }).sort()).toEqual([
      "plain-1",
      "site-a-1",
    ]);
    expect(restored.get("site-a-1")?.getInit().ocppIdentity).toBe("CP001");
    expect(chargePointOf(restored, "site-a-1").ocppIdentity).toBe("CP001");
    expect(restored.get("plain-1")?.getInit().ocppIdentity).toBeUndefined();
  });
});

describe("the same wire identity on the same CSMS", () => {
  it("is created, with a warning that names ids and host only", () => {
    const lines: string[] = [];
    const stderr = spyOn(process.stderr, "write").mockImplementation(
      (chunk: unknown) => {
        lines.push(String(chunk));
        return true;
      },
    );
    try {
      const registry = new CPRegistry(new EventBus(), null);
      registries.push(registry);
      const url = "ws://user:secret@127.0.0.1:9/ocpp/";
      registry.create(
        { cpId: "a-1", ocppIdentity: "CP001", wsUrl: url, ...INIT },
        { seedDefault: false },
      );
      registry.create(
        { cpId: "a-2", ocppIdentity: "CP001", wsUrl: url, ...INIT },
        { seedDefault: false },
      );
      // Another CSMS, or another identity: no warning.
      registry.create(
        {
          cpId: "b-1",
          ocppIdentity: "CP001",
          wsUrl: "ws://127.0.0.1:10/ocpp/",
          ...INIT,
        },
        { seedDefault: false },
      );
      registry.create(
        { cpId: "a-3", ocppIdentity: "CP003", wsUrl: url, ...INIT },
        { seedDefault: false },
      );
    } finally {
      stderr.mockRestore();
    }
    const warnings = lines.filter((l) => l.includes("same CSMS"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("a-2 and a-1");
    expect(warnings[0]).toContain("127.0.0.1:9");
    expect(warnings[0]).not.toContain("secret");
  });
});

describe("renaming a separate identity", () => {
  it("changes the wire identity at the next boot and keeps cpId and its rows", async () => {
    const csms = newCsms();
    const db = BunSqliteDatabase.open(":memory:");
    databases.push(db);
    const registry = new CPRegistry(new EventBus(), db);
    registries.push(registry);
    // A second station already uses the new name as its cpId: with a separate
    // identity the name is not a process-wide key, so it is not "taken".
    registry.create(
      { cpId: "CP777", wsUrl: "ws://127.0.0.1:9/", ...INIT },
      { seedDefault: false },
    );
    registry.create(
      { cpId: "site-a-1", ocppIdentity: "CP001", wsUrl: csms.url, ...INIT },
      { seedDefault: false },
    );
    registry
      .get("site-a-1")
      ?.connect()
      .catch(() => undefined);
    const boot = await csms.waitForCall("BootNotification");
    accept(csms, boot.messageId);
    expect(csms.requestPaths).toEqual(["/CP001"]);

    csms.send([
      2,
      "chg-1",
      "ChangeConfiguration",
      { key: "ChargePointIdentity", value: "CP777" },
    ]);
    const answer = await csms.waitForFrame(
      (f) => f[0] === 3 && f[1] === "chg-1",
    );
    expect((answer[2] as { status: string }).status).toBe("RebootRequired");
    expect(csms.requestPaths).toEqual(["/CP001"]);

    csms.send([2, "rst-1", "Reset", { type: "Soft" }]);
    await csms.waitForFrame((f) => f[0] === 3 && f[1] === "rst-1");
    await csms.waitForFrame(
      (f) => f[2] === "BootNotification" && f[1] !== boot.messageId,
      5000,
    );
    expect(csms.requestPaths).toEqual(["/CP001", "/CP777"]);
    expect([...registry.list()].sort()).toEqual(["CP777", "site-a-1"]);
    expect(registry.get("site-a-1")?.getInit().ocppIdentity).toBe("CP777");
    expect(
      db.get<{ ocpp_identity: string }>(
        "SELECT ocpp_identity FROM charge_points WHERE cp_id = 'site-a-1'",
      )?.ocpp_identity,
    ).toBe("CP777");
  });
});

describe("a CSMS that is dead or slow", () => {
  it("does not delay the stations of the others", async () => {
    const fast = newCsms();
    const slow = newCsms();
    const registry = new CPRegistry(new EventBus(), null);
    registries.push(registry);
    const stations: Array<[string, string, string]> = [
      ["fast-1", "CP001", fast.url],
      ["slow-1", "CP001", slow.url],
      ["dead-1", "CP001", "ws://127.0.0.1:9/"],
      ["fast-2", "CP002", fast.url],
    ];
    for (const [cpId, ocppIdentity, wsUrl] of stations) {
      registry.create(
        { cpId, ocppIdentity, wsUrl, ...INIT },
        { seedDefault: false },
      );
    }
    const startedAt = Date.now();
    for (const [cpId] of stations) {
      registry
        .get(cpId)
        ?.connect()
        .catch(() => undefined);
    }
    // Both fast stations boot while the slow CSMS has answered nothing yet.
    const bootsOfFast = new Set<string>();
    while (bootsOfFast.size < 2) {
      const frame = await fast.waitForFrame(
        (f) =>
          f[0] === 2 &&
          f[2] === "BootNotification" &&
          !bootsOfFast.has(f[1] as string),
        5000,
      );
      bootsOfFast.add(frame[1] as string);
      accept(fast, frame[1] as string);
    }
    expect(Date.now() - startedAt).toBeLessThan(3000);

    // The slow CSMS answers late; its station still comes up, under its own
    // identity, and the others were never involved.
    const lateBoot = await slow.waitForCall("BootNotification");
    accept(slow, lateBoot.messageId);
    expect(slow.requestPaths).toEqual(["/CP001"]);
    expect(fast.requestPaths.sort()).toEqual(["/CP001", "/CP002"]);
  });
});
