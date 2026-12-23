import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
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
  "SUITE01",
  "--ocpp",
  "1.6",
  ...extra,
];

describe("suite run --exclude", () => {
  it("drops the excluded template from the run", async () => {
    const server = csms({ boot: accepted });
    const { code, out } = await suite(
      connect(server, [
        "--select",
        "cert16-tc001",
        "--select",
        "cert16-tc003",
        "--exclude",
        "=cert16-tc003-charging-plugin-first",
        "--json",
      ]),
    );
    const json = JSON.parse(out) as { results: Array<{ templateId: string }> };
    expect(json.results.map((r) => r.templateId)).toEqual([
      "cert16-tc001-cold-boot",
    ]);
    expect(code).toBe(0);
  }, 30_000);

  it("exit 2 for an exclude value that matches no template", async () => {
    const server = csms({ boot: accepted });
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc001", "--exclude", "no-such"]),
    );
    expect(code).toBe(2);
    expect(out).toContain('--exclude "no-such" matches no template');
  });
});

describe("suite run against a scripted CSMS", () => {
  it("exit 0: a self-driving template passes", async () => {
    const server = csms({ boot: accepted });
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc001"]),
    );
    expect(out).toContain("PASS  cert16-tc001-cold-boot");
    expect(out).toContain("1 passed, 0 failed");
    expect(code).toBe(0);
  }, 30_000);

  it("--select takes =<id> and globs over the whole id", async () => {
    const server = csms({ boot: accepted });
    const exact = await suite(
      connect(server, ["--select", "=cert16-tc001-cold-boot"]),
    );
    expect(exact.out).toContain("PASS  cert16-tc001-cold-boot");
    expect(exact.out).toContain("1 passed, 0 failed");
    expect(exact.code).toBe(0);
    const glob = await suite(connect(server, ["--select", "cert16-tc001-*"]));
    expect(glob.out).toContain("PASS  cert16-tc001-cold-boot");
    expect(glob.code).toBe(0);
    // A prefix is not a whole id: nothing matches, so the run does not start.
    const partial = await suite(connect(server, ["--select", "=cert16-tc001"]));
    expect(partial.code).toBe(2);
  }, 60_000);

  it("exit 1 and --json: an Authorize answer the template does not expect fails it", async () => {
    const server = csms({ boot: accepted, authorizeStatus: "Accepted" });
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc023-1", "--json"]),
    );
    const json = JSON.parse(out) as {
      summary: { fail: number };
      results: Array<{ outcome: string; assertions: unknown[] }>;
    };
    expect(json.summary.fail).toBe(1);
    expect(json.results[0].outcome).toBe("FAIL");
    expect(json.results[0].assertions.length).toBeGreaterThan(0);
    expect(code).toBe(1);
  }, 30_000);

  it("retries Pending after the interval and then continues", async () => {
    const server = csms({
      boot: (_c, attempt) =>
        attempt === 0
          ? { status: "Pending", interval: 1 }
          : { status: "Accepted" },
    });
    const started = Date.now();
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc001"]),
    );
    expect(code).toBe(0);
    expect(out).toContain("PASS  cert16-tc001-cold-boot");
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(
      server.actions[0].filter((a) => a === "BootNotification"),
    ).toHaveLength(2);
  }, 30_000);

  it("exit 2: Rejected is a setup error, nothing ran", async () => {
    const server = csms({
      boot: () => ({ status: "Rejected", interval: 300 }),
    });
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc001"]),
    );
    expect(code).toBe(2);
    expect(out).toContain("Setup error");
    expect(out).toContain("Rejected");
    expect(out).toContain("0 passed, 0 failed");
  }, 30_000);

  it("exit 2: an unreachable CSMS, and the credentials in its URL stay out", async () => {
    const { code, out, err } = await suite([
      "--ws-url",
      "ws://admin:hunter2@127.0.0.1:1/ocpp",
      "--cp-id",
      "SUITE01",
      "--select",
      "cert16-tc001",
    ]);
    expect(code).toBe(2);
    expect(out).toContain("cannot reach the CSMS");
    expect(out + err).not.toContain("hunter2");
  }, 60_000);

  it("exit 2: nothing selected", async () => {
    const server = csms({ boot: accepted });
    // 2.1 has no default set: without --select or --tag nothing is selected.
    const { code, out } = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "SUITE01",
      "--ocpp",
      "2.1",
    ]);
    expect(code).toBe(2);
    expect(out).toContain("no template selected");
  }, 30_000);

  it("exit 2: a bad flag, and --ocpp against --ocpp-version", async () => {
    const server = csms({ boot: accepted });
    expect((await suite(connect(server, ["--bogus"]))).code).toBe(2);
    const clash = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "X",
      "--ocpp",
      "2.0.1",
      "--ocpp-version",
      "OCPP-1.6J",
    ]);
    expect(clash.code).toBe(2);
    expect(clash.err).toContain("different versions");
  });

  it("a template that waits for a CSMS call is capped, FAILs, and its station is closed", async () => {
    const server = csms({ boot: accepted });
    const started = Date.now();
    const { code, out } = await suite(
      connect(server, ["--select", "cert16-tc010", "--template-timeout", "2"]),
    );
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(out).toMatch(/FAIL {2}cert16-tc010-remote-start/);
    expect(code).toBe(1);
    // The station's socket is gone: the CSMS saw it close.
    for (let i = 0; i < 50 && server.closed.length === 0; i++)
      await Bun.sleep(50);
    expect(server.closed).toContain(0);
  }, 40_000);

  it("keeps the first result when the second station is refused", async () => {
    const server = csms({
      boot: (connection) =>
        connection === 0 ? { status: "Accepted" } : { status: "Rejected" },
    });
    const { code, out } = await suite(
      connect(server, [
        "--select",
        "cert16-tc001",
        "--select",
        "cert16-tc023-1",
        "--json",
      ]),
    );
    const json = JSON.parse(out) as {
      results: Array<{ templateId: string }>;
      setupError: string;
    };
    expect(json.results.map((r) => r.templateId)).toEqual([
      "cert16-tc001-cold-boot",
    ]);
    expect(json.setupError).toContain("Rejected");
    expect(code).toBe(2);
  }, 60_000);
});

