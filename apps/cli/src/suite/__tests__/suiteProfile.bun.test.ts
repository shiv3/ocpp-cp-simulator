import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import { scenarioNeeds } from "@ocpp-cp-simulator/core/scenario/scenarioNeeds";
import { HOOK_NAMES } from "@ocpp-cp-simulator/suite/profile";
import { createStandaloneChargePointRuntime } from "../../cli/standaloneRuntime";
import { handleJsonCommand } from "../../jsonMode";
import { runSuiteCommand } from "../suiteCommand";
import { parseSuiteArgs } from "../parseSuiteArgs";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function csms(options: Partial<Parameters<typeof startScriptedCsms>[0]> = {}) {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted" }),
    ...options,
  });
  servers.push(server);
  return server;
}
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "suite-profile-"));
  dirs.push(d);
  return d;
}
function profileFile(content: unknown): string {
  const file = join(tmp(), "profile.yaml");
  writeFileSync(
    file,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return file;
}

interface Outputs {
  code: number;
  out: string;
  err: string;
  junit: string;
  html: string;
}
async function suite(args: string[]): Promise<Outputs> {
  const dir = tmp();
  const junitFile = join(dir, "junit.xml");
  const htmlFile = join(dir, "report.html");
  let out = "";
  let err = "";
  const code = await runSuiteCommand(
    ["run", ...args, "--junit", junitFile, "--html", htmlFile],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
  );
  const read = (f: string): string =>
    existsSync(f) ? readFileSync(f, "utf8") : "";
  return { code, out, err, junit: read(junitFile), html: read(htmlFile) };
}
const connect = (server: ScriptedCsms, extra: string[] = []): string[] => [
  "--ws-url",
  server.url,
  "--cp-id",
  "P01",
  ...extra,
];
const everything = (o: Outputs): string =>
  [o.out, o.err, o.junit, o.html].join("\n----\n");

const REMOTE_START = {
  action: "RemoteStartTransaction",
  payload: { connectorId: 1, idTag: "CERT010" },
};
const hookUrl = (server: ScriptedCsms, name: string): string =>
  `curl -fsS ${server.url.replace("ws://", "http://").replace(/\/$/, "")}/hook/${name}`;

describe("suite run --profile (#1166)", () => {
  it("a profile with several problems lists each on its own line (#1166 review)", async () => {
    const server = csms();
    const o = await suite(
      connect(server, ["--profile", profileFile({ typo: 1, other: 2 })]),
    );
    expect(o.code).toBe(2);
    expect(o.err).not.toContain("\\n");
    expect(
      o.err.split("\n").filter((l) => l.includes("unknown key")).length,
    ).toBe(2);
  }, 30_000);

  it("an invalid profile is exit 2 before any connection, naming the key and not the value", async () => {
    const server = csms();
    const secret = "VALUE-THAT-MUST-NOT-APPEAR";
    for (const [content, expected] of [
      [{ id_tokens: { valid: "A" }, typo: secret }, "typo: unknown key"],
      [{ station: { vendr: secret } }, "station.vendr: unknown key"],
      [{ connector_id: secret }, "connector_id: must be a whole number"],
      [{ hooks: { remote_start: [secret] } }, "hooks.remote_start: must be"],
      ["id_tokens: {valid: " + secret + "\nhooks: [", "not valid YAML or JSON"],
    ] as const) {
      const o = await suite(
        connect(server, ["--profile", profileFile(content)]),
      );
      expect(o.code).toBe(2);
      expect(o.err).toContain(expected);
      expect(everything(o)).not.toContain(secret);
    }
    const missing = await suite(
      connect(server, ["--profile", "/no/such/dir/profile.yaml"]),
    );
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("cannot read the profile (ENOENT)");
    // Nothing connected, and no report was written for a run that never began.
    expect(server.actions.length).toBe(0);
  }, 60_000);

  it("warns about an undocumented hook name and goes on", async () => {
    const server = csms();
    const o = await suite(
      connect(server, [
        "--select",
        "cert16-tc001",
        "--profile",
        profileFile({ hooks: { remote_strat: "true" } }),
      ]),
    );
    expect(o.err).toContain("hooks.remote_strat: not a documented hook name");
    expect(o.code).toBe(0);
  }, 60_000);

  it("precedence: the command line wins over the profile, the profile over the defaults", async () => {
    const server = csms();
    const o = await suite(
      connect(server, [
        "--select",
        "cert16-tc001",
        "--vendor",
        "FlagVendor",
        "--profile",
        profileFile({
          station: {
            vendor: "ProfileVendor",
            model: "ProfileModel",
            serial: "SER-9",
          },
        }),
      ]),
    );
    expect(o.code).toBe(0);
    const boot = server.bootPayloads[0] as Record<string, string>;
    expect(boot.chargePointVendor).toBe("FlagVendor");
    expect(boot.chargePointModel).toBe("ProfileModel");
    expect(boot.chargePointSerialNumber).toBe("SER-9");
  }, 60_000);

  it("default_timeout is the cap per template unless --template-timeout is given", async () => {
    const server = csms();
    // tc010 waits for a call that never comes; the profile has its hook, which
    // does nothing.
    const profile = profileFile({
      default_timeout: 2,
      hooks: { remote_start: "true" },
    });
    const a = await suite(
      connect(server, ["--select", "cert16-tc010", "--profile", profile]),
    );
    expect(a.out).toMatch(/FAIL {2}cert16-tc010.*timed out after 2 s/);
    const b = await suite(
      connect(server, [
        "--select",
        "cert16-tc010",
        "--profile",
        profile,
        "--template-timeout",
        "3",
      ]),
    );
    expect(b.out).toMatch(/timed out after 3 s/);
  }, 60_000);

  it("a missing hook is a SKIP naming it, and a partly skipped run says so", async () => {
    const server = csms();
    const profile = profileFile({ id_tokens: { valid: "A" } });
    const o = await suite(
      connect(server, [
        "--select",
        "cert16-tc001",
        "--select",
        "cert16-tc010",
        "--select",
        "cert16-tc011",
        "--profile",
        profile,
      ]),
    );
    expect(o.code).toBe(0);
    expect(o.out).toMatch(
      /SKIP {2}cert16-tc010.*needs hook remote_start, which the profile does not have/,
    );
    expect(o.out).toContain(
      "WARNING: 2 of 3 templates were SKIPPED, so this run does not cover them.",
    );
    expect(o.out).toMatch(/\d+ x needs hook remote_start/);
    expect(o.html).toContain("2 of 3 templates were skipped");
    expect(o.junit).toContain('skipped="2"');
    // Only the template that needs nothing opened a station.
    expect(server.actions.length).toBe(1);

    const json = await suite(
      connect(server, [
        "--select",
        "cert16-tc010",
        "--select",
        "cert16-tc001",
        "--profile",
        profile,
        "--json",
      ]),
    );
    expect(JSON.parse(json.out).coverage).toEqual({
      selected: 2,
      evaluated: 1,
      skipped: 1,
    });
  }, 90_000);

  it("every template skipped is exit 2", async () => {
    const server = csms();
    const o = await suite(
      connect(server, [
        "--select",
        "cert16-tc010",
        "--profile",
        profileFile({ id_tokens: { valid: "A" } }),
      ]),
    );
    expect(o.code).toBe(2);
    expect(o.out).toContain("every selected template was skipped");
    expect(server.actions.length).toBe(0);
  }, 30_000);

  it("runs the hook, then counts the call it causes (a call before the hook does not count)", async () => {
    const early = csms({
      sendAfterBoot: REMOTE_START,
      hooks: {},
    });
    // The CSMS sends RemoteStartTransaction on its own right after boot; the
    // hook does nothing, so the template must not take that early call.
    const a = await suite(
      connect(early, [
        "--select",
        "cert16-tc010",
        "--template-timeout",
        "8",
        "--profile",
        profileFile({ hooks: { remote_start: "true" } }),
      ]),
    );
    expect(a.out).toMatch(/FAIL {2}cert16-tc010/);
    expect(a.code).toBe(1);

    const server = csms({ hooks: { remote_start: REMOTE_START } });
    const b = await suite(
      connect(server, [
        "--select",
        "cert16-tc010",
        "--template-timeout",
        "80",
        "--profile",
        profileFile({
          id_tokens: { valid: "CERT010" },
          hooks: { remote_start: hookUrl(server, "remote_start") },
        }),
      ]),
    );
    expect(server.hookRequests).toEqual(["remote_start"]);
    expect(b.out).toMatch(/PASS {2}cert16-tc010/);
    expect(b.code).toBe(0);
  }, 150_000);

  it("a failing hook shows its exit code and the stderr tail, and nothing of its command line", async () => {
    const server = csms();
    const token = "tok-LEAK-4711";
    const o = await suite(
      connect(server, [
        "--select",
        "cert16-tc010",
        "--template-timeout",
        "20",
        "--profile",
        profileFile({
          hooks: {
            remote_start: `set -x; true "https://csms.example/start?api_key=${token}"; echo "boom: could not reach the CSMS" >&2; exit 3`,
          },
        }),
        "--json",
      ]),
    );
    expect(o.code).toBe(1);
    expect(o.out).toContain("exit");
    expect(o.out).toContain("3");
    expect(o.out).toContain("boom: could not reach the CSMS");
    // The command line, the token in it, and the xtrace echo of both.
    const all = everything(o);
    expect(all).not.toContain(token);
    expect(all).not.toContain("set -x; true");
    expect(all).toContain("[redacted]");
  }, 60_000);

  it("hook variables from the caller's environment are redacted from the stderr tail", async () => {
    const server = csms();
    process.env.SUITE_TEST_HOOK_TOKEN = "env-secret-value-98765";
    try {
      const o = await suite(
        connect(server, [
          "--select",
          "cert16-tc010",
          "--template-timeout",
          "20",
          "--profile",
          profileFile({
            hooks: {
              remote_start:
                'echo "failed with $SUITE_TEST_HOOK_TOKEN" >&2; exit 1',
            },
          }),
        ]),
      );
      expect(o.code).toBe(1);
      expect(everything(o)).not.toContain("env-secret-value-98765");
      expect(o.out).toContain("failed with [redacted]");
    } finally {
      delete process.env.SUITE_TEST_HOOK_TOKEN;
    }
  }, 60_000);

  it("a slow hook is killed with its children after hooks_timeout", async () => {
    const server = csms();
    const dir = tmp();
    const pidFile = join(dir, "pid");
    const o = await suite(
      connect(server, [
        "--select",
        "cert16-tc010",
        "--template-timeout",
        "30",
        "--profile",
        profileFile({
          hooks_timeout: 1,
          hooks: { remote_start: `sleep 60 & echo $! > ${pidFile}; wait` },
        }),
      ]),
    );
    expect(o.out).toMatch(/FAIL {2}cert16-tc010.*timed out/);
    await Bun.sleep(200);
    expect(() =>
      process.kill(Number(readFileSync(pidFile, "utf8")), 0),
    ).toThrow();
  }, 60_000);

  it("SIGINT-style abort kills a running hook", async () => {
    const server = csms();
    const dir = tmp();
    const pidFile = join(dir, "pid");
    const handlers = new Map<string, () => void>();
    const done = runSuiteCommand(
      [
        "run",
        ...connect(server, [
          "--select",
          "cert16-tc010",
          "--profile",
          profileFile({
            hooks: { remote_start: `sleep 60 & echo $! > ${pidFile}; wait` },
          }),
        ]),
      ],
      {
        stdout: () => undefined,
        stderr: () => undefined,
        signals: {
          on: (sig, h) => void handlers.set(sig, h),
          off: (sig) => void handlers.delete(sig),
        },
        exit: () => undefined,
      },
    );
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await Bun.sleep(100);
    expect(existsSync(pidFile)).toBe(true);
    handlers.get("SIGTERM")?.();
    expect(await done).toBe(2);
    await Bun.sleep(300);
    expect(() =>
      process.kill(Number(readFileSync(pidFile, "utf8")), 0),
    ).toThrow();
  }, 60_000);
});

describe("response validation in suite run (#1167)", () => {
  // The CSMS answers BootNotification without `interval`: not a valid answer.
  const bad = () =>
    csms({ boot: () => ({ status: "Accepted", noInterval: true }) });

  it("FAILs by default, shown in every output", async () => {
    const server = bad();
    const o = await suite(
      connect(server, ["--select", "cert16-tc001", "--json"]),
    );
    expect(o.code).toBe(1);
    const json = JSON.parse(o.out) as {
      results: Array<{
        outcome: string;
        assertions: Array<{ id: string; detail?: string }>;
      }>;
    };
    expect(json.results[0].outcome).toBe("FAIL");
    expect(json.results[0].assertions.map((a) => a.id)).toContain(
      "csms-response-schema",
    );
    expect(json.results[0].assertions[0].detail).toContain("BootNotification");
    expect(o.junit).toContain("csms-response-schema");
    expect(o.html).toContain("csms-response-schema");
    const text = await suite(connect(server, ["--select", "cert16-tc001"]));
    expect(text.out).toMatch(/FAIL {2}cert16-tc001.*\n.*csms-response-schema/);
  }, 90_000);

  it("--lenient makes the same answer a WARN, exit 0", async () => {
    const server = bad();
    const o = await suite(
      connect(server, ["--select", "cert16-tc001", "--lenient"]),
    );
    expect(o.code).toBe(0);
    expect(o.out).toMatch(/WARN {2}cert16-tc001/);
    expect(o.out).toContain("csms-response-schema [warning]");
    expect(o.junit).toContain("csms-response-schema");
  }, 60_000);

  it("a valid run is untouched either way", async () => {
    const server = csms();
    for (const extra of [[], ["--lenient"]]) {
      const o = await suite(
        connect(server, ["--select", "cert16-tc001", ...extra]),
      );
      expect(o.code).toBe(0);
      expect(o.out).toMatch(/PASS {2}cert16-tc001/);
    }
  }, 90_000);

  it("the --lenient flag takes no value", () => {
    const parsed = parseSuiteArgs(["--lenient=yes"]);
    expect(parsed.ok).toBe(false);
  });
});

describe("hooks exist only in the process that started suite run (#1166)", () => {
  it("JSON-Lines run_scenario_template refuses hooks and a profile in its params, and runs none", async () => {
    const server = csms();
    const dir = tmp();
    const marker = join(dir, "marker");
    const parsed = parseSuiteArgs(connect(server));
    if (!parsed.ok) throw new Error(parsed.message);
    const runtime = createStandaloneChargePointRuntime(
      parsed.args.options,
      null,
    );
    try {
      await handleJsonCommand(runtime, { command: "connect" });
      // Params the method does not declare are refused (SPEC-09); before
      // they were ignored. Either way nothing runs.
      await expect(
        handleJsonCommand(runtime, {
          command: "run_scenario_template",
          params: {
            connector: 1,
            templateId: "cert16-tc010-remote-start",
            hooks: { remote_start: `touch ${marker}` },
            profile: { hooks: { remote_start: `touch ${marker}` } },
          },
        }),
      ).rejects.toThrow(/unknown params? .*hooks/);
      await Bun.sleep(1500);
      expect(existsSync(marker)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      runtime.cleanup();
    }
  }, 30_000);

  it("only the suite's driver passes a runner: no other source file does", () => {
    const root = join(import.meta.dir, "../../..");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? e.name === "__tests__" || e.name === "node_modules"
            ? []
            : walk(join(dir, e.name))
          : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")
            ? [join(dir, e.name)]
            : [],
      );
    const callers = walk(root)
      .filter((f) => !f.endsWith("engine.generated.ts"))
      .filter((f) =>
        /runTemplateWith\(|createShellHookRunner\(/.test(
          readFileSync(f, "utf8"),
        ),
      )
      .map((f) => f.slice(root.length + 1))
      .sort();
    expect(callers).toEqual([
      "src/singleCpTarget.ts",
      "src/suite/inProcessDriver.ts",
      "src/suite/profileSetup.ts",
    ]);
  });
});

describe("the documented hook names (#1166)", () => {
  it("cover every hook a bundled template names", () => {
    const used = new Set<string>();
    for (const t of scenarioTemplates) {
      for (const h of scenarioNeeds(t.createScenario("suite", 1)).hooks) {
        used.add(h);
      }
    }
    expect([...used].filter((h) => !HOOK_NAMES.includes(h))).toEqual([]);
    expect(used.size).toBeGreaterThan(10);
  });
});
