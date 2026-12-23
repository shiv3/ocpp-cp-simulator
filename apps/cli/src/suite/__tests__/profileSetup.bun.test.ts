import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyProfile, hookRunnerFor, loadProfileFile } from "../profileSetup";
import { parseSuiteArgs, type SuiteArgs } from "../parseSuiteArgs";

const dir = mkdtempSync(join(tmpdir(), "profile-setup-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

function args(extra: string[] = []): SuiteArgs {
  const parsed = parseSuiteArgs([
    "--ws-url",
    "ws://127.0.0.1:1/ocpp",
    "--cp-id",
    "CP1",
    ...extra,
  ]);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.args;
}

describe("loadProfileFile", () => {
  it("reads a YAML profile and returns its warnings", () => {
    const loaded = loadProfileFile(
      file("ok.yaml", "station:\n  vendor: V\nhooks:\n  made_up_hook: echo\n"),
    );
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.profile.station?.vendor).toBe("V");
    expect(loaded.warnings.join("\n")).toContain("made_up_hook");
  });

  it("reads a JSON profile", () => {
    const loaded = loadProfileFile(file("ok.json", '{"connector_id": 2}'));
    expect(loaded.ok && loaded.profile.connector_id).toBe(2);
  });

  it("a file that cannot be read is one message with the error code, never the path content", () => {
    const loaded = loadProfileFile(join(dir, "missing.yaml"));
    expect(loaded).toEqual({
      ok: false,
      message: "Error: cannot read the profile (ENOENT)",
    });
  });

  it("a directory is not a profile", () => {
    const loaded = loadProfileFile(dir);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok)
      expect(loaded.message).toStartWith("Error: cannot read the profile (");
  });

  it("a file above 1 MiB is refused without being parsed", () => {
    const loaded = loadProfileFile(
      file("big.yaml", `# ${"x".repeat(1_048_577)}\n`),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) {
      expect(loaded.message).toBe(
        "Error: invalid profile:\n  the profile is larger than 1 MiB, which is not read",
      );
    }
  });

  it("an invalid profile lists each problem on its own indented line and never echoes a value", () => {
    const loaded = loadProfileFile(
      file(
        "bad.yaml",
        "default_timeout: -5\nid_tokens:\n  valid: SECRET-TOKEN-VALUE\nunknown_key: 1\n",
      ),
    );
    expect(loaded.ok).toBe(false);
    if (loaded.ok) return;
    const lines = loaded.message.split("\n");
    expect(lines[0]).toBe("Error: invalid profile:");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(1)) expect(line.startsWith("  ")).toBe(true);
    expect(loaded.message).toContain("unknown_key");
    expect(loaded.message).not.toContain("SECRET-TOKEN-VALUE");
  });

  it("control characters in a key name cannot reach the terminal", () => {
    const loaded = loadProfileFile(
      file("esc.json", '{"bad\\u001b[31mkey": 1}'),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.message).not.toContain("\u001b");
  });
});

describe("applyProfile", () => {
  const station = {
    station: { vendor: "PV", model: "PM", serial: "SN-1" },
  } as const;

  it("applies vendor, model and serial when the command line gave none", () => {
    const applied = applyProfile(args(), station);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.options.vendor).toBe("PV");
    expect(applied.options.model).toBe("PM");
    expect(applied.options.bootNotification?.chargePointSerialNumber).toBe(
      "SN-1",
    );
  });

  it("a flag on the command line wins over the profile for vendor and model", () => {
    const applied = applyProfile(
      args(["--vendor", "FlagV", "--model", "FlagM"]),
      station,
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.options.vendor).toBe("FlagV");
    expect(applied.options.model).toBe("FlagM");
  });

  it("leaves the options alone for an empty profile", () => {
    const a = args();
    const applied = applyProfile(a, {});
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.options.vendor).toBe(a.options.vendor);
    expect(applied.options.connectors).toBe(a.options.connectors);
    expect(applied.templateTimeoutMs).toBe(a.templateTimeoutMs);
    expect(applied.options.bootNotification).toEqual(
      a.options.bootNotification,
    );
  });

  it("raises the connector count to the profile's connector_id", () => {
    const applied = applyProfile(args(), { connector_id: 3 });
    expect(applied.ok && applied.options.connectors).toBe(3);
  });

  it("refuses a connector_id above an explicit --connectors", () => {
    const applied = applyProfile(args(["--connectors", "1"]), {
      connector_id: 2,
    });
    expect(applied).toEqual({
      ok: false,
      message:
        "Error: the profile's connector_id is above the number of connectors given with --connectors",
    });
  });

  it("accepts a connector_id equal to or below an explicit --connectors", () => {
    expect(
      applyProfile(args(["--connectors", "2"]), { connector_id: 2 }).ok,
    ).toBe(true);
    const lower = applyProfile(args(["--connectors", "4"]), {
      connector_id: 2,
    });
    expect(lower.ok && lower.options.connectors).toBe(4);
  });

  it("default_timeout becomes the per-template cap in milliseconds, unless --template-timeout was given", () => {
    const fromProfile = applyProfile(args(), { default_timeout: 45 });
    expect(fromProfile.ok && fromProfile.templateTimeoutMs).toBe(45_000);
    const fromFlag = applyProfile(args(["--template-timeout", "9"]), {
      default_timeout: 45,
    });
    expect(fromFlag.ok && fromFlag.templateTimeoutMs).toBe(9000);
  });

  it("does not mutate the arguments it was given", () => {
    const a = args();
    const before = JSON.stringify(a.options);
    applyProfile(a, { ...station, connector_id: 2 });
    expect(JSON.stringify(a.options)).toBe(before);
  });
});

describe("hookRunnerFor", () => {
  it("is undefined for a profile without hooks, or with an empty hooks table", () => {
    expect(hookRunnerFor({})).toBeUndefined();
    expect(hookRunnerFor({ hooks: {} })).toBeUndefined();
    expect(hookRunnerFor({ id_tokens: { valid: "T" } })).toBeUndefined();
  });
  it("is a runner once a hook exists", () => {
    const runner = hookRunnerFor({ hooks: { default: "true" } });
    expect(runner).toBeDefined();
    expect(typeof runner?.run).toBe("function");
  });
});
