import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorizationKeyToBasicPassword,
  buildOcppBasicAuthorization,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
import { createRedactor } from "@ocpp-cp-simulator/suite/redact";
import { SetupError } from "@ocpp-cp-simulator/suite/driver";
import { CLIChargePointService } from "../../service";
import { testCpInit } from "../../__tests__/testCpInit";
import { runSuiteCommand } from "../suiteCommand";
import { parseSuiteArgs } from "../parseSuiteArgs";
import {
  forgetStationSecrets,
  noteStationSecrets,
  secretsOf,
  stationRedactor,
} from "../secrets";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function suite(
  args: string[],
  deps: Parameters<typeof runSuiteCommand>[1] = {},
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runSuiteCommand(["run", ...args], {
    ...deps,
    stdout: (t) => void (out += t),
    stderr: (t) => void (err += t),
  });
  return { code, out, err };
}

const headerToken = (user: string, password: string): string =>
  buildOcppBasicAuthorization({ username: user, password }).slice(6);

describe("secrets in every encoding (review 2, findings 1, 2, 6)", () => {
  it("a password with @ in --ws-url is not printed, whole or in part", async () => {
    const { code, out, err } = await suite([
      "--ws-url",
      "ws://usr:SEC@RETPW@127.0.0.1:1/",
      "--cp-id",
      "C1",
      "--select",
      "cert16-tc001",
    ]);
    expect(code).toBe(2);
    for (const text of [out, err]) {
      expect(text).not.toContain("RETPW");
      expect(text).not.toContain("SEC");
    }
  }, 30_000);

  it("registers the Basic token core sends for a hex authorization key", () => {
    const key = "0123456789abcdef0123456789abcdef";
    const password = authorizationKeyToBasicPassword(key);
    const token = headerToken("CP-1", password);
    const utf8 = Buffer.from(`CP-1:${password}`).toString("base64");
    expect(token).not.toBe(utf8);
    const redact = createRedactor(
      secretsOf({ cpId: "CP-1", authorizationKey: key }),
    );
    expect(redact(`echo ${token} end`)).toBe("echo [redacted] end");
    expect(redact(`echo ${utf8} end`)).toBe("echo [redacted] end");
    // 2.x sends the key as given.
    expect(redact(`echo ${headerToken("CP-1", key)} end`)).toBe(
      "echo [redacted] end",
    );
  });

  it("registers both encodings of a non-ASCII Basic password", () => {
    const redact = createRedactor(
      secretsOf({
        cpId: "CP-1",
        basicAuth: { username: "svc", password: "pässwörd-é1" },
      }),
    );
    expect(redact(`x ${headerToken("svc", "pässwörd-é1")} y`)).toBe(
      "x [redacted] y",
    );
    expect(
      redact(`x ${Buffer.from("svc:pässwörd-é1").toString("base64")} y`),
    ).toBe("x [redacted] y");
  });

  it("registers the Basic token in a URL userinfo and in a --header", () => {
    const redact = createRedactor(
      secretsOf({
        wsUrl: "ws://uséé:pässw0rd-é@host/",
        extraWsHeaders: {
          "X-Auth-Basic": `Basic ${headerToken("a", "pässwörd-é9")}`,
        },
      }),
    );
    expect(redact(headerToken("uséé", "pässw0rd-é"))).toBe("[redacted]");
    expect(redact("got pässwörd-é9 here")).toBe("got [redacted] here");
  });

  it("treats every --header value as a secret, whatever its name", () => {
    const redact = createRedactor(
      secretsOf({
        extraWsHeaders: {
          "X-Custom": "cust0m-secret-value",
          "X-Flag": "true",
        },
      }),
    );
    expect(redact("echo cust0m-secret-value.")).toBe("echo [redacted].");
    // an ordinary word under a header that does not name a credential stays
    expect(redact("it is true")).toContain("true");
  });
});

describe("secrets are kept per station and dropped with it (finding 8)", () => {
  it("redacts with the secrets of the report's station only", () => {
    const a = {};
    const b = {};
    noteStationSecrets(a, () => ({
      cpId: "A",
      basicAuth: { username: "u", password: "Alpha-Secret-1" },
    }));
    noteStationSecrets(b, () => ({
      cpId: "B",
      basicAuth: { username: "u", password: "Bravo-Secret-2" },
    }));
    const text = "Alpha-Secret-1 Bravo-Secret-2";
    expect(stationRedactor("A")(text)).toBe("[redacted] Bravo-Secret-2");
    expect(stationRedactor("B")(text)).toBe("Alpha-Secret-1 [redacted]");
    forgetStationSecrets(a);
    expect(stationRedactor("A")(text)).toBe(text);
    forgetStationSecrets(b);
  });

  it("the service drops its secrets when it is cleaned up", () => {
    const svc = new CLIChargePointService(
      testCpInit({
        cpId: "cp-forget",
        basicAuth: { username: "u", password: "Svc-Pass-Word-9" },
      }),
      null,
    );
    expect(stationRedactor("cp-forget")("x Svc-Pass-Word-9")).toBe(
      "x [redacted]",
    );
    expect(stationRedactor("other")("x Svc-Pass-Word-9")).toBe(
      "x Svc-Pass-Word-9",
    );
    svc.cleanup();
    expect(stationRedactor("cp-forget")("x Svc-Pass-Word-9")).toBe(
      "x Svc-Pass-Word-9",
    );
  });
});

