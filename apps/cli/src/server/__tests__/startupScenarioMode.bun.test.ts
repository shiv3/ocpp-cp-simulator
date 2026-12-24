import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readStartupScenarioFile,
  resolveStartupScenarioMode,
  startupScenarioOptionConflict,
} from "../startupScenarioMode";

const opt = (extra: Record<string, string | null> = {}) => ({
  scenario: null,
  scenarioTemplate: null,
  scenarioTemplateFile: null,
  scenarioConnector: "all",
  ...extra,
});

const dir = mkdtempSync(join(tmpdir(), "startup-mode-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("startupScenarioOptionConflict (#314)", () => {
  it("is null without options, with none set, or with exactly one", () => {
    expect(startupScenarioOptionConflict(null)).toBeNull();
    expect(startupScenarioOptionConflict(opt())).toBeNull();
    expect(
      startupScenarioOptionConflict(opt({ scenario: "a.json" })),
    ).toBeNull();
    expect(
      startupScenarioOptionConflict(opt({ scenarioTemplate: "t" })),
    ).toBeNull();
    expect(
      startupScenarioOptionConflict(opt({ scenarioTemplateFile: "t.json" })),
    ).toBeNull();
  });
  it("names the flags it cannot reconcile in a fixed order", () => {
    expect(
      startupScenarioOptionConflict(
        opt({ scenario: "a.json", scenarioTemplate: "t" }),
      ),
    ).toBe(
      "--scenario-template, --scenario cannot be combined - pass exactly one startup scenario option",
    );
    expect(
      startupScenarioOptionConflict(
        opt({
          scenario: "a.json",
          scenarioTemplate: "t",
          scenarioTemplateFile: "f.json",
        }),
      ),
    ).toContain(
      "--scenario-template, --scenario-template-file, --scenario cannot",
    );
  });
  it("an empty string is not a set option", () => {
    expect(
      startupScenarioOptionConflict(
        opt({ scenario: "", scenarioTemplate: "t" }),
      ),
    ).toBeNull();
  });
  it("the connector selection is not a scenario option", () => {
    expect(
      startupScenarioOptionConflict(
        opt({ scenario: "a.json", scenarioConnector: "1,2" }),
      ),
    ).toBeNull();
  });
});

describe("resolveStartupScenarioMode", () => {
  it("is null for no options or none set", () => {
    expect(resolveStartupScenarioMode(null)).toBeNull();
    expect(resolveStartupScenarioMode(opt())).toBeNull();
  });
  it("names the one mode the flags choose", () => {
    expect(resolveStartupScenarioMode(opt({ scenarioTemplate: "t1" }))).toEqual(
      {
        kind: "template",
        templateId: "t1",
      },
    );
    expect(
      resolveStartupScenarioMode(opt({ scenarioTemplateFile: "t.json" })),
    ).toEqual({ kind: "templateFile", path: "t.json" });
    expect(resolveStartupScenarioMode(opt({ scenario: "s.json" }))).toEqual({
      kind: "file",
      path: "s.json",
    });
  });
  it("throws the conflict message instead of ranking two flags", () => {
    expect(() =>
      resolveStartupScenarioMode(
        opt({ scenario: "s.json", scenarioTemplateFile: "t.json" }),
      ),
    ).toThrow("--scenario-template-file, --scenario cannot be combined");
  });
});

describe("readStartupScenarioFile", () => {
  it("is null without options, with none set and for a built-in template", () => {
    expect(readStartupScenarioFile(null)).toBeNull();
    expect(readStartupScenarioFile(opt())).toBeNull();
    expect(readStartupScenarioFile(opt({ scenarioTemplate: "t" }))).toBeNull();
  });
  it("reads a file once and returns its text and parsed definition", () => {
    const path = join(dir, "ok.json");
    writeFileSync(path, '{"id":"s1","name":"n"}');
    const read = readStartupScenarioFile(opt({ scenario: path }));
    expect(read).toMatchObject({
      path,
      text: '{"id":"s1","name":"n"}',
      definition: { id: "s1" },
      error: null,
    });
  });
  it("reads the template file flag as well", () => {
    const path = join(dir, "tpl.json");
    writeFileSync(path, '{"id":"t1"}');
    expect(
      readStartupScenarioFile(opt({ scenarioTemplateFile: path }))?.definition,
    ).toMatchObject({ id: "t1" });
  });
  it("carries the failure instead of throwing when the file is missing", () => {
    const path = join(dir, "missing.json");
    const read = readStartupScenarioFile(opt({ scenario: path }));
    expect(read?.path).toBe(path);
    expect(read?.text).toBeNull();
    expect(read?.definition).toBeNull();
    expect(read?.error).toBeInstanceOf(Error);
  });
  it("carries the parse failure when the file is not JSON", () => {
    const path = join(dir, "bad.json");
    writeFileSync(path, "{nope");
    const read = readStartupScenarioFile(opt({ scenario: path }));
    expect(read?.definition).toBeNull();
    expect(read?.text).toBeNull();
    expect(read?.error).toBeInstanceOf(SyntaxError);
  });
  it("refuses a conflicting combination rather than reading either", () => {
    expect(() =>
      readStartupScenarioFile(opt({ scenario: "a", scenarioTemplate: "t" })),
    ).toThrow("cannot be combined");
  });
});
