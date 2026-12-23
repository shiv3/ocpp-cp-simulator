import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toJunit } from "../junit";
import { runSuite } from "../runSuite";
import { failed, fakeDriver, run, template } from "./fakeDriver";

const xsd = join(import.meta.dir, "../../fixtures/junit.xsd");
const xmllint = Bun.which("xmllint");

/**
 * #1165: the JUnit file validates against the JUnit schema (D6: a structural
 * test in reports.bun.test.ts plus this xmllint step, no npm dependency).
 * On a machine without xmllint the test is skipped. The CI step that installs
 * the tool sets `REQUIRE_XMLLINT`, and there a missing xmllint fails the test.
 */
describe("JUnit output against the XSD", () => {
  const runIt = xmllint || process.env.REQUIRE_XMLLINT ? it : it.skip;
  runIt("validates with xmllint --schema", async () => {
    expect(xmllint).not.toBeNull();
    const { driver } = fakeDriver({
      templates: [
        template("cert16-pass"),
        template("cert16-fail"),
        template("cert16-warn"),
        template("cert16-skip", { assertionCount: 0 }),
      ],
      runs: {
        "cert16-fail": run("FAIL", { assertions: [failed("a1", "<b>&</b>")] }),
        "cert16-warn": run("PASS", { compatibilityVerdict: "WARNING" }),
      },
    });
    const result = await runSuite({
      driver,
      version: "OCPP-2.0.1",
      csms: "wss://c/x",
    });
    const dir = mkdtempSync(join(tmpdir(), "junit-xsd-"));
    try {
      const file = join(dir, "junit.xml");
      writeFileSync(file, toJunit(result));
      const proc = Bun.spawnSync(
        [xmllint as string, "--noout", "--schema", xsd, file],
        {
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(proc.stderr.toString()).toContain("validates");
      expect(proc.exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
