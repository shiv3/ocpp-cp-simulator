// Scenario schema 1.16: the station-verb nodes. Each runs one control-plane
// operation of a real station on the virtual clock against the in-process fake
// CSMS: evReady, presentToken, powerCycle, networkFault, modem, setVehicle.
import { afterEach, describe, expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "./runBehavior";
import { definition, startScenario, type Step } from "./runScenario";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

const step = (
  type: string,
  id: string,
  data: Record<string, unknown> = {},
): Step => ({ id, type, data });
const delay = (seconds: number, id = `delay-${seconds}`) =>
  step("delay", id, { delaySeconds: seconds });
const waitFor = (event: "connected" | "disconnected", id: string = event) =>
  step("connectionTrigger", id, { event, timeout: 120 });

const statusesSent = (r: BehaviorRun): string[] =>
  r.version === "1.6"
    ? r
        .callsOf("StatusNotification")
        .map((f) => (f.payload as { status: string }).status)
    : r
        .callsOf("StatusNotification")
        .map((f) => (f.payload as { connectorStatus: string }).connectorStatus);

async function runToEnd(
  r: BehaviorRun,
  steps: readonly Step[],
  ms = 10_000,
): Promise<{ state: string; error: string | undefined }> {
  const scenario = startScenario(r, definition(steps));
  await r.settle();
  await r.advanceInSteps(ms, 250);
  await scenario.finished;
  return { state: scenario.state(), error: scenario.error() };
}

describe("evReady", () => {
  test("suspends and resumes a running transaction (1.6)", async () => {
    run = await runBehavior({ version: "1.6" });
    run.cp.evPlugIn(1);
    await run.settle();
    await run.cp.startTransaction("TAG-EV", 1);
    await run.settle();
    expect(run.cp.getConnector(1)!.status).toBe(OCPPStatus.Charging);
    const before = statusesSent(run).length;

    const end = await runToEnd(run, [
      step("evReady", "not-ready", { ready: false }),
      delay(1),
      step("evReady", "ready", { ready: true }),
    ]);

    expect(end).toEqual({ state: "completed", error: undefined });
    expect(statusesSent(run).slice(before)).toEqual([
      OCPPStatus.SuspendedEV,
      OCPPStatus.Charging,
    ]);
  });

  test("fails the run without a plugged-in EV, naming the node", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [
      step("evReady", "not-ready", { ready: false }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("evReady: Connector 1 has no EV plugged in");
  });

  test("refuses data the control plane refuses", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [
      step("evReady", "bad", { ready: "yes" }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("evReady: ready:");
  });
});

describe("presentToken", () => {
  test("1.6: sends Authorize.req for the token", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [
      step("presentToken", "tap", { tagId: "TOK-16" }),
    ]);
    expect(end.state).toBe("completed");
    expect(run.callsOf("Authorize").map((f) => f.payload)).toMatchObject([
      { idTag: "TOK-16" },
    ]);
  });

  test("2.0.1: sends the token with its type", async () => {
    run = await runBehavior({ version: "2.0.1" });
    const end = await runToEnd(run, [
      step("presentToken", "tap", { tagId: "TOK-201", idTokenType: "KeyCode" }),
    ]);
    expect(end.state).toBe("completed");
    expect(run.callsOf("Authorize").map((f) => f.payload)).toMatchObject([
      { idToken: { idToken: "TOK-201", type: "KeyCode" } },
    ]);
  });

  test("without a tagId the run fails before anything is sent", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [step("presentToken", "tap", {})]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("presentToken: tagId:");
    expect(run.callsOf("Authorize")).toEqual([]);
  });
});

