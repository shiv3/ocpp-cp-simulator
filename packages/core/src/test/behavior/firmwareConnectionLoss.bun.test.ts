// A firmware update and a lost connection (default.firmware,
// default.signedFirmware; OCPP 1.6 §4.5, §5.19, §3.5; 1.6 security whitepaper
// L01; 2.x L01). No rule ends an update with the connection, so by default it
// goes on; `onConnectionLoss` says `stop` (the old behavior) or `restart`.
import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject } from "@ocpp-cp-simulator/contracts/behavior";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { SIGNING_CERTIFICATE } from "../../cp/domain/security/__tests__/signingCertificateFixture";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

/** Reconnect attempts wait this long (virtual ms), so an outage lasts. */
const OUTAGE_MS = 120_000;
const STEP = 1000;

interface Case {
  readonly name: string;
  readonly version: "1.6" | "2.0.1";
  readonly behavior: "default.firmware" | "default.signedFirmware";
  readonly action: string;
  readonly request: unknown;
  readonly params: JsonObject;
  /** The statuses sent, in order, from the notifications of the run. */
  readonly statuses: (r: BehaviorRun) => string[];
  /** The wire status that ends a finished update. */
  readonly done: string;
}

const past = "2020-01-01T00:00:00.000Z";
const names = (r: BehaviorRun, action: string): string[] =>
  r.callsOf(action).map((f) => (f.payload as { status: string }).status);

const cases: Case[] = [
  {
    name: "1.6 UpdateFirmware",
    version: "1.6",
    behavior: "default.firmware",
    action: "UpdateFirmware",
    request: { location: "http://fw.example/f.bin", retrieveDate: past },
    params: {},
    statuses: (r) => names(r, "FirmwareStatusNotification"),
    done: "Installed",
  },
  {
    name: "1.6 SignedUpdateFirmware",
    version: "1.6",
    behavior: "default.signedFirmware",
    action: "SignedUpdateFirmware",
    request: {
      requestId: 7,
      firmware: {
        location: "http://fw.example/f.bin",
        retrieveDateTime: past,
        signingCertificate: SIGNING_CERTIFICATE,
        signature: "s",
      },
    },
    params: {},
    statuses: (r) => names(r, "SignedFirmwareStatusNotification"),
    done: "Installed",
  },
  {
    name: "2.0.1 UpdateFirmware",
    version: "2.0.1",
    behavior: "default.firmware",
    action: "UpdateFirmware",
    request: {
      requestId: 7,
      firmware: {
        location: "https://fw.example/f.bin",
        retrieveDateTime: past,
      },
    },
    params: { train: true },
    statuses: (r) => names(r, "FirmwareStatusNotification"),
    done: "Installed",
  },
];

async function start(c: Case, params: JsonObject): Promise<BehaviorRun> {
  const r = await runBehavior({
    version: c.version,
    connectors: 2,
    transportOptions: {
      reconnect: { baseDelayMs: OUTAGE_MS, maxDelayMs: OUTAGE_MS },
    },
  });
  r.cp.engine.activateBehavior(
    c.behavior,
    { kind: "code", behaviorId: "test" },
    { ...c.params, stepMs: STEP, ...params },
  );
  run = r;
  await r.call(c.action, c.request);
  return r;
}

/** The connection drops; the station stays offline for `OUTAGE_MS`. */
async function lose(r: BehaviorRun): Promise<void> {
  r.csms.dropConnection();
  await r.settle();
  expect(r.cp.isOnline()).toBe(false);
}

/** Time runs until the station is back and settled. */
async function back(r: BehaviorRun): Promise<void> {
  for (let i = 0; i < 400 && !(r.cp.isOnline() && r.cp.bootAccepted); i++) {
    await r.advance(STEP);
  }
  expect(r.cp.isOnline()).toBe(true);
  await r.advance(STEP);
}

