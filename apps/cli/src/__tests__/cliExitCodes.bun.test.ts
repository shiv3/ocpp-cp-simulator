import { describe, expect, it, setDefaultTimeout } from "bun:test";
import path from "node:path";

// The exit status and the first message of the CLI's commands, through the
// real entry point. Every case fails or answers before any network access.
// One process start per case: allow a loaded machine.
setDefaultTimeout(60_000);

const main = path.resolve(import.meta.dir, "../main.ts");

function run(...args: string[]) {
  const proc = Bun.spawnSync(["bun", main, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, OCPP_SIM_ERROR_REPORTER: "" },
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

const CSMS = ["--cp-id", "CP1", "--ws-url", "ws://127.0.0.1:1/ocpp"];

describe("main: charge point flags", () => {
  it("no arguments is exit 1 and says which flag is missing, with the usage", () => {
    const r = run();
    expect(r.code).toBe(1);
    expect(r.err).toContain("Error: --cp-id is required");
    expect(r.err).toContain("Usage: ocpp-cp-sim");
    expect(r.out).toBe("");
  });

  it("--help is exit 0", () => {
    const r = run("--help");
    expect(r.code).toBe(0);
    expect(r.err + r.out).toContain("Usage: ocpp-cp-sim");
  });

  it("an unknown option is exit 1 and is named", () => {
    const r = run("--bogus");
    expect(r.code).toBe(1);
    expect(r.err).toContain("Unknown option: --bogus");
  });

  it("an out-of-range security profile is exit 1", () => {
    const r = run(...CSMS, "--security-profile", "9");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--security-profile must be one of 0, 1, 2, 3");
  });

  it("a fleet size that is not a positive integer is exit 1", () => {
    const r = run(...CSMS, "--cp-count", "0");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--cp-count must be a positive integer");
  });
});

describe("main: client modes", () => {
  it("--send without --cp-id is exit 1 before any connection", () => {
    const r = run("--send", '{"command":"status"}');
    expect(r.code).toBe(1);
    expect(r.err).toContain("--cp-id is required");
  });

  it("--send with text that is not JSON is exit 1 and says so", () => {
    const r = run("--cp-id", "CP1", "--send", "not json");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--send value must be valid JSON");
    expect(r.out).toBe("");
  });
});

describe("main: subcommands", () => {
  it("analyze without a trace file is exit 1 with its usage", () => {
    const r = run("analyze");
    expect(r.code).toBe(1);
    expect(r.err).toContain("analyze requires a trace file path");
    expect(r.err).toContain("Usage: ocpp-cp-sim analyze");
  });

  it("analyze of a file that does not exist is exit 1", () => {
    const r = run("analyze", "/nonexistent/trace.jsonl");
    expect(r.code).toBe(1);
    expect(r.err).toContain("cannot read trace file");
  });

  it("export-k6 without a scenario or behavior is exit 1 with its usage", () => {
    const r = run("export-k6");
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      "--scenario <file> or --behavior <file> is required",
    );
    expect(r.err).toContain("Usage: ocpp-cp-sim export-k6");
  });

  it("export-k6 of a scenario file that does not exist is exit 1", () => {
    const r = run("export-k6", "--scenario", "/nonexistent/s.json");
    expect(r.code).toBe(1);
    expect(r.err).toContain("cannot read scenario file");
  });

  it("behavior without the build subcommand is exit 1 with its usage", () => {
    const r = run("behavior");
    expect(r.code).toBe(1);
    expect(r.err).toContain("Unknown behavior command");
    expect(r.err).toContain("Usage: ocpp-cp-sim behavior build");
  });

  it("behavior build without a file, and of a missing file, is exit 1", () => {
    const none = run("behavior", "build");
    expect(none.code).toBe(1);
    expect(none.err).toContain("<file> is required");
    const missing = run("behavior", "build", "/nonexistent/b.ts");
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("No such file: /nonexistent/b.ts");
  });

  it("cp probe without --cp-id is exit 1, and a server flag is refused", () => {
    const none = run("cp", "probe", "--ws-url", "ws://127.0.0.1:1/ocpp");
    expect(none.code).toBe(1);
    expect(none.err).toContain("--cp-id is required");
    const server = run("cp", "probe", ...CSMS, "--daemon");
    expect(server.code).toBe(1);
    expect(server.err).toContain("cp probe takes the connection flags");
  });
});

describe("main: suite run exit statuses (0 pass, 1 failure, 2 could not run)", () => {
  it("suite run --help is exit 0 and prints the usage on stdout", () => {
    const r = run("suite", "run", "--help");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage: ocpp-cp-sim suite run");
    expect(r.out).toContain("Exit status: 0");
  });

  it("suite without run prints the usage and is exit 2", () => {
    const r = run("suite");
    expect(r.code).toBe(2);
    expect(r.err).toContain("Usage: ocpp-cp-sim suite run");
  });

  it("a stray argument is exit 2 and is not run", () => {
    const r = run("suite", "run", ...CSMS, "stray");
    expect(r.code).toBe(2);
    expect(r.err).toContain("unexpected argument");
  });

  it("a flag that does nothing in suite run is exit 2 and is named", () => {
    const r = run("suite", "run", ...CSMS, "--scenario", "x.json");
    expect(r.code).toBe(2);
    expect(r.err).toContain("--scenario does nothing in suite run");
  });

  it("a --select that matches nothing is exit 2 with a setup error, not a green empty run", () => {
    const r = run("suite", "run", ...CSMS, "--select", "no-such-template");
    expect(r.code).toBe(2);
    expect(r.out).toContain("Setup error:");
    expect(r.out).toContain('--select "no-such-template"');
  });

  it("--json prints one JSON object with the setup error and exit 2", () => {
    const r = run(
      "suite",
      "run",
      ...CSMS,
      "--select",
      "no-such-template",
      "--json",
    );
    expect(r.code).toBe(2);
    const doc = JSON.parse(r.out.trim());
    expect(doc.setupError).toContain("no-such-template");
    expect(doc.summary).toEqual({ pass: 0, fail: 0, warn: 0, skip: 0 });
  });
});
