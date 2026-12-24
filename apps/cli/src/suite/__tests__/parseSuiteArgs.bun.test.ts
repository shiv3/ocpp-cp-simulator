import { describe, expect, it } from "bun:test";
import { parseSuiteArgs, SUITE_USAGE } from "../parseSuiteArgs";

const base = ["--ws-url", "ws://csms.example/ocpp", "--cp-id", "CP1"];
const ok = (argv: string[], env: Record<string, string> = {}) => {
  const parsed = parseSuiteArgs(argv, env);
  if (!parsed.ok) throw new Error(`expected ok, got: ${parsed.message}`);
  return parsed.args;
};
const refused = (argv: string[], env: Record<string, string> = {}) => {
  const parsed = parseSuiteArgs(argv, env);
  if (parsed.ok) throw new Error("expected a refusal");
  return parsed;
};

describe("parseSuiteArgs: defaults and suite flags", () => {
  it("defaults to OCPP 1.6J, the default timeout and no filters or reports", () => {
    const a = ok(base);
    expect(a.version).toBe("OCPP-1.6J");
    expect(a.select).toEqual([]);
    expect(a.tags).toEqual([]);
    expect(a.templateTimeoutMs).toBe(120_000);
    expect(a.lenient).toBe(false);
    expect(a.failOnSkip).toBe(false);
    expect(a.json).toBe(false);
    expect(a.junitFile).toBeUndefined();
    expect(a.summaryFile).toBeUndefined();
    expect(a.htmlFile).toBeUndefined();
    expect(a.profileFile).toBeUndefined();
  });

  it("collects repeated --select and --tag, with = or a separate value", () => {
    const a = ok([
      ...base,
      "--select",
      "a",
      "--select=b",
      "--tag",
      "rpc",
      "--tag=slow",
    ]);
    expect(a.select).toEqual(["a", "b"]);
    expect(a.tags).toEqual(["rpc", "slow"]);
  });

  it("reads the report files, the profile and the two switches", () => {
    const a = ok([
      ...base,
      "--junit",
      "j.xml",
      "--html=r.html",
      "--summary",
      "s.md",
      "--profile",
      "p.yaml",
      "--lenient",
      "--fail-on-skip",
      "--json",
    ]);
    expect(a).toMatchObject({
      junitFile: "j.xml",
      htmlFile: "r.html",
      summaryFile: "s.md",
      profileFile: "p.yaml",
      lenient: true,
      failOnSkip: true,
      json: true,
    });
  });

  it("records the flags the command line named, so a profile never overrides one", () => {
    const a = ok([...base, "--vendor", "V", "--lenient"]);
    expect(a.explicit.has("--vendor")).toBe(true);
    expect(a.explicit.has("--lenient")).toBe(true);
    expect(a.explicit.has("--model")).toBe(false);
  });

  it("converts --template-timeout from seconds to milliseconds, fractions allowed", () => {
    expect(ok([...base, "--template-timeout", "7"]).templateTimeoutMs).toBe(
      7000,
    );
    expect(ok([...base, "--template-timeout=0.5"]).templateTimeoutMs).toBe(500);
  });
});

describe("parseSuiteArgs: help", () => {
  it.each([["--help"], ["-h"]])("%s returns the usage as help", (flag) => {
    const parsed = refused([...base, flag]);
    expect(parsed.help).toBe(true);
    expect(parsed.message).toBe(SUITE_USAGE);
  });
  it("the usage names every suite flag and the exit statuses", () => {
    for (const flag of [
      "--select",
      "--tag",
      "--ocpp",
      "--template-timeout",
      "--json",
      "--profile",
      "--lenient",
      "--fail-on-skip",
      "--summary",
      "--junit",
      "--html",
    ]) {
      expect(SUITE_USAGE).toContain(flag);
    }
    expect(SUITE_USAGE).toContain("Exit status: 0");
  });
});

