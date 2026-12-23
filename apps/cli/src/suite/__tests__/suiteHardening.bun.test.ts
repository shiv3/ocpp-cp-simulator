import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSuiteCommand } from "../suiteCommand";
import { expectsDisconnect } from "../inProcessDriver";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function csms(options: Parameters<typeof startScriptedCsms>[0]): ScriptedCsms {
  const server = startScriptedCsms(options);
  servers.push(server);
  return server;
}

async function suite(
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runSuiteCommand(["run", ...args], {
    stdout: (t) => void (out += t),
    stderr: (t) => void (err += t),
  });
  return { code, out, err };
}

const accepted = () => ({ status: "Accepted" as const });
const connect = (server: ScriptedCsms, extra: string[] = []): string[] => [
  "--ws-url",
  server.url,
  "--cp-id",
  "H01",
  ...extra,
];

describe("a run that did not really complete is not green (#1164)", () => {
  it("H1: the suite's own cap FAILs a run that would have passed", async () => {
    const server = csms({ boot: accepted });
    // cert16-tc001 needs about ten seconds to run; three are not enough.
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc001", "--template-timeout", "3"]),
    );
    expect(out).toMatch(/FAIL {2}cert16-tc001-cold-boot.*timed out after 3 s/);
    expect(code).toBe(1);
  }, 40_000);

  it("H2: a CSMS that goes away mid-run fails the template", async () => {
    const server = csms({
      boot: () => ({ status: "Accepted", dropAfterMs: 1000 }),
    });
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc001"]),
    );
    expect(out).toMatch(
      /FAIL {2}cert16-tc001-cold-boot.*connection to the CSMS was lost/,
    );
    expect(code).toBe(1);
  }, 60_000);

  it("H2: the templates that cause or expect a disconnect are recognised from their definition", () => {
    expect(expectsDisconnect("cert16-tc013-hard-reset")).toBe(true);
    expect(expectsDisconnect("cert16-tc014-soft-reset")).toBe(true);
    expect(expectsDisconnect("resilience-communication-loss-recovery")).toBe(
      true,
    );
    expect(expectsDisconnect("resilience-power-loss-recovery")).toBe(true);
    expect(expectsDisconnect("cert16-tc001-cold-boot")).toBe(false);
    expect(expectsDisconnect("no-such-template")).toBe(false);
  });

  it("H3: a --select or --tag value that matches nothing is exit 2 and named", async () => {
    const server = csms({ boot: accepted });
    const typo = await suite(
      connect(server, ["--select", "cert16-tc001", "--select", "cert16-tc0O1"]),
    );
    expect(typo.code).toBe(2);
    expect(typo.out).toContain('--select "cert16-tc0O1"');
    expect(typo.out).toContain("0 passed, 0 failed");
    const tag = await suite(connect(server, ["--tag", "no-such-tag"]));
    expect(tag.code).toBe(2);
    expect(tag.out).toContain('--tag "no-such-tag"');
    for (const flag of ["--select", "--tag"]) {
      const empty = await suite(connect(server, [flag, ""]));
      expect(empty.code).toBe(2);
      expect(empty.err).toContain("non-empty");
    }
    expect(server.actions.length).toBe(0);
  }, 30_000);

  it("M4: the Pending retry sends the station's own boot payload again", async () => {
    const server = csms({
      boot: (_c, attempt) =>
        attempt === 0
          ? { status: "Pending", interval: 1 }
          : { status: "Accepted" },
    });
    const { code } = await suite(
      connect(server, [
        "--select",
        "cert16-tc001",
        "--vendor",
        "VendorX",
        "--model",
        "ModelY",
      ]),
    );
    expect(code).toBe(0);
    expect(server.bootPayloads).toHaveLength(2);
    expect(server.bootPayloads[1]).toEqual(server.bootPayloads[0]);
    expect(JSON.stringify(server.bootPayloads[0])).toContain("VendorX");
    // The fields the station adds beyond vendor and model are there.
    expect(
      Object.keys(server.bootPayloads[1] as object).length,
    ).toBeGreaterThan(2);
  }, 60_000);

  it("a CALLERROR to BootNotification is a setup error with its code, at once", async () => {
    const server = csms({ boot: () => ({ status: "Error" }) });
    const started = Date.now();
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc001"]),
    );
    expect(code).toBe(2);
    expect(out).toContain("InternalError");
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  it("Pending without an interval waits the documented 10 s default", async () => {
    const server = csms({
      boot: (_c, attempt) =>
        attempt === 0
          ? { status: "Pending", noInterval: true }
          : { status: "Accepted" },
    });
    const started = Date.now();
    // A Pending answer without `interval` also breaks the BootNotification
    // schema; --lenient keeps this test about the wait only.
    const { code } = await suite(
      connect(server, ["--select", "cert16-tc001", "--lenient"]),
    );
    expect(code).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(9_500);
  }, 60_000);

  it("flags that do nothing in a suite run are refused with exit 2", async () => {
    const server = csms({ boot: accepted });
    for (const extra of [
      ["--trace-output", "/tmp/x.jsonl"],
      ["--log-file", "/tmp/x.log"],
      ["--scenario-template", "cert16-tc001-cold-boot"],
      ["--time-scale", "2"],
      ["--behavior", "x.ts"],
      ["--state-db", "/tmp/x.db"],
      ["--daemon"],
      ["--cp-count", "2"],
    ]) {
      const { code, err } = await suite(
        connect(server, ["--select", "cert16-tc001", ...extra]),
      );
      expect(code).toBe(2);
      expect(err).toContain(`${extra[0]} does nothing in suite run`);
    }
    expect(server.actions.length).toBe(0);
  });
});

