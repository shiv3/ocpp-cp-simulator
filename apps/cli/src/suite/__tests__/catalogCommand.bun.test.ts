import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { runSuiteCommand } from "../suiteCommand";

// `ocpp-cp-sim suite catalog` (#1114): the catalog of the bundled templates,
// printed from the registry the build ships (no checkout needed).

async function catalog(
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runSuiteCommand(["catalog", ...args], {
    stdout: (t) => void (out += t),
    stderr: (t) => void (err += t),
  });
  return { code, out, err };
}

describe("suite catalog", () => {
  it("prints the checked-in catalog file byte for byte", async () => {
    const { code, out, err } = await catalog([]);
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toBe(
      readFileSync(
        new URL(
          "../../../../../packages/core/schema/template-catalog.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
  });

  it("--provenance adds the build and leaves the rest alone", async () => {
    const plain = JSON.parse((await catalog([])).out) as Record<
      string,
      unknown
    >;
    const { code, out } = await catalog(["--provenance"]);
    const withBuild = JSON.parse(out) as Record<string, unknown> & {
      build: { simulatorVersion: string };
    };
    expect(code).toBe(0);
    expect(typeof withBuild.build.simulatorVersion).toBe("string");
    const { build: _build, ...rest } = withBuild;
    expect(rest).toEqual(plain);
  });

  it("exposes the ids a consumer looks up", async () => {
    const parsed = JSON.parse((await catalog([])).out) as {
      kind: string;
      templates: Array<{ id: string }>;
    };
    expect(parsed.kind).toBe("ocpp-cp-simulator.template-catalog");
    expect(parsed.templates.map((t) => t.id)).toContain(
      "cert16-tc010-remote-start",
    );
  });

  it("--help prints the usage and a stray argument is refused", async () => {
    expect((await catalog(["--help"])).out).toContain("suite catalog");
    const bad = await catalog(["--nope"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("Unknown argument");
    expect(bad.out).toBe("");
  });
});
