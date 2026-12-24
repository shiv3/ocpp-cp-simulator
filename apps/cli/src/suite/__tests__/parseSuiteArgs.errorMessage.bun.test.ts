import { describe, expect, it } from "bun:test";
import { parseSuiteArgs } from "../parseSuiteArgs";

// The connection-flag parser prints its error line and then the whole charge
// point usage; only the error line names the flag at fault.

function message(argv: string[]): string {
  const parsed = parseSuiteArgs(argv, {});
  if (parsed.ok) throw new Error("expected a refusal");
  return parsed.message;
}

describe("suite run names only the flag at fault", () => {
  it("a missing --cp-id is reported as required", () => {
    expect(message(["--ws-url", "ws://127.0.0.1:1/"])).toBe(
      "Error: --cp-id is required",
    );
  });

  it("a missing --ws-url is reported as required", () => {
    expect(message(["--cp-id", "C"])).toBe("Error: --ws-url is required");
  });

  it("a bad value names that flag only and not the value", () => {
    const text = message([
      "--ws-url",
      "ws://127.0.0.1:1/",
      "--cp-id",
      "C",
      "--authorization-key",
      "not-hex-secret",
    ]);
    expect(text).toBe("Error: invalid value for --authorization-key");
    expect(text).not.toContain("not-hex-secret");
  });
});
