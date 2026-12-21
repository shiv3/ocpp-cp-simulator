import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XMLValidator } from "fast-xml-parser";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Outputs {
  code: number;
  stdout: string;
  stderr: string;
  /** Station log lines the run wrote with the console. */
  logs: string;
  junit: string;
  html: string;
}

async function suite(args: string[]): Promise<Outputs> {
  const dir = mkdtempSync(join(tmpdir(), "suite-reports-"));
  dirs.push(dir);
  const junitFile = join(dir, "out", "junit.xml");
  const htmlFile = join(dir, "out", "report.html");
  let stdout = "";
  let stderr = "";
  let logs = "";
  const realError = console.error;
  console.error = (...a: unknown[]) => void (logs += `${a.join(" ")}\n`);
  let code: number;
  try {
    code = await runSuiteCommand(
      [
        "run",
        ...args,
        "--junit",
        junitFile,
        "--html",
        htmlFile,
        "--log-level",
        "debug",
      ],
      { stdout: (t) => void (stdout += t), stderr: (t) => void (stderr += t) },
    );
  } finally {
    console.error = realError;
  }
  const read = (f: string): string => {
    try {
      return readFileSync(f, "utf8");
    } catch {
      return "";
    }
  };
  return {
    code,
    stdout,
    stderr,
    logs,
    junit: read(junitFile),
    html: read(htmlFile),
  };
}

const PASSWORD = "S3CRET-pw-91acZ";
const API_KEY = "KEY-77aa-topsecret";
// 16 printable characters as hex: the station sends them decoded as the Basic
// password, so the CSMS sees "SECRETKEYabcdef1", not the hex.
const AUTH_PLAIN = "SECRETKEYabcdef1";
const AUTH_KEY = Buffer.from(AUTH_PLAIN).toString("hex");

function everything(o: Outputs): string {
  return [o.stdout, o.stderr, o.logs, o.junit, o.html].join("\n----\n");
}