describe("the process around the run", () => {
  const bun = process.execPath;
  const main = join(import.meta.dir, "../../main.ts");

  it("M1: a large --json object on a slow pipe arrives whole", async () => {
    // The CSMS URL is echoed in the object: a 120 KB path makes it larger than a pipe buffer (64 KB).
    const url = `ws://127.0.0.1:1/${"a".repeat(120_000)}`;
    const proc = Bun.spawn(
      [
        bun,
        main,
        "suite",
        "run",
        "--ws-url",
        url,
        "--cp-id",
        "BIG",
        "--select",
        "cert16-tc001",
        "--json",
      ],
      { stdout: "pipe", stderr: "ignore" },
    );
    await Bun.sleep(1500); // the reader is slow: the pipe fills up
    const text = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(2);
    const json = JSON.parse(text) as { csms: string };
    expect(json.csms.length).toBeGreaterThan(119_000);
  }, 60_000);

  it("M2: SIGTERM stops the template, keeps the results, writes the reports and exits 2", async () => {
    const server = csms({ boot: accepted });
    const dir = mkdtempSync(join(tmpdir(), "suite-sig-"));
    dirs.push(dir);
    const proc = Bun.spawn(
      [
        bun,
        main,
        "suite",
        "run",
        "--ws-url",
        server.url,
        "--cp-id",
        "SIG",
        "--select",
        "cert16-tc001",
        "--select",
        "cert16-tc010",
        "--json",
      ],
      { stdout: "pipe", stderr: "ignore" },
    );
    // tc001 ends first; tc010 then waits for a CSMS call that never comes.
    for (let i = 0; i < 400 && server.actions.length < 2; i++)
      await Bun.sleep(100);
    await Bun.sleep(2500);
    proc.kill("SIGTERM");
    const exited = await Promise.race([
      proc.exited,
      Bun.sleep(20_000).then(() => "hung"),
    ]);
    expect(exited).toBe(2);
    const json = JSON.parse(await new Response(proc.stdout).text()) as {
      results: Array<{ templateId: string }>;
      setupError: string;
    };
    expect(json.results.map((r) => r.templateId)).toEqual([
      "cert16-tc001-cold-boot",
    ]);
    expect(json.setupError).toContain("interrupted while running cert16-tc010");
    // The station of the stopped template is gone.
    for (let i = 0; i < 50 && server.closed.length < 2; i++)
      await Bun.sleep(100);
    expect(server.closed.length).toBeGreaterThanOrEqual(2);
  }, 90_000);

  it("M2: a second signal ends the process at once", async () => {
    const handlers = new Map<string, () => void>();
    const exits: number[] = [];
    const server = csms({ boot: accepted });
    const done = runSuiteCommand(
      [
        "run",
        ...connect(server, [
          "--select",
          "cert16-tc010",
          "--template-timeout",
          "60",
        ]),
      ],
      {
        stdout: () => undefined,
        stderr: () => undefined,
        signals: {
          on: (sig, h) => void handlers.set(sig, h),
          off: (sig) => void handlers.delete(sig),
        },
        exit: (code) => void exits.push(code),
      },
    );
    for (let i = 0; i < 100 && server.actions.length < 2; i++)
      await Bun.sleep(100);
    handlers.get("SIGINT")?.();
    handlers.get("SIGINT")?.();
    expect(exits).toEqual([130]);
    expect(await done).toBe(2);
  }, 60_000);
});
