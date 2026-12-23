import { afterEach, describe, expect, it } from "bun:test";
import { cleanUpHookRuns, runHookTemplate as run } from "./hookTemplateRun";

// The hook-driven CSMS test-case templates (#1324) whose test case asks only
// that the CSMS sends the call: each passes when a hook makes the CSMS send it
// and fails when the CSMS never does.

afterEach(cleanUpHookRuns);

const TEMPLATES = [
  "cert201-get-variables-single",
  "cert201-get-variables-multiple",
  "cert201-set-variables-single",
  "cert201-set-variables-multiple",
  "cert201-clear-authorization-cache-rejected",
  "cert201-get-local-list-version-listed",
  "cert201-get-local-list-version-empty",
  "cert201-trigger-not-implemented",
] as const;

describe.each(TEMPLATES)("%s", (template) => {
  it("passes when the CSMS sends the call", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it("fails when the CSMS never sends the call", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});