describe("suite run reports (#1165)", () => {
  it("writes JUnit and HTML for a failing run, creating the directory", async () => {
    const server = startScriptedCsms({ boot: () => ({ status: "Accepted" }) });
    servers.push(server);
    const o = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "R01",
      "--select",
      "cert16-tc023-1",
    ]);
    expect(o.code).toBe(1);
    expect(XMLValidator.validate(o.junit)).toBe(true);
    expect(o.junit).toContain('name="cert16-tc023-1-authorize-invalid"');
    expect(o.junit).toContain("<failure ");
    expect(o.html).toContain("cert16-tc023-1-authorize-invalid");
    expect(o.html).toContain('class="FAIL"');
  }, 60_000);

  it("a known secret reaches the CSMS and appears in no output", async () => {
    const server = startScriptedCsms({
      boot: () => ({ status: "Accepted" }),
      echoCredentials: true,
    });
    servers.push(server);
    const o = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "R02",
      "--basic-auth-user",
      "svc-user",
      "--basic-auth-pass",
      PASSWORD,
      "--header",
      `X-Api-Key: ${API_KEY}`,
      "--select",
      "cert16-tc023-1",
    ]);
    // The secret really went out, and the CSMS gave it back.
    const sent = server.echoed.join("\n");
    expect(sent).toContain(PASSWORD);
    expect(sent).toContain(API_KEY);
    const all = everything(o);
    expect(all).toContain("[redacted]");
    const base64 = Buffer.from(`svc-user:${PASSWORD}`).toString("base64");
    for (const secret of [PASSWORD, API_KEY, base64, `svc-user:${PASSWORD}`]) {
      expect(all).not.toContain(secret);
    }
    // The hostile description of the CSMS is text, never markup.
    expect(o.junit).not.toContain("<script>");
    expect(o.html).not.toContain("<script>alert");
    expect(XMLValidator.validate(o.junit)).toBe(true);
    expect(o.code).toBe(1);
  }, 60_000);

  it("--json output is redacted too, with the security-profile key", async () => {
    const server = startScriptedCsms({
      boot: () => ({ status: "Accepted" }),
      echoCredentials: true,
    });
    servers.push(server);
    const o = await suite([
      "--ws-url",
      server.url,
      "--cp-id",
      "R03",
      "--security-profile",
      "1",
      "--authorization-key",
      AUTH_KEY,
      "--select",
      "cert16-tc023-1",
      "--json",
    ]);
    const header = Buffer.from(`R03:${AUTH_PLAIN}`).toString("base64");
    expect(server.echoed.join("\n")).toContain(header);
    JSON.parse(o.stdout);
    const all = everything(o);
    for (const secret of [AUTH_KEY, AUTH_PLAIN, header]) {
      expect(all).not.toContain(secret);
    }
  }, 60_000);

  it("keeps URL credentials out of connection errors in every output, and still writes the reports", async () => {
    const o = await suite([
      "--ws-url",
      "ws://admin:hunter2@127.0.0.1:1/ocpp?token=tok-9988",
      "--cp-id",
      "R04",
      "--basic-auth-user",
      "svc-user",
      "--basic-auth-pass",
      PASSWORD,
      "--select",
      "cert16-tc001",
    ]);
    expect(o.code).toBe(2);
    expect(o.junit).toContain('type="SetupError"');
    expect(o.html).toContain("The run was not completed");
    const all = everything(o);
    for (const secret of ["hunter2", "tok-9988", PASSWORD]) {
      expect(all).not.toContain(secret);
    }
  }, 60_000);

  it("exit 2 when a report cannot be written", async () => {
    const server = startScriptedCsms({ boot: () => ({ status: "Accepted" }) });
    servers.push(server);
    let err = "";
    const code = await runSuiteCommand(
      [
        "run",
        "--ws-url",
        server.url,
        "--cp-id",
        "R05",
        "--select",
        "cert16-tc001",
        "--junit",
        "/proc/no-such-dir/junit.xml",
      ],
      { stdout: () => undefined, stderr: (t) => void (err += t) },
    );
    expect(code).toBe(2);
    expect(err).toContain("cannot write");
  }, 60_000);

  for (const password of ["FAIL", "test", "pass", "0", `p"<&>'\\]]>x`]) {
    it(`a password that is a word the output uses (${JSON.stringify(password)}) changes neither the outcome nor the documents`, async () => {
      const server = startScriptedCsms({
        boot: () => ({ status: "Accepted" }),
        echoCredentials: true,
      });
      servers.push(server);
      const o = await suite([
        "--ws-url",
        server.url,
        "--cp-id",
        "R06",
        "--basic-auth-user",
        "svc-user",
        "--basic-auth-pass",
        password,
        "--select",
        "cert16-tc023-1",
        "--json",
      ]);
      expect(o.code).toBe(1);
      const json = JSON.parse(o.stdout) as {
        summary: { fail: number; pass: number };
        results: Array<{ outcome: string; templateId: string }>;
      };
      expect(json.summary.fail).toBe(1);
      expect(json.results[0].outcome).toBe("FAIL");
      expect(XMLValidator.validate(o.junit)).toBe(true);
      expect(o.junit).toContain('failures="1"');
      expect(o.junit).toContain('type="AssertionFailed"');
      expect(o.html).toContain('<td class="FAIL">FAIL</td>');
      // The password the CSMS echoed back is gone from the free text.
      expect(o.junit).toContain("denied for");
      expect(o.junit).not.toContain(`:${password} `);
      expect(o.junit).not.toContain(
        `Basic ${Buffer.from(`svc-user:${password}`).toString("base64")}`,
      );
    }, 60_000);
  }

  it("keeps ws-url userinfo, a header's decoded Basic value and lower-case percent forms out of every output", async () => {
    const server = startScriptedCsms({
      boot: () => ({ status: "Accepted" }),
      echoCredentials: true,
    });
    servers.push(server);
    const urlPassword = "Url/pw:9?x";
    const headerPassword = "hdr-Pw-4711";
    const url = new URL(server.url);
    const o = await suite([
      "--ws-url",
      `ws://urluser:${encodeURIComponent(urlPassword)}@${url.host}${url.pathname}`,
      "--cp-id",
      "R07",
      "--header",
      `X-Api-Key: Basic ${Buffer.from(`hdruser:${headerPassword}`).toString("base64")}`,
      "--select",
      "cert16-tc023-1",
    ]);
    const all = everything(o);
    expect(server.echoed.join("\n")).toContain(
      Buffer.from(`hdruser:${headerPassword}`).toString("base64"),
    );
    expect(server.echoed.join("\n")).toContain(urlPassword);
    for (const secret of [
      urlPassword,
      encodeURIComponent(urlPassword),
      encodeURIComponent(urlPassword).toLowerCase(),
      headerPassword,
      `hdruser:${headerPassword}`,
    ]) {
      expect(all).not.toContain(secret);
    }
  }, 60_000);

  it("the parser's own errors name the flag and never echo its value", async () => {
    for (const args of [
      ["--basic-auth-pass=PARSER-SECRET-1"],
      ["--header", "NoColonPARSER-SECRET-2"],
      ["--header=PARSER-SECRET-3"],
    ]) {
      const o = await suite(["--ws-url", "ws://127.0.0.1:1/x", ...args]);
      expect(o.code).toBe(2);
      expect(everything(o)).not.toContain("PARSER-SECRET");
      expect(o.stderr).toMatch(/^Error: /);
    }
  }, 60_000);

  it("checks that the report files are writable before the first template runs", async () => {
    const server = startScriptedCsms({ boot: () => ({ status: "Accepted" }) });
    servers.push(server);
    let err = "";
    const code = await runSuiteCommand(
      [
        "run",
        "--ws-url",
        server.url,
        "--cp-id",
        "R08",
        "--select",
        "cert16-tc001",
        "--html",
        "/proc/no-such-dir/report.html",
      ],
      { stdout: () => undefined, stderr: (t) => void (err += t) },
    );
    expect(code).toBe(2);
    expect(err).toContain("cannot write");
    // No station ever connected.
    expect(server.actions.length).toBe(0);
  }, 60_000);
});
