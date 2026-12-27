// OCPP 2.x B01.FR.08: from a start, a reset or a power restore until the
// BootNotification is answered Accepted or Pending, the station sends no
// other request. TransactionEvents wait in the offline queue (B02.FR.03) and
// go out after the Accepted answer, in order. A plain reconnect is not a
// reboot and keeps the gate open. `default.lifecycle` `sendBeforeBootAnswer`
// brings back the station that does not wait.
import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "./runBehavior";
import { definition, startScenario } from "./runScenario";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

const actions = (r: BehaviorRun): string[] =>
  r
    .frames()
    .flatMap((f) =>
      f.dir === "CP>" && f.kind === "call" ? [f.action as string] : [],
    );
const silent = () => "silent";
const heartbeat = (r: BehaviorRun) =>
  r.cp
    .sendOcppCall({ action: "Heartbeat", payload: {} })
    .then(() => "sent")
    .catch((e: { reason?: string }) => {
      return e.reason ?? "error";
    });

async function runningTransaction(version: "2.0.1" | "2.1") {
  const r = await runBehavior({ version });
  r.cp.updateConnectorStatus(1, "Preparing" as never);
  await r.cp.startTransaction("TAG", 1);
  await r.settle();
  return r;
}

describe("2.x gate closed until the first boot answer", () => {
  for (const version of ["2.0.1", "2.1"] as const) {
    test(`a restart holds every request but the boot back, then replays in order (${version})`, async () => {
      run = await runningTransaction(version);
      const mark = actions(run).length;
      run.cp.disconnect();
      await run.settle();
      run.csms.responders.BootNotification = silent;
      run.cp.connect();
      await run.settle();
      expect(await heartbeat(run)).not.toBe("sent");
      run.cp.stopTransaction(1);
      await run.advance(1000);
      expect(actions(run).slice(mark)).toEqual(["BootNotification"]);
      delete run.csms.responders.BootNotification;
      await run.advance(120_000);
      const after = actions(run).slice(mark);
      const boot = after.lastIndexOf("BootNotification");
      expect(after.slice(boot + 1)).toContain("TransactionEvent");
      expect(after.indexOf("TransactionEvent")).toBeGreaterThan(boot);
    });
  }

  test("a lost boot answer: the retry is the only request until one arrives", async () => {
    run = await runBehavior({ version: "2.0.1" });
    run.cp.disconnect();
    await run.settle();
    run.csms.responders.BootNotification = silent;
    run.cp.connect();
    await run.advance(300_000);
    expect(new Set(actions(run))).toEqual(new Set(["BootNotification"]));
    delete run.csms.responders.BootNotification;
    await run.advance(300_000);
    expect(await heartbeat(run)).toBe("sent");
  });

  test("a plain reconnect without a boot keeps the gate open", async () => {
    run = await runBehavior({
      version: "2.0.1",
      transportOptions: { bootOnReconnect: "spec" },
    });
    run.csms.dropConnection();
    await run.advance(60_000);
    expect(actions(run)).not.toContain("BootNotification");
    expect(await heartbeat(run)).toBe("sent");
  });

  test("a reconnect that boots again (always) keeps the gate open", async () => {
    run = await runBehavior({
      version: "2.0.1",
      transportOptions: { bootOnReconnect: "always" },
    });
    run.csms.responders.BootNotification = silent;
    run.csms.dropConnection();
    await run.advance(60_000);
    expect(actions(run)).toContain("BootNotification");
    expect(await heartbeat(run)).toBe("sent");
  });

  test("sendBeforeBootAnswer sends as the old station did", async () => {
    run = await runBehavior({ version: "2.0.1" });
    await run.settle();
    run.cp.disconnect();
    await run.settle();
    run.csms.responders.BootNotification = silent;
    run.cp.connect();
    await run.settle();
    startScenario(
      run,
      definition([
        {
          id: "use",
          type: "useBehavior",
          data: {
            behaviorId: "default.lifecycle",
            params: { sendBeforeBootAnswer: true },
          },
        },
        { id: "wait", type: "delay", data: { delaySeconds: 600 } },
      ]),
    );
    await run.settle();
    // The unanswered boot holds the Part 4 §4.1.1 slot until MessageTimeout.
    await run.advance(31_000);
    expect(await heartbeat(run)).toBe("sent");
  });
});

describe("1.6 Pending: retry after the interval is opt-in", () => {
  const pending = () => ({
    status: "Pending",
    currentTime: "2030-01-01T00:00:00.000Z",
    interval: 30,
  });
  const boots = (r: BehaviorRun) => r.callsOf("BootNotification").length;

  async function pendingStation(retry: boolean): Promise<BehaviorRun> {
    const r = await runBehavior({ version: "1.6" });
    if (retry) {
      startScenario(
        r,
        definition([
          {
            id: "use",
            type: "useBehavior",
            data: {
              behaviorId: "default.lifecycle",
              params: { retryBootAfterPending: true },
            },
          },
          { id: "wait", type: "delay", data: { delaySeconds: 3000 } },
        ]),
      );
      await r.settle();
    }
    r.csms.responders.BootNotification = pending;
    r.cp.boot("PowerUp");
    await r.settle();
    return r;
  }

  test("by default it waits for the CSMS", async () => {
    run = await pendingStation(false);
    await run.advance(300_000);
    expect(boots(run)).toBe(1);
  });

  test("retryBootAfterPending boots again after the interval", async () => {
    run = await pendingStation(true);
    await run.advance(31_000);
    expect(boots(run)).toBeGreaterThanOrEqual(2);
  });
});
