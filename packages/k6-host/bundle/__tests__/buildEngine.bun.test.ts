import { describe, expect, it } from "bun:test";
import { buildEngineInSubprocess as buildEngine } from "../buildEngine";

describe("k6 engine bundle (#1126)", () => {
  it("is one lean ES module that only imports k6 modules", async () => {
    const { code, stubbed } = await buildEngine();
    // The full bundle is ~3.8 MB; v2.x schemas and handlers, X.509, SOAP, `ws`,
    // the SQLite repositories and zod JSON Schema generation are out.
    expect(code.length).toBeLessThan(1_300_000);
    expect(stubbed).toContain("ws");
    expect(stubbed).toContain("../transport/soap");
    for (const set of ["v201", "v21"]) {
      expect(
        stubbed.some((path) =>
          path.endsWith(`ocpp-ts/dist/validation/${set}.js`),
        ),
      ).toBe(true);
    }
    // The OCPP 2.x handler and checks, the SQLite repositories and zod's JSON
    // Schema generation: unused by a 1.6J station without a database, and
    // each fails loudly if reached.
    for (const path of [
      "packages/core/src/cp/infrastructure/transport/OCPPMessageHandlerV201.ts",
      "packages/core/src/cp/infrastructure/transport/v21/inboundRegistryV21.ts",
      "packages/core/src/cp/infrastructure/persistence/SqliteConnectorRuntimeRepository.ts",
      "node_modules/zod/v4/core/to-json-schema.js",
    ]) {
      expect(stubbed).toContain(path);
    }
    // The wire rules (frame faults, the frameRule node) run in the engine
    // (#1716): their module is bundled as it is.
    expect(stubbed).not.toContain(
      "packages/core/src/cp/domain/charge-point/wireFaults.ts",
    );
    expect(code).not.toContain("wire rules are not available");
    expect(code).toContain("is not available in the k6 engine");
    expect(code).toContain("the k6 engine has no database");

    const imports = new Bun.Transpiler({ loader: "js" })
      .scanImports(code)
      .map((i) => i.path);
    // k6 resolves these itself; anything else would fail at k6's init.
    expect(imports.every((p) => p === "k6" || p.startsWith("k6/"))).toBe(true);
    expect(imports).toContain("k6/websockets");
    expect(code).not.toMatch(/node:(fs|path|net|http|crypto)/);
  });

  it("exports exactly what script.js imports", async () => {
    const { code } = await buildEngine({ minify: false });
    const exports = new Bun.Transpiler({ loader: "js" }).scan(code).exports;
    expect([...exports].sort()).toEqual([
      "k6Options",
      "readFleetConfig",
      "runVu",
    ]);
  });
});
