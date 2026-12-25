import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { blueprintSchema } from "@ocpp-cp-simulator/contracts/index";
import {
  acWallbox,
  dcTwin,
} from "@ocpp-cp-simulator/core/utils/blueprints/oecs/__tests__/handmadeOecs";
import {
  parseOecsImportArgs,
  runOecsImport,
  type OecsImportArgs,
  type OecsImportDeps,
} from "../oecsImportCommand";

function harness(files: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const written: Record<string, string> = {};
  const deps: OecsImportDeps = {
    readFile: (path) => {
      if (!(path in files)) throw new Error("ENOENT");
      return new TextEncoder().encode(files[path]!);
    },
    writeFile: (path, content) => {
      written[path] = content;
    },
    today: () => "2026-12-24",
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { deps, out, err, written };
}

function args(argv: string[]): OecsImportArgs {
  const parsed = parseOecsImportArgs(["import-oecs", ...argv]);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.args;
}

describe("parseOecsImportArgs", () => {
  it("needs a file and a known OCPP version", () => {
    expect(parseOecsImportArgs(["import-oecs"]).ok).toBe(false);
    expect(parseOecsImportArgs(["import"]).ok).toBe(false);
    expect(
      parseOecsImportArgs(["import-oecs", "a.json", "--ocpp-version", "1.6"])
        .ok,
    ).toBe(false);
    expect(parseOecsImportArgs(["import-oecs", "a.json", "b.json"]).ok).toBe(
      false,
    );
    expect(args(["a.json", "--ocpp-version", "OCPP-2.0.1"]).ocppVersion).toBe(
      "OCPP-2.0.1",
    );
  });
});

describe("blueprint import-oecs (#331)", () => {
  it("hashes the bytes read, so a whitespace change gives another hash", () => {
    const compact = JSON.stringify(acWallbox());
    const pretty = JSON.stringify(acWallbox(), null, 2);
    const h = harness({ "c.json": compact, "p.json": pretty });
    expect(runOecsImport(args(["c.json", "--json"]), h.deps)).toBe(0);
    expect(runOecsImport(args(["p.json", "--json"]), h.deps)).toBe(0);
    const [a, b] = h.out.map((o) => JSON.parse(o).blueprint);
    expect(a.source.documents[0].sha256).toBe(
      createHash("sha256").update(compact).digest("hex"),
    );
    expect(b.source.documents[0].sha256).not.toBe(a.source.documents[0].sha256);
    expect(a.params).toEqual(b.params);
    expect(a.source.documents[0].uri).toBe("file:c.json");
  });

  it("writes the blueprint to --output and the report to stderr", () => {
    const h = harness({ "dc.json": JSON.stringify(dcTwin()) });
    expect(
      runOecsImport(
        args([
          "dc.json",
          "--output",
          "bp.json",
          "--uri",
          "https://example.test/dc.json",
        ]),
        h.deps,
      ),
    ).toBe(0);
    const blueprint = JSON.parse(h.written["bp.json"]!);
    expect(blueprintSchema.safeParse(blueprint).success).toBe(true);
    expect(blueprint.source.documents[0].uri).toBe(
      "https://example.test/dc.json",
    );
    expect(h.out).toEqual([]);
    expect(h.err.join("")).toMatch(
      /blueprint rapidtest-rt-120-ocpp-2.0.1 \(OCPP-2.0.1, 2 connector\(s\)\)/,
    );
    expect(h.err.join("")).toContain("/hardware/connectors/0/type");
  });

  it("lists the OCPP candidates when the choice is ambiguous", () => {
    const doc = acWallbox();
    (doc.software as { protocols: unknown[] }).protocols.push({
      name: "OCPP",
      version: "2.0.1",
      transport: ["websocket/json"],
    });
    const h = harness({ "a.json": JSON.stringify(doc) });
    expect(runOecsImport(args(["a.json"]), h.deps)).toBe(1);
    expect(h.err.join("")).toMatch(
      /Choose with --ocpp-version:\n {4}OCPP-1\.6J/,
    );
    expect(h.written).toEqual({});
  });

  it("reports an unreadable or non-JSON file", () => {
    const h = harness({ "bad.json": "{" });
    expect(runOecsImport(args(["missing.json"]), h.deps)).toBe(1);
    expect(runOecsImport(args(["bad.json"]), h.deps)).toBe(1);
    expect(h.err.join("")).toMatch(/cannot read missing\.json/);
    expect(h.err.join("")).toMatch(/bad\.json is not UTF-8 JSON/);
  });
});

describe("ocpp-cp-sim blueprint import-oecs, end to end", () => {
  const repoRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("converts a document through the CLI entry point", () => {
    dir = mkdtempSync(join(tmpdir(), "oecs-import-"));
    const input = join(dir, "ac.json");
    const output = join(dir, "bp.json");
    writeFileSync(input, JSON.stringify(acWallbox(), null, 2));
    const result = spawnSync(
      "bun",
      [
        "apps/cli/src/main.ts",
        "blueprint",
        "import-oecs",
        input,
        "--output",
        output,
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(result.stderr).toContain("Converted");
    expect(result.status).toBe(0);
    const blueprint = JSON.parse(readFileSync(output, "utf8"));
    expect(blueprintSchema.parse(blueprint).params.vendor).toBe("Testbox");
    expect(blueprint.source.format).toBe("oecs");
  });
});