describe("suite list", () => {
  async function list(
    args: string[],
  ): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const code = await runSuiteCommand(["list", ...args], {
      stdout: (t) => void (out += t),
      stderr: (t) => void (err += t),
    });
    return { code, out, err };
  }

  it("prints the templates of a version without a CSMS, exit 0", async () => {
    const { code, out } = await list([
      "--ocpp",
      "1.6",
      "--select",
      "cert16-tc001",
    ]);
    expect(code).toBe(0);
    expect(out).toContain("cert16-tc001-cold-boot");
    expect(out).toContain("NEEDS");
    expect(out).toMatch(/\n1 template\n$/);
  });

  it("--json lists id, versions, needs and specRefs", async () => {
    const { code, out } = await list(["--ocpp", "2.0.1", "--json"]);
    const json = JSON.parse(out) as {
      version: string | null;
      templates: Array<{
        id: string;
        ocppVersions: string[];
        hooks: string[] | null;
        profileKeys: string[] | null;
        specRefs: string[];
      }>;
    };
    expect(code).toBe(0);
    expect(json.templates.length).toBeGreaterThan(0);
    expect(json.templates.every((t) => t.ocppVersions.includes("2.0.1"))).toBe(
      true,
    );
    expect(json.templates.every((t) => Array.isArray(t.hooks))).toBe(true);
  });

  it("exit 2 for a filter that matches nothing and for a bad flag", async () => {
    const miss = await list(["--ocpp", "1.6", "--select", "no-such-template"]);
    expect(miss.code).toBe(2);
    expect(miss.err).toContain(
      '--select "no-such-template" matches no template',
    );
    expect((await list(["--ws-url", "ws://x"])).code).toBe(2);
    expect((await list(["--ocpp", "9"])).code).toBe(2);
    expect((await list(["--help"])).code).toBe(0);
  });
});