describe("powerCycle", () => {
  for (const version of ["1.6", "2.0.1"] as const) {
    test(`${version}: the power returns after restoreAfterMs of the station clock and the station boots again`, async () => {
      run = await runBehavior({ version });
      const boots = run.callsOf("BootNotification").length;
      const opens = run.csms.openCount;
      const scenario = startScenario(
        run,
        definition([
          step("powerCycle", "cut", { restoreAfterMs: 5_000 }),
          waitFor("disconnected", "down"),
          waitFor("connected", "up"),
        ]),
      );
      await run.settle();
      await run.advanceInSteps(4_000, 250);
      // Still without power: nothing went out, no reconnect yet.
      expect(run.cp.poweredOff).toBe(true);
      expect(run.csms.openCount).toBe(opens);
      await run.advanceInSteps(10_000, 250);
      await scenario.finished;
      expect(scenario.state()).toBe("completed");
      expect(run.cp.poweredOff).toBe(false);
      expect(run.callsOf("BootNotification").length).toBe(boots + 1);
    });
  }

  test("fails while the power is already off", async () => {
    run = await runBehavior({ version: "1.6" });
    run.cp.powerLoss();
    const end = await runToEnd(run, [
      step("powerCycle", "cut", { restoreAfterMs: 1_000 }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("powerCycle:");
    run.cp.restorePower();
  });

  test("needs restoreAfterMs", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [step("powerCycle", "cut", {})]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("powerCycle: restoreAfterMs:");
    expect(run.cp.poweredOff).toBe(false);
  });
});

describe("networkFault", () => {
  test("trigger takes the station offline and it reconnects", async () => {
    run = await runBehavior({
      version: "1.6",
      // The reconnect timer of the transport runs on real time.
      transportOptions: {
        reconnect: { mode: "fixed", baseDelayMs: 20, maxAttempts: 5 },
      },
    });
    run.cp.setNetworkSimConfig({
      enabled: true,
      seed: 1,
      rules: { cut: { type: "manual-disconnect", reconnectDelayMs: 20 } },
    });
    const opens = run.csms.openCount;
    const scenario = startScenario(
      run,
      definition([
        step("networkFault", "drop", { action: "trigger", ruleId: "cut" }),
        waitFor("disconnected", "down"),
        waitFor("connected", "up"),
      ]),
    );
    for (let i = 0; i < 200 && scenario.state() === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      await run.advance(100);
    }
    await scenario.finished;
    expect(scenario.state()).toBe("completed");
    expect(run.csms.closeCount).toBeGreaterThanOrEqual(1);
    expect(run.csms.openCount).toBe(opens + 1);
  });

  test("a rule that is not a manual disconnect fails the run", async () => {
    run = await runBehavior({ version: "1.6" });
    run.cp.setNetworkSimConfig({
      enabled: true,
      seed: 1,
      rules: { slow: { type: "latency", delayMs: 10 } },
    });
    const end = await runToEnd(run, [
      step("networkFault", "drop", { action: "trigger", ruleId: "slow" }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("networkFault: rule slow: rule_not_manual");
  });

  test("without a network simulation the run fails", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [
      step("networkFault", "drop", { action: "trigger", ruleId: "cut" }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("networkFault: rule cut: sim_disabled");
  });

  test("an action other than trigger is refused", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [
      step("networkFault", "drop", { action: "apply", ruleId: "cut" }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain('networkFault: action: expected "trigger"');
  });
});

describe("modem", () => {
  const modem = {
    networkInterface: "ethernet" as const,
    sim: { iccid: "8944501234567890123", operator: "acme" },
  };

  test("runs a modem command and fails on a refused one with its code", async () => {
    run = await runBehavior({ version: "1.6", transportOptions: { modem } });
    const end = await runToEnd(run, [
      step("modem", "policy", {
        command: "set_reporting_policy",
        reporting: "none",
      }),
      step("modem", "out", { command: "remove_sim" }),
      step("modem", "again", { command: "remove_sim" }),
    ]);
    expect(run.cp.modemState()?.reporting).toBe("none");
    expect(run.cp.modemState()?.sim).toBeNull();
    expect(end.state).toBe("error");
    expect(end.error).toContain("modem remove_sim: slot_empty");
  });

  test("a station without a modem model fails the run", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [
      step("modem", "suspend", { command: "suspend_subscription" }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("modem suspend_subscription: no_modem_model");
  });
});

describe("setVehicle", () => {
  test("merges the settings onto the connector's EV settings", async () => {
    run = await runBehavior({ version: "1.6" });
    const before = run.cp.getConnector(1)!.evSettings;
    const end = await runToEnd(run, [
      step("setVehicle", "ev", {
        settings: { maxChargingPowerKw: 7, targetSoc: 60 },
      }),
    ]);
    expect(end.state).toBe("completed");
    const after = run.cp.getConnector(1)!.evSettings;
    expect(after.maxChargingPowerKw).toBe(7);
    expect(after.targetSoc).toBe(60);
    expect(after.batteryCapacityKwh).toBe(before.batteryCapacityKwh);
  });

  test("settings that are not an object fail the run", async () => {
    run = await runBehavior({ version: "1.6" });
    const end = await runToEnd(run, [
      step("setVehicle", "ev", { settings: 5 }),
    ]);
    expect(end.state).toBe("error");
    expect(end.error).toContain("setVehicle: settings:");
  });
});