for (const c of cases) {
  describe(`a lost connection during ${c.name}`, () => {
    test("by default the update goes on offline and the present status is sent once after the reconnect", async () => {
      const r = await start(c, {});
      await r.advance(STEP + 200); // Downloading is out, Downloaded is next
      const before = c.statuses(r);
      expect(before[0]).toBe("Downloading");
      await lose(r);
      // The update runs to its end while offline; nothing is sent.
      await r.advance(10 * STEP);
      expect(c.statuses(r)).toEqual(before);
      await back(r);
      const after = c.statuses(r).slice(before.length);
      // One status, the present one: not the burst of statuses passed offline.
      expect(after).toEqual([c.done]);
    });

    test("stop: the update ends at the loss and nothing more is sent", async () => {
      const r = await start(c, { onConnectionLoss: "stop" });
      await r.advance(STEP + 200);
      const before = c.statuses(r);
      await lose(r);
      await r.advance(10 * STEP);
      await back(r);
      await r.advance(10 * STEP);
      expect(c.statuses(r)).toEqual(before);
    });

    test("restart: the update starts again from the download after the loss", async () => {
      const r = await start(c, { onConnectionLoss: "restart" });
      await r.advance(STEP + 200);
      await lose(r);
      await back(r);
      await r.advance(12 * STEP);
      const all = c.statuses(r);
      expect(all.filter((s) => s === "Downloading").length).toBe(2);
      expect(all[all.length - 1]).toBe(c.done);
    });

    test("a loss while Installing does not lose the end of the update", async () => {
      const r = await start(c, {});
      await r.advance(3 * STEP + 200);
      expect(c.statuses(r).includes("Installing")).toBe(true);
      await lose(r);
      await r.advance(5 * STEP);
      await back(r);
      expect(c.statuses(r).at(-1)).toBe(c.done);
    });
  });
}

describe("connectors held Unavailable (default.firmware)", () => {
  const plain = cases[0] as Case;
  const train = cases[2] as Case;
  for (const c of [plain, train]) {
    for (const mode of ["continue", "stop", "restart"] as const) {
      test(`${c.version} ${mode}: every ending gives the connectors back`, async () => {
        const r = await start(c, {
          connectorsUnavailable: true,
          onConnectionLoss: mode,
        });
        await r.advance(2 * STEP + 200); // held while installing
        for (const id of [1, 2]) {
          expect(r.cp.getConnector(id)?.status).toBe(OCPPStatus.Unavailable);
        }
        await lose(r);
        await r.advance(10 * STEP);
        await back(r);
        await r.advance(15 * STEP);
        for (const id of [1, 2]) {
          expect(r.cp.getConnector(id)?.availability).toBe("Operative");
          expect(r.cp.getConnector(id)?.status).toBe(OCPPStatus.Available);
        }
      });
    }
  }
});

describe("a loss at the reboot of the update (1.6 reboot: beforeInstalled)", () => {
  for (const mode of ["continue", "restart"] as const) {
    test(`${mode}: Installed is still reported once the station is back`, async () => {
      const c = cases[0] as Case;
      const r = await start(c, {
        reboot: "beforeInstalled",
        onConnectionLoss: mode,
      });
      // Installing is out and the station is about to reboot.
      await r.advance(3 * STEP + 500);
      await lose(r);
      await back(r);
      await r.advance(30 * STEP);
      expect(c.statuses(r).at(-1)).toBe("Installed");
    });
  }
});

describe("a reboot or a power loss of the station during an update (kept: it ends the update)", () => {
  const c = cases[0] as Case;
  test.each(["reset", "powerLoss"] as const)(
    "%s ends a running update whatever onConnectionLoss says",
    async (how) => {
      const r = await start(c, { onConnectionLoss: "continue" });
      await r.advance(STEP + 200);
      if (how === "reset") r.cp.reset("LocalReset");
      else r.cp.powerLoss({ restoreAfterMs: 5 * STEP });
      await r.advance(5 * STEP);
      await back(r);
      await r.advance(30 * STEP);
      expect(c.statuses(r)).not.toContain("Installed");
    },
  );
});

describe("a reconnect with and without a BootNotification (bootOnReconnect)", () => {
  // By default ("spec", OCPP-J §5.4) a plain reconnect sends no boot, on both
  // versions; "always" boots again, and the status waits for it.
  const modes = [
    [cases[0] as Case, "spec", 0],
    [cases[0] as Case, "always", 1],
    [cases[2] as Case, "spec", 0],
  ] as const;
  for (const [c, mode, newBoots] of modes) {
    test(`${c.name}, ${mode}: the present status is sent once, after the boot if there is one`, async () => {
      const r = await runBehavior({
        version: c.version,
        connectors: 2,
        transportOptions: {
          reconnect: { baseDelayMs: OUTAGE_MS, maxDelayMs: OUTAGE_MS },
          bootOnReconnect: mode,
        },
      });
      run = r;
      r.cp.engine.activateBehavior(
        c.behavior,
        { kind: "code", behaviorId: "test" },
        { ...c.params, stepMs: STEP },
      );
      await r.call(c.action, c.request);
      await r.advance(STEP + 200);
      const before = c.statuses(r);
      const boots = r.callsOf("BootNotification").length;
      await lose(r);
      await r.advance(10 * STEP); // the update ends while offline
      expect(c.statuses(r)).toEqual(before);
      await back(r);
      expect(r.callsOf("BootNotification")).toHaveLength(boots + newBoots);
      expect(c.statuses(r).slice(before.length)).toEqual([c.done]);
    });
  }
});
