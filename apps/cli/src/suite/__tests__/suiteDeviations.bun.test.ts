import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSuiteArgs } from "../parseSuiteArgs";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function file(name: string, text: string, dir?: string): string {
  const d = dir ?? mkdtempSync(join(tmpdir(), "suite-dev-"));
  if (dir === undefined) dirs.push(d);
  const path = join(d, name);
  writeFileSync(path, text);
  return path;
}

const entry = (template: string, expected: string): string =>
  `  - template: ${template}\n    ocpp: "1.6"\n    expected: ${expected}\n    reason: the CSMS accepts every token\n    link: https://example.test/issue/7\n`;

async function suite(
  extra: string[],
  select = ["cert16-tc023-1"],
): Promise<{ code: number; out: string; err: string }> {
  // This CSMS accepts every token, so cert16-tc023-1 FAILs; tc001 PASSes.
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted" }),
    authorizeStatus: "Accepted",
  });
  servers.push(server);
  let out = "";
  let err = "";
  const code = await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "SUITE01",
      "--ocpp",
      "1.6",
      ...select.flatMap((s) => ["--select", s]),
      ...extra,
    ],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
  );
  return { code, out, err };
}

describe("suite run --deviations", () => {
  it("a listed failure is KNOWN and exits 0; without the option it exits 1", async () => {
    const ledger = file(
      "dev.yaml",
      `deviations:\n${entry("cert16-tc023-1-authorize-invalid", "FAIL")}`,
    );
    const withLedger = await suite(["--deviations", ledger]);
    expect(withLedger.out).toContain("KNOWN  cert16-tc023-1-authorize-invalid");
    expect(withLedger.out).toContain("1 known deviation(s)");
    expect(withLedger.code).toBe(0);
    const without = await suite([]);
    expect(without.out).toContain("FAIL  cert16-tc023-1-authorize-invalid");
    expect(without.code).toBe(1);
  }, 60_000);

  it("another outcome than the listed one stays a failure", async () => {
    const ledger = file(
      "dev.yaml",
      `deviations:\n${entry("cert16-tc023-1-authorize-invalid", "WARN")}`,
    );
    const r = await suite(["--deviations", ledger, "--json"]);
    const json = JSON.parse(r.out) as {
      results: Array<{ outcome: string; reason: string }>;
    };
    expect(json.results[0].outcome).toBe("FAIL");
    expect(json.results[0].reason).toContain("the ledger lists WARN");
    expect(r.code).toBe(1);
  }, 60_000);

  it("a stale entry is reported; it fails the run only with --fail-on-stale-deviation", async () => {
    const ledger = file(
      "dev.yaml",
      `deviations:\n${entry("cert16-tc001-cold-boot", "FAIL")}`,
    );
    const select = ["cert16-tc001"];
    const warn = await suite(["--deviations", ledger], select);
    expect(warn.out).toContain("cert16-tc001-cold-boot now passes");
    expect(warn.code).toBe(0);
    const strict = await suite(
      ["--deviations", ledger, "--fail-on-stale-deviation"],
      select,
    );
    expect(strict.out).toContain("--fail-on-stale-deviation");
    expect(strict.code).toBe(1);
  }, 60_000);

  it("a profile names the ledger relative to itself; the flag wins", async () => {
    const dir = mkdtempSync(join(tmpdir(), "suite-dev-"));
    dirs.push(dir);
    file(
      "dev.yaml",
      `deviations:\n${entry("cert16-tc023-1-authorize-invalid", "FAIL")}`,
      dir,
    );
    const profile = file("profile.yaml", "deviations: dev.yaml\n", dir);
    const viaProfile = await suite(["--profile", profile]);
    expect(viaProfile.code).toBe(0);
    const empty = file("empty.yaml", "deviations: []\n");
    const flagWins = await suite(["--profile", profile, "--deviations", empty]);
    expect(flagWins.code).toBe(1);
  }, 60_000);

  it("a malformed ledger is a setup error before anything connects", async () => {
    const bad = file(
      "bad.yaml",
      "deviations:\n  - template: x\n    unknown: 1\n",
    );
    const r = await suite(["--deviations", bad]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("invalid deviations ledger");
    expect(r.out).toBe("");
    const missing = await suite([
      "--deviations",
      join(tmpdir(), "no-such-ledger.yaml"),
    ]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("cannot read the deviations ledger");
  });

  it("--fail-on-stale-deviation needs a ledger", async () => {
    const r = await suite(["--fail-on-stale-deviation"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("needs a ledger");
  });
});

describe("parseSuiteArgs", () => {
  it("takes the two flags", () => {
    const parsed = parseSuiteArgs([
      "--ws-url",
      "ws://x/ocpp",
      "--cp-id",
      "A",
      "--deviations=d.yaml",
      "--fail-on-stale-deviation",
    ]);
    expect(parsed.ok && parsed.args.deviationsFile).toBe("d.yaml");
    expect(parsed.ok && parsed.args.failOnStaleDeviation).toBe(true);
  });
});
