import { describe, expect, it } from "bun:test";
import { exitCodeOf, runSuite } from "../runSuite";
import { formatJson, formatTerminal } from "../format";
import { toJunit } from "../junit";
import { failed, fakeDriver, run, template } from "./fakeDriver";

const base = {
  version: "OCPP-1.6J",
  csms: "wss://u:pw@csms.example/ocpp",
} as const;
const fast = { gate: { sleep: async () => undefined } };

describe("runSuite outcomes and exit codes", () => {
  it("exit 0: PASS, WARN and SKIP do not fail the run", async () => {
    const { driver } = fakeDriver({
      templates: [
        template("cert16-pass"),
        template("cert16-warn"),
        template("cert16-skip", { assertionCount: 0 }),
        template("cert16-skipped-run"),
      ],
      runs: {
        "cert16-warn": run("PASS", { compatibilityVerdict: "WARNING" }),
        "cert16-skipped-run": run("SKIPPED"),
      },
    });
    const result = await runSuite({ ...base, driver, ...fast });
    expect(result.results.map((r) => r.outcome)).toEqual([
      "PASS",
      "WARN",
      "SKIP",
      "SKIP",
    ]);
    expect(result.summary).toEqual({ pass: 1, fail: 0, warn: 1, skip: 2 });
    expect(exitCodeOf(result)).toBe(0);
  });

  it("exit 1: a FAIL, and BLOCKED counts as FAIL with the reason", async () => {
    const { driver } = fakeDriver({
      templates: [
        template("cert16-ok"),
        template("cert16-bad"),
        template("cert16-blocked"),
      ],
      runs: {
        "cert16-bad": run("FAIL", {
          assertions: [failed("a1", "no Authorize")],
        }),
        "cert16-blocked": run("BLOCKED", {
          errors: ["waiting for RemoteStartTransaction timed out"],
        }),
      },
    });
    const result = await runSuite({ ...base, driver, ...fast });
    expect(result.summary.fail).toBe(2);
    expect(result.results[2].reason).toContain(
      "blocked: waiting for RemoteStartTransaction",
    );
    expect(exitCodeOf(result)).toBe(1);
  });

  it("a run that throws is a FAIL of that template, the suite goes on", async () => {
    const { driver, log } = fakeDriver({
      templates: [template("cert16-a"), template("cert16-b")],
      runs: { "cert16-a": new Error("engine exploded") },
    });
    const result = await runSuite({ ...base, driver, ...fast });
    expect(result.results[0].outcome).toBe("FAIL");
    expect(result.results[1].outcome).toBe("PASS");
    expect(log.closed).toBe(2);
  });

  it("exit 2: nothing selected", async () => {
    const { driver, log } = fakeDriver({ templates: [template("other")] });
    const result = await runSuite({ ...base, driver });
    expect(result.setupError).toContain("no template selected");
    expect(exitCodeOf(result)).toBe(2);
    expect(log.opened).toBe(0);
  });

  it("exit 2: a --select or --tag value that matches nothing is named", async () => {
    const { driver, log } = fakeDriver({
      templates: [template("cert16-a", { tags: ["x"] })],
    });
    const typo = await runSuite({
      ...base,
      driver,
      select: ["cert16-a", "cert16-typo"],
    });
    expect(typo.setupError).toContain('--select "cert16-typo"');
    expect(exitCodeOf(typo)).toBe(2);
    const tag = await runSuite({ ...base, driver, tags: ["x", "nope"] });
    expect(tag.setupError).toContain('--tag "nope"');
    expect(exitCodeOf(tag)).toBe(2);
    const empty = await runSuite({ ...base, driver, select: [""] });
    expect(exitCodeOf(empty)).toBe(2);
    expect(log.opened).toBe(0);
    const fine = await runSuite({
      ...base,
      driver,
      ...fast,
      select: ["cert16-a"],
      tags: ["x"],
    });
    expect(exitCodeOf(fine)).toBe(0);
  });

  it("exit 2: a run in which every template was skipped verified nothing", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-a", { assertionCount: 0 })],
    });
    const result = await runSuite({ ...base, driver });
    expect(result.setupError).toContain("every selected template was skipped");
    expect(exitCodeOf(result)).toBe(2);
  });

  it("an abort stops the running template, closes its station, keeps the results", async () => {
    const { driver, log } = fakeDriver({
      templates: [
        template("cert16-a"),
        template("cert16-hang"),
        template("cert16-c"),
      ],
      runs: { "cert16-hang": "hang" },
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const result = await runSuite({
      ...base,
      driver,
      ...fast,
      signal: controller.signal,
    });
    expect(result.results.map((r) => r.templateId)).toEqual(["cert16-a"]);
    expect(result.setupError).toContain(
      "interrupted while running cert16-hang",
    );
    expect(exitCodeOf(result)).toBe(2);
    expect(log.opened).toBe(2);
    expect(log.closed).toBe(2);
  });

  it("exit 2: Rejected stops the whole run, the station is closed", async () => {
    const { driver, log } = fakeDriver({
      templates: [template("cert16-a"), template("cert16-b")],
      boot: () => [{ status: "Rejected", intervalSeconds: 0 }],
    });
    const result = await runSuite({ ...base, driver });
    expect(result.setupError).toContain("Rejected");
    expect(result.results).toEqual([]);
    expect(log.opened).toBe(1);
    expect(log.closed).toBe(1);
    expect(exitCodeOf(result)).toBe(2);
  });

  it("exit 2: unreachable CSMS, with no credentials in the message", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-a")],
      openError: () =>
        new Error("connect to wss://admin:hunter2@csms.example/ocpp failed"),
    });
    const result = await runSuite({ ...base, driver });
    expect(exitCodeOf(result)).toBe(2);
    expect(result.setupError).toContain("cannot reach the CSMS");
    expect(result.setupError).not.toContain("hunter2");
    expect(JSON.stringify(result)).not.toContain("pw@");
  });

  it("keeps the results gathered before a setup error", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-a"), template("cert16-b")],
      boot: (n) =>
        n === 0
          ? [{ status: "Accepted", intervalSeconds: 0 }]
          : [{ status: "Rejected", intervalSeconds: 0 }],
    });
    const result = await runSuite({ ...base, driver });
    expect(result.results.map((r) => r.templateId)).toEqual(["cert16-a"]);
    expect(result.setupError).toBeDefined();
    expect(exitCodeOf(result)).toBe(2);
    const json = JSON.parse(formatJson(result)) as {
      results: unknown[];
      setupError: string;
    };
    expect(json.results).toHaveLength(1);
    expect(json.setupError).toContain("Rejected");
  });

  it("Pending then Accepted continues, resending boot", async () => {
    const { driver, log } = fakeDriver({
      templates: [template("cert16-a")],
      boot: () => [
        { status: "Pending", intervalSeconds: 2 },
        { status: "Accepted", intervalSeconds: 0 },
      ],
    });
    const result = await runSuite({ ...base, driver, ...fast });
    expect(result.summary.pass).toBe(1);
    expect(log.resent).toBe(1);
  });

  it("a hanging template is capped, FAILs, and its station is still closed", async () => {
    const { driver, log } = fakeDriver({
      templates: [template("cert16-hang"), template("cert16-next")],
      runs: { "cert16-hang": "hang" },
    });
    const started = Date.now();
    const result = await runSuite({
      ...base,
      driver,
      ...fast,
      templateTimeoutMs: 50,
      driverGraceMs: 50,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.results[0]).toMatchObject({
      outcome: "FAIL",
      templateId: "cert16-hang",
    });
    expect(result.results[0].reason).toContain("timed out");
    expect(result.results[1].outcome).toBe("PASS");
    expect(log.closed).toBe(2);
    expect(exitCodeOf(result)).toBe(1);
  });

  it("a template the runner's cap ends is a JUnit Timeout, like a driver timeout", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-hang")],
      runs: { "cert16-hang": "hang" },
    });
    const result = await runSuite({
      ...base,
      driver,
      ...fast,
      templateTimeoutMs: 50,
      driverGraceMs: 50,
    });
    expect(toJunit(result)).toContain('type="Timeout"');
  });

  it("a station that never closes does not hang the run either", async () => {
    const { driver } = fakeDriver({ templates: [template("cert16-a")] });
    const open = driver.open.bind(driver);
    driver.open = async () => {
      const station = await open();
      return { ...station, close: () => new Promise<void>(() => undefined) };
    };
    const result = await runSuite({
      ...base,
      driver,
      ...fast,
      closeTimeoutMs: 50,
    });
    expect(result.summary.pass).toBe(1);
  });

  it("a prerequisite hook SKIPs without opening a station (#1166 extension point)", async () => {
    const { driver, log } = fakeDriver({
      templates: [template("cert16-a"), template("cert16-b")],
    });
    const result = await runSuite({
      ...base,
      driver,
      ...fast,
      prerequisite: (t) =>
        t.id === "cert16-a" ? "hook remote_start not in profile" : undefined,
    });
    expect(result.results[0]).toMatchObject({
      outcome: "SKIP",
      reason: "hook remote_start not in profile",
    });
    expect(log.opened).toBe(1);
    expect(exitCodeOf(result)).toBe(0);
  });

  it("prints the table and a JSON object without credentials", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-bad")],
      runs: {
        "cert16-bad": run("FAIL", {
          assertions: [failed("a1", "no Authorize")],
        }),
      },
    });
    const result = await runSuite({ ...base, driver });
    const text = formatTerminal(result);
    expect(text).toContain("FAIL  cert16-bad");
    expect(text).toContain("a1");
    expect(text).not.toContain("pw@");
    const json = JSON.parse(formatJson(result)) as Record<string, unknown>;
    expect(json.summary).toEqual({ pass: 0, fail: 1, warn: 0, skip: 0 });
    expect(json.csms).toBe("wss://[redacted]@csms.example/ocpp");
  });
});
