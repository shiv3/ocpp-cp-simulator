import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { vehicleProfileSchema } from "@ocpp-cp-simulator/contracts/vehicle";
import {
  handmadeCurves,
  handmadeVariant,
} from "@ocpp-cp-simulator/core/cp/infrastructure/vehicle-catalog/open-ev-directory/__tests__/handmadeResponses";
import {
  parseVehicleImportArgs,
  runVehicleImport,
  type VehicleImportArgs,
  type VehicleImportDeps,
} from "../vehicleImportCommand";

const ALPHA = "alpha:demo-ev-lr";
const KEY = "sentinel-key-6f1c2a";

function harness(
  files: Record<string, string>,
  extra: Partial<VehicleImportDeps> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const written: Record<string, string> = {};
  const deps: VehicleImportDeps = {
    readFile: (path) => {
      if (!(path in files)) throw new Error("ENOENT");
      return files[path]!;
    },
    writeFile: (path, content) => {
      written[path] = content;
    },
    env: {},
    now: () => "2026-12-24T00:00:00.000Z",
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    ...extra,
  };
  return { deps, out, err, written };
}

function args(argv: string[]): VehicleImportArgs {
  const parsed = parseVehicleImportArgs(["import", ...argv]);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.args;
}

const FILES = {
  "v.json": JSON.stringify(handmadeVariant()),
  "c.json": JSON.stringify(handmadeCurves()),
};

describe("parseVehicleImportArgs", () => {
  it("needs exactly one source and refuses conflicting picks", () => {
    expect(parseVehicleImportArgs(["import"]).ok).toBe(false);
    expect(
      parseVehicleImportArgs([
        "import",
        "--variant",
        "var_1",
        "--variant-file",
        "v.json",
      ]).ok,
    ).toBe(false);
    expect(
      parseVehicleImportArgs([
        "import",
        "--variant",
        "var_1",
        "--curves-file",
        "c.json",
      ]).ok,
    ).toBe(false);
    expect(
      parseVehicleImportArgs([
        "import",
        "--variant",
        "var_1",
        "--curve",
        "c",
        "--no-curve",
      ]).ok,
    ).toBe(false);
    expect(parseVehicleImportArgs(["list"]).ok).toBe(false);
    expect(parseVehicleImportArgs(["import", "--variant"]).ok).toBe(false);
    expect(args(["--variant", "var_1", "--no-curve"]).curveId).toBeNull();
  });
});

