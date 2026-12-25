import { describe, expect, it } from "bun:test";
import { runSuite, type SuiteResult } from "@ocpp-cp-simulator/suite/runSuite";
import { SetupError } from "@ocpp-cp-simulator/suite/driver";
import { formatJson, toJsonReport } from "@ocpp-cp-simulator/suite/format";
import {
  fakeDriver,
  failed,
  passedAssertion,
  run,
  template,
} from "@ocpp-cp-simulator/suite/__tests__/fakeDriver";
import {
  compileSchema,
  errorsOf,
  loadSchema,
} from "../../__tests__/tck-contract/schemas";

// CONTRACT TEST (#346): the object `suite run --json` prints validates against
// packages/contracts/schema/suite-report.schema.json for every kind of result
// (PASS, FAIL with assertions, WARN, SKIP, setup error, --fail-on-skip). A
// renamed or removed member, or a changed enum value, fails here. Do not edit
// the schema to make that pass: follow docs/concepts/contract-stability.md.

const validate = compileSchema("suite-report.schema.json");

async function sample(): Promise<SuiteResult> {
  const { driver } = fakeDriver({
    templates: [
      template("cert16-a"),
      template("cert16-b"),
      template("cert16-c"),
      template("cert16-d"),
    ],
    runs: {
      "cert16-a": run("PASS"),
      "cert16-b": run("FAIL", { assertions: [passedAssertion, failed("b-1")] }),
      "cert16-c": run("PASS", {
        compatibilityVerdict: "WARNING",
        assertions: [{ ...failed("c-1"), severity: "warning" }],
      }),
      "cert16-d": run("SKIPPED"),
    },
  });
  return runSuite({
    driver,
    version: "OCPP-1.6J",
    csms: "ws://user:pw@csms.test/ocpp",
    failOnSkip: true,
  });
}

describe("suite-report.schema.json", () => {
  it("is a versioned draft-07 schema", () => {
    const schema = loadSchema("suite-report.schema.json");
    expect(schema["$schema"]).toBe("http://json-schema.org/draft-07/schema#");
    expect(schema["x-contractVersion"]).toBe(1);
  });

  it("accepts the report of a run with every outcome", async () => {
    const report = JSON.parse(formatJson(await sample())) as Record<
      string,
      unknown
    >;
    expect(validate(report), errorsOf(validate)).toBe(true);
    const outcomes = (report.results as Array<{ outcome: string }>).map(
      (r) => r.outcome,
    );
    expect(new Set(outcomes).size).toBeGreaterThanOrEqual(3);
    expect(report.failOnSkip).toBe(true);
  });

  it("accepts a report with a setup error and no results", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-a")],
      openError: () => new SetupError("cannot connect"),
    });
    const result = await runSuite({
      driver,
      version: "OCPP-1.6J",
      csms: "ws://x",
    });
    const report = toJsonReport(result);
    expect(report.setupError).toBeDefined();
    expect(validate(report), errorsOf(validate)).toBe(true);
  });

  it("accepts members a later version adds", async () => {
    const report = { ...toJsonReport(await sample()), added: { later: true } };
    expect(validate(report), errorsOf(validate)).toBe(true);
  });

  it.each(["version", "csms", "summary", "coverage", "results"])(
    "rejects a report without %s",
    async (key) => {
      const report: Record<string, unknown> = {
        ...toJsonReport(await sample()),
      };
      delete report[key];
      expect(validate(report)).toBe(false);
    },
  );

  it("rejects a renamed result member", async () => {
    const report = toJsonReport(await sample()) as {
      results: Array<Record<string, unknown>>;
    };
    const [first, ...rest] = report.results;
    const renamed: Record<string, unknown> = {
      ...first,
      template_id: first?.templateId,
    };
    delete renamed.templateId;
    expect(validate({ ...report, results: [renamed, ...rest] })).toBe(false);
  });

  it("rejects an outcome outside PASS / FAIL / WARN / SKIP", async () => {
    const report = toJsonReport(await sample()) as {
      results: Array<Record<string, unknown>>;
    };
    const results = report.results.map((r, i) =>
      i === 0 ? { ...r, outcome: "PASSED" } : r,
    );
    expect(validate({ ...report, results })).toBe(false);
  });
});
