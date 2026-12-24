import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCpFlag } from "../cpFlags";
import { createParseState } from "../parseState";
import { parseServerFlag } from "../serverFlags";

// A value flag followed by another flag (or by nothing) used to take that
// flag as its value: `--cp-id --json` set cpId to "--json" and lost the JSON
// mode. Every value flag now refuses a missing value, as --header and --label
// already did.

class Exit extends Error {}

function parse(
  parser: typeof parseCpFlag,
  flag: string,
  next: string | undefined,
) {
  let stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Exit();
  }) as typeof process.exit);
  const state = createParseState();
  let exited = false;
  try {
    parser(state, flag, next as string, { i: 0 });
  } catch (err) {
    if (!(err instanceof Exit)) throw err;
    exited = true;
  }
  return { exited, stderr, state };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const CP_VALUE_FLAGS = [
  "--ws-url",
  "--cp-id",
  "--connectors",
  "--cp-count",
  "--bootstrap-concurrency",
  "--start-delay",
  "--start-jitter",
  "--start-seed",
  "--cp-id-pattern",
  "--send",
  "--basic-auth-user",
  "--web-console-basic-auth-user",
  "--http-basic-auth-user",
  "--vendor",
  "--model",
];

const PASSWORD_FLAGS = [
  "--basic-auth-pass",
  "--web-console-basic-auth-pass",
  "--http-basic-auth-pass",
];

const SERVER_VALUE_FLAGS = [
  "--scenario",
  "--scenario-template",
  "--scenario-template-file",
  "--scenario-connector",
  "--http-port",
  "--http-host",
  "--http-url",
];

describe("value flags refuse a missing value", () => {
  it.each(CP_VALUE_FLAGS)("%s --json", (flag) => {
    const { exited, stderr } = parse(parseCpFlag, flag, "--json");
    expect(exited).toBe(true);
    expect(stderr).toContain(`${flag} requires a value`);
  });

  it.each(CP_VALUE_FLAGS)("%s at the end", (flag) => {
    expect(parse(parseCpFlag, flag, undefined).exited).toBe(true);
  });

  it.each(SERVER_VALUE_FLAGS)("%s --json", (flag) => {
    const { exited, stderr } = parse(parseServerFlag, flag, "--json");
    expect(exited).toBe(true);
    expect(stderr).toContain(`${flag} requires a value`);
  });

  it.each(PASSWORD_FLAGS)("%s at the end", (flag) => {
    expect(parse(parseCpFlag, flag, undefined).exited).toBe(true);
  });

  it.each(PASSWORD_FLAGS)("%s takes a password that starts with --", (flag) => {
    expect(parse(parseCpFlag, flag, "--secret").exited).toBe(false);
  });

  it("still takes a value", () => {
    const { exited, state } = parse(parseCpFlag, "--cp-id", "CP-1");
    expect(exited).toBe(false);
    expect(state.cpId).toBe("CP-1");
  });
});