describe("vehicle import (#458)", () => {
  it("lists the candidates and exits 2 without both picks", async () => {
    const h = harness(FILES);
    const code = await runVehicleImport(
      args(["--variant-file", "v.json", "--curves-file", "c.json"]),
      h.deps,
    );
    expect(code).toBe(2);
    const text = h.err.join("");
    expect(text).toContain(ALPHA);
    expect(text).toContain("crv_alpha01");
    expect(text).toContain("ESTIMATED, 3 points");
    expect(h.out).toEqual([]);
    expect(h.written).toEqual({});
  });

  it("writes a profile vehicle_profiles.save accepts, with the report on stderr", async () => {
    const h = harness(FILES);
    const code = await runVehicleImport(
      args([
        "--variant-file",
        "v.json",
        "--curves-file",
        "c.json",
        "--source-record",
        ALPHA,
        "--curve",
        "crv_alpha01",
        "--output",
        "p.json",
      ]),
      h.deps,
    );
    expect(code).toBe(0);
    const profile = vehicleProfileSchema.parse(
      JSON.parse(h.written["p.json"]!),
    );
    expect(profile.origin?.curveId).toBe("crv_alpha01");
    expect(h.out).toEqual([]);
    const report = h.err.join("");
    expect(report).toContain("AC: usable");
    expect(report).toContain(
      "variant:/sourceRecords/0/specifications/grossBatteryKwh",
    );
  });

  it("--json prints the profile and the report", async () => {
    const h = harness(FILES);
    const code = await runVehicleImport(
      args([
        "--variant-file",
        "v.json",
        "--source-record",
        "beta:42",
        "--no-curve",
        "--json",
      ]),
      h.deps,
    );
    expect(code).toBe(0);
    const printed = JSON.parse(h.out.join(""));
    expect(printed.report.missingSpecs).toEqual([
      "usableBatteryKwh",
      "dcMaxKw",
    ]);
    expect(printed.report.ac.missing).toEqual(["usableBatteryKwh"]);
  });

  it("reports an unreadable or non-JSON file", async () => {
    const h = harness({ "bad.json": "{" });
    expect(
      await runVehicleImport(args(["--variant-file", "missing.json"]), h.deps),
    ).toBe(1);
    expect(
      await runVehicleImport(args(["--variant-file", "bad.json"]), h.deps),
    ).toBe(1);
    expect(h.err.join("")).toMatch(/cannot read missing\.json/);
    expect(h.err.join("")).toMatch(/bad\.json is not JSON/);
  });

  it("fetches with the key from the environment and never prints it", async () => {
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const h = harness(
      {},
      {
        env: { OED_BASE_URL: "https://evd.example.test", OED_API_KEY: KEY },
        fetch: async (url, init) => {
          const headers = init.headers as Record<string, string>;
          seen.push({ url, auth: headers.authorization });
          const body = url.endsWith("/charging-curves")
            ? handmadeCurves()
            : handmadeVariant();
          return new Response(JSON.stringify(body), {
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    const code = await runVehicleImport(
      args([
        "--variant",
        "var_demo0001",
        "--source-record",
        ALPHA,
        "--curve",
        "crv_alpha01",
        "--json",
      ]),
      h.deps,
    );
    expect(code).toBe(0);
    expect(seen.map((s) => s.url).sort()).toEqual([
      "https://evd.example.test/v1/variants/var_demo0001",
      "https://evd.example.test/v1/variants/var_demo0001/charging-curves",
    ]);
    expect(seen.every((s) => s.auth === `Bearer ${KEY}`)).toBe(true);
    expect(h.out.join("") + h.err.join("")).not.toContain(KEY);
  });

  it("maps a refused key to an error without the key", async () => {
    const h = harness(
      {},
      {
        env: { OED_BASE_URL: "https://evd.example.test", OED_API_KEY: KEY },
        fetch: async () =>
          new Response(JSON.stringify({ detail: `bad key ${KEY}` }), {
            status: 401,
            headers: { "content-type": "application/problem+json" },
          }),
      },
    );
    const code = await runVehicleImport(
      args([
        "--variant",
        "var_demo0001",
        "--no-curve",
        "--source-record",
        ALPHA,
      ]),
      h.deps,
    );
    expect(code).toBe(1);
    expect(h.err.join("")).toMatch(/^Error: /);
    expect(h.out.join("") + h.err.join("")).not.toContain(KEY);
  });

  it("refuses a key over plain http to another host and an import turned off", async () => {
    const plain = harness(
      {},
      {
        env: { OED_BASE_URL: "http://evd.example.test", OED_API_KEY: KEY },
      },
    );
    expect(
      await runVehicleImport(args(["--variant", "var_1"]), plain.deps),
    ).toBe(1);
    const off = harness({}, { env: { OED_BASE_URL: "none" } });
    expect(await runVehicleImport(args(["--variant", "var_1"]), off.deps)).toBe(
      1,
    );
    expect(off.err.join("")).toMatch(/turned off/);
  });
});

describe("ocpp-cp-sim vehicle import, end to end", () => {
  const repoRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("imports saved answers through the CLI entry point", () => {
    dir = mkdtempSync(join(tmpdir(), "vehicle-import-"));
    writeFileSync(join(dir, "v.json"), FILES["v.json"]);
    writeFileSync(join(dir, "c.json"), FILES["c.json"]);
    const out = join(dir, "profile.json");
    const result = spawnSync(
      "bun",
      [
        "apps/cli/src/main.ts",
        "vehicle",
        "import",
        "--variant-file",
        join(dir, "v.json"),
        "--curves-file",
        join(dir, "c.json"),
        "--source-record",
        ALPHA,
        "--curve",
        "crv_beta01",
        "--id",
        "demo",
        "--output",
        out,
      ],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, OED_BASE_URL: "none" },
      },
    );
    expect(result.stderr).toContain("Imported demo");
    expect(result.status).toBe(0);
    const profile = vehicleProfileSchema.parse(
      JSON.parse(readFileSync(out, "utf8")),
    );
    expect(profile.id).toBe("demo");
    expect(profile.origin?.curveQuality).toBe("MEASURED");
  });
});
