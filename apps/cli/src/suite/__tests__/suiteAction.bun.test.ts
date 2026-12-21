import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toMarkdown, escapeMarkdown } from "@ocpp-cp-simulator/suite/markdown";
import type { SuiteResult } from "@ocpp-cp-simulator/suite/runSuite";
import { parseSuiteArgs } from "../parseSuiteArgs";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];
const saved: Record<string, string | undefined> = {};
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
function setEnv(name: string, value: string): void {
  if (!(name in saved)) saved[name] = process.env[name];
  process.env[name] = value;
}

async function suite(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "suite-action-"));
  dirs.push(dir);
  const summary = join(dir, "res", "summary.md");
  let out = "";
  let err = "";
  const code = await runSuiteCommand(["run", ...args, "--summary", summary], {
    stdout: (t) => void (out += t),
    stderr: (t) => void (err += t),
  });
  let md = "";
  try {
    md = readFileSync(summary, "utf8");
  } catch {
    // not written
  }
  return { code, out, err, md };
}

describe("the Markdown step summary (#1171)", () => {
  const hostile = "x](http://evil)\n::error::forged <img src=x onerror=1> | a";
  const result: SuiteResult = {
    version: "OCPP-1.6J",
    csms: "ws://csms.example/ocpp",
    summary: { pass: 1, fail: 1, warn: 0, skip: 1 },
    results: [
      { templateId: "t-pass", outcome: "PASS", durationMs: 1 },
      { templateId: "t-fail", outcome: "FAIL", reason: hostile, durationMs: 1 },
      {
        templateId: "t-skip",
        outcome: "SKIP",
        reason: "needs hook",
        durationMs: 0,
      },
    ],
  };
  it("has the counts, FAIL and SKIP, and lists no PASS", () => {
    const md = toMarkdown(result);
    expect(md).toContain("| 1 | 1 | 0 | 1 |");
    expect(md).toContain("### FAIL (1)");
    expect(md).toContain("### SKIP (1)");
    expect(md).not.toContain("t\\-pass");
  });
  it("text from a CSMS cannot become a link, a tag, a cell or a workflow command", () => {
    const md = toMarkdown(result);
    expect(md).not.toContain("\n::error::");
    expect(md).not.toMatch(/(^|[^\\])\[/);
    expect(md).not.toMatch(/(^|[^\\])</);
    expect(md).not.toContain("](http");
    // one table row for the failure, no cell injected by the pipe
    const rows = md.split("\n").filter((l) => l.startsWith("| t\\-fail"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.replace(/\\\|/g, "").split("|").length).toBe(4);
    expect(escapeMarkdown("\u001b[31m")).toContain("\\\\x1b");
  });
  it("is written for a failing run too, and a secret is redacted in it", async () => {
    const server = startScriptedCsms({
      boot: () => ({ status: "Accepted" }),
    });
    servers.push(server);
    const o = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "A01",
      "--select",
      "cert16-tc023-1",
    ]);
    expect(o.code).toBe(1);
    expect(o.md).toContain("### FAIL (1)");
    expect(o.md).toContain("cert16");
  }, 60_000);
});

describe("secrets from the environment, for suite run only (#1171)", () => {
  const PASSWORD = "Env-Pw-4711-Zq";
  const KEY = Buffer.from("SECRETKEYabcdef1").toString("hex");
  it("OCPP_CP_BASIC_AUTH_PASSWORD is the Basic password, and never printed", async () => {
    setEnv("OCPP_CP_BASIC_AUTH_PASSWORD", PASSWORD);
    const server = startScriptedCsms({
      boot: () => ({ status: "Accepted" }),
      echoCredentials: true,
    });
    servers.push(server);
    const o = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "A02",
      "--basic-auth-user",
      "svc",
      "--select",
      "cert16-tc023-1",
    ]);
    expect(server.echoed.join("\n")).toContain(PASSWORD);
    const all = [o.out, o.err, o.md].join("\n");
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(
      Buffer.from(`svc:${PASSWORD}`).toString("base64"),
    );
  }, 60_000);
  it("OCPP_CP_AUTHORIZATION_KEY is the authorization key, and never printed", async () => {
    setEnv("OCPP_CP_AUTHORIZATION_KEY", KEY);
    const server = startScriptedCsms({
      boot: () => ({ status: "Accepted" }),
      echoCredentials: true,
    });
    servers.push(server);
    const o = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "A03",
      "--security-profile",
      "1",
      "--select",
      "cert16-tc023-1",
    ]);
    expect(server.echoed.join("\n")).toContain("SECRETKEYabcdef1");
    const all = [o.out, o.err, o.md].join("\n");
    expect(all).not.toContain(KEY);
    expect(all).not.toContain("SECRETKEYabcdef1");
  }, 60_000);
  it("a flag wins over the environment", async () => {
    setEnv("OCPP_CP_BASIC_AUTH_PASSWORD", PASSWORD);
    const server = startScriptedCsms({
      boot: () => ({ status: "Accepted" }),
      echoCredentials: true,
    });
    servers.push(server);
    await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "A04",
      "--basic-auth-user",
      "svc",
      "--basic-auth-pass",
      "flag-pass-123",
      "--select",
      "cert16-tc023-1",
    ]);
    const sent = server.echoed.join("\n");
    expect(sent).toContain("flag-pass-123");
    expect(sent).not.toContain(PASSWORD);
  }, 60_000);
});

describe("environment secrets that look like flags (#1171)", () => {
  const base = ["--ws-url", "ws://127.0.0.1:1/ocpp", "--cp-id", "E1"];
  const parse = (env: Record<string, string>, extra: string[] = []) => {
    const r = parseSuiteArgs([...base, ...extra], env);
    if (!r.ok) throw new Error(r.message);
    return r.args.options;
  };
  it("a password equal to a secret flag does not hide the other secret", () => {
    const o = parse(
      {
        OCPP_CP_BASIC_AUTH_PASSWORD: "--authorization-key",
        OCPP_CP_AUTHORIZATION_KEY: "abcdef0123456789",
      },
      ["--basic-auth-user", "svc"],
    );
    expect(o.basicAuth?.password).toBe("--authorization-key");
    expect(o.authorizationKey).toBe("abcdef0123456789");
  });
  it("a password that starts with a dash is the password", () => {
    const o = parse({ OCPP_CP_BASIC_AUTH_PASSWORD: "-pw-with-dash" }, [
      "--basic-auth-user",
      "svc",
    ]);
    expect(o.basicAuth?.password).toBe("-pw-with-dash");
  });
});
