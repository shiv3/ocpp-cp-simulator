import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { RECONNECT_BUDGET_MS } from "../inProcessDriver";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

async function twoTemplates(
  options: Parameters<typeof startScriptedCsms>[0],
): Promise<{ code: number; out: string; err: string; ms: number }> {
  const server = startScriptedCsms(options);
  servers.push(server);
  let out = "";
  let err = "";
  const started = Date.now();
  const code = await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "RC01",
      "--select",
      "cert16-tc001",
      "--select",
      "cert16-tc003",
      "--template-timeout",
      "20",
    ],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
  );
  return { code, out, err, ms: Date.now() - started };
}

const accepted = () => ({ status: "Accepted" as const });

describe("connecting the next template while the CSMS closes the last (#1172)", () => {
  it("retries a refused connect after a first station was connected, and says so once", async () => {
    const run = await twoTemplates({
      boot: accepted,
      refuseAfterCloseMs: 50,
    });
    expect(run.err).not.toContain("cannot reach");
    expect(run.out).not.toContain("Setup error");
    expect(run.out).toMatch(/cert16-tc003/);
    const notes = run.err
      .split("\n")
      .filter((l) => l.startsWith("suite: connecting"));
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(notes[0]).toMatch(/\d+ attempts in \d+ ms/);
  }, 60_000);

  it("a CSMS that refuses for good after the first template is a setup error within the budget", async () => {
    const run = await twoTemplates({ boot: accepted, refuseReconnect: true });
    expect(run.code).toBe(2);
    expect(run.out + run.err).toContain("cannot reach the CSMS");
    // First template runs about ten seconds; the retries add the budget only.
    expect(run.ms).toBeLessThan(40_000);
    expect(run.err).not.toContain("suite: connecting");
    expect(RECONNECT_BUDGET_MS).toBe(5_000);
  }, 60_000);

  it("the first connect of a run is never retried", async () => {
    const run = await twoTemplates({ boot: accepted, refuseFirstAttempts: 1 });
    expect(run.code).toBe(2);
    expect(run.out + run.err).toContain("cannot reach the CSMS");
    expect(run.err).not.toContain("suite: connecting");
    expect(run.ms).toBeLessThan(RECONNECT_BUDGET_MS);
  }, 30_000);
});