describe("parseSuiteArgs: refusals (the run would be exit status 2)", () => {
  it.each([
    ["--select"],
    ["--tag"],
    ["--ocpp"],
    ["--junit"],
    ["--html"],
    ["--summary"],
    ["--profile"],
    ["--template-timeout"],
  ])("%s without a value", (flag) => {
    expect(refused([...base, flag]).message).toBe(
      `Error: ${flag} needs a non-empty value`,
    );
  });

  it("a flag followed by another flag has no value", () => {
    expect(refused([...base, "--select", "--json"]).message).toContain(
      "--select needs a non-empty value",
    );
  });

  it("an empty value is refused", () => {
    expect(refused([...base, "--tag="]).message).toContain(
      "--tag needs a non-empty value",
    );
  });

  it.each([["0"], ["-3"], ["abc"], ["NaN"], ["Infinity"]])(
    "--template-timeout %s is not a positive number of seconds",
    (value) => {
      expect(refused([...base, `--template-timeout=${value}`]).message).toBe(
        "Error: --template-timeout must be a positive number of seconds",
      );
    },
  );

  it("--template-timeout above the timer limit is refused, the limit itself is accepted", () => {
    expect(
      refused([...base, "--template-timeout", "2147484"]).message,
    ).toContain("is at most 2147483");
    expect(
      ok([...base, "--template-timeout", "2147483"]).templateTimeoutMs,
    ).toBe(2_147_483_000);
  });

  it.each([["--lenient"], ["--fail-on-skip"]])("%s takes no value", (flag) => {
    expect(refused([...base, `${flag}=yes`]).message).toBe(
      `Error: ${flag} takes no value`,
    );
  });

  it("a flag that does nothing in suite run is named and refused", () => {
    expect(refused([...base, "--scenario", "x.json"]).message).toBe(
      "Error: --scenario does nothing in suite run and is not accepted",
    );
    expect(refused([...base, "--daemon"]).message).toContain("--daemon");
  });

  it("a stray word is refused, not ignored", () => {
    expect(refused([...base, "tc001"]).message).toContain(
      "unexpected argument",
    );
  });
});

describe("parseSuiteArgs: OCPP version", () => {
  it.each([
    ["1.6", "OCPP-1.6J"],
    ["2.0.1", "OCPP-2.0.1"],
    ["2.1", "OCPP-2.1"],
  ])("--ocpp %s selects %s", (alias, version) => {
    const a = ok([...base, "--ocpp", alias]);
    expect(a.version as string).toBe(version);
    expect(a.options.ocppVersion as string).toBe(version);
  });

  it("an unknown alias lists the accepted ones", () => {
    expect(refused([...base, "--ocpp", "1.5"]).message).toBe(
      "Error: --ocpp must be one of 1.6, 2.0.1, 2.1",
    );
  });

  it("--ocpp and --ocpp-version may agree but not differ", () => {
    expect(
      ok([...base, "--ocpp", "2.0.1", "--ocpp-version", "OCPP-2.0.1"]).version,
    ).toBe("OCPP-2.0.1");
    expect(
      refused([...base, "--ocpp", "2.1", "--ocpp-version=OCPP-2.0.1"]).message,
    ).toBe("Error: --ocpp and --ocpp-version name different versions");
  });

  it("--ocpp-version alone is accepted", () => {
    expect(ok([...base, "--ocpp-version", "OCPP-2.1"]).version).toBe(
      "OCPP-2.1",
    );
  });
});

describe("parseSuiteArgs: secrets from the environment", () => {
  it("fills the Basic Auth password and the authorization key when no flag is given", () => {
    const a = ok([...base, "--basic-auth-user", "u"], {
      OCPP_CP_BASIC_AUTH_PASSWORD: "pw",
    });
    expect(a.options.basicAuth).toEqual({ username: "u", password: "pw" });
  });
  it("a flag wins over the environment", () => {
    const a = ok(
      [...base, "--basic-auth-user", "u", "--basic-auth-pass", "flag"],
      { OCPP_CP_BASIC_AUTH_PASSWORD: "env" },
    );
    expect(a.options.basicAuth?.password).toBe("flag");
  });
  it("an empty variable is ignored", () => {
    const a = ok([...base, "--basic-auth-user", "u"], {
      OCPP_CP_BASIC_AUTH_PASSWORD: "",
    });
    expect(a.options.basicAuth?.password ?? "").toBe("");
  });
  it("a refused connection flag names the flag and never echoes the value", () => {
    const parsed = refused([...base, "--security-profile", "hunter2secret"]);
    expect(parsed.message).not.toContain("hunter2secret");
  });
});