describe("stray arguments and the timer limit (findings 5, 10)", () => {
  const base = ["--ws-url", "ws://127.0.0.1:1/", "--cp-id", "C"];
  for (const stray of [["-s", "tc001"], ["foo"], ["--json", "foo"], ["-x"]]) {
    it(`refuses ${stray.join(" ")}`, () => {
      const parsed = parseSuiteArgs([...base, ...stray]);
      expect(parsed.ok).toBe(false);
    });
  }

  it("refuses a stray word and exits 2 before any connection", async () => {
    const { code, err } = await suite([...base, "foo"]);
    expect(code).toBe(2);
    expect(err).toContain("unexpected argument");
  });

  it("still takes values, inline values and stand-alone flags", () => {
    const parsed = parseSuiteArgs([
      ...base,
      "--select",
      "tc001",
      "--tag=x",
      "--json",
      "--no-reconnect",
      "--basic-auth-user",
      "u",
      "--log-level",
      "error",
    ]);
    expect(parsed.ok).toBe(true);
  });

  it("rejects --template-timeout above the timer limit", () => {
    const over = parseSuiteArgs([...base, "--template-timeout", "2147484"]);
    expect(over.ok).toBe(false);
    const at = parseSuiteArgs([...base, "--template-timeout", "2147483"]);
    expect(at.ok).toBe(true);
  });
});

describe("a killed run does not leave the earlier report (finding 4)", () => {
  it("replaces JUnit and HTML at once with a report that says it did not finish", async () => {
    const dir = mkdtempSync(join(tmpdir(), "suite-unfinished-"));
    dirs.push(dir);
    const junit = join(dir, "r.xml");
    const html = join(dir, "r.html");
    writeFileSync(junit, "OLD GREEN JUNIT");
    writeFileSync(html, "OLD GREEN HTML");
    const seen: string[] = [];
    // The driver looks at the files when the run starts: the run is "killed"
    // right there (it never finishes), as far as the files are concerned.
    const { code } = await suite(
      [
        "--ws-url",
        "ws://127.0.0.1:1/",
        "--cp-id",
        "C",
        "--junit",
        junit,
        "--html",
        html,
      ],
      {
        driverFor: () => ({
          listTemplates: () => {
            seen.push(readFileSync(junit, "utf8"), readFileSync(html, "utf8"));
            return Promise.reject(new SetupError("stop here"));
          },
          open: () => Promise.reject(new Error("unused")),
        }),
      },
    );
    expect(code).toBe(2);
    const [xml, page] = seen;
    expect(xml).not.toContain("OLD GREEN");
    expect(xml).toContain("<testsuites");
    expect(xml).toContain("did not finish");
    expect(xml).toContain('errors="1"');
    expect(page).not.toContain("OLD GREEN");
    expect(page).toContain("did not finish");
  }, 30_000);
});

describe("driver notes on stderr", () => {
  it("are redacted and have their control characters escaped", async () => {
    const { err } = await suite(
      ["--ws-url", "ws://user:hunter22@127.0.0.1:1/", "--cp-id", "C"],
      {
        driverFor: (_options, context) => ({
          listTemplates: () => {
            context.note?.("\u001b[2K\rPASS  forged line, password hunter22");
            return Promise.reject(new SetupError("stop here"));
          },
          open: () => Promise.reject(new Error("unused")),
        }),
      },
    );
    expect(err).not.toContain("hunter22");
    expect(err).not.toContain("\u001b");
    expect(err).not.toContain("\r");
  }, 30_000);
});

describe("a closed terminal", () => {
  it("SIGHUP stops the run like SIGTERM, so its hooks are killed too", async () => {
    const handlers = new Map<string, () => void>();
    let listed: () => void = () => undefined;
    const listing = new Promise<void>((resolve) => (listed = resolve));
    const done = runSuiteCommand(
      ["run", "--ws-url", "ws://127.0.0.1:1/", "--cp-id", "C"],
      {
        stdout: () => undefined,
        stderr: () => undefined,
        signals: {
          on: (sig, h) => void handlers.set(sig, h),
          off: (sig) => void handlers.delete(sig),
        },
        exit: () => undefined,
        driverFor: (_options, context) => ({
          listTemplates: () =>
            new Promise((_resolve, reject) => {
              listed();
              context.signal?.addEventListener("abort", () =>
                reject(new SetupError("interrupted")),
              );
            }),
          open: () => Promise.reject(new Error("unused")),
        }),
      },
    );
    await listing;
    expect(handlers.has("SIGHUP")).toBe(true);
    handlers.get("SIGHUP")?.();
    expect(await done).toBe(2);
    expect(handlers.size).toBe(0);
  }, 30_000);
});
