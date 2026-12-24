import { describe, expect, it } from "vitest";
import {
  DEFAULT_RUNTIME_MODE,
  parseRuntimeMode,
  resolveRuntimeMode,
} from "./RuntimeMode";

describe("parseRuntimeMode", () => {
  it("is local by default", () => {
    expect(DEFAULT_RUNTIME_MODE).toBe("local");
    expect(parseRuntimeMode(undefined)).toBe("local");
    expect(parseRuntimeMode(null)).toBe("local");
    expect(parseRuntimeMode("")).toBe("local");
  });
  it("reads remote without regard to case or surrounding space", () => {
    expect(parseRuntimeMode("remote")).toBe("remote");
    expect(parseRuntimeMode(" REMOTE ")).toBe("remote");
    expect(parseRuntimeMode("Remote")).toBe("remote");
  });
  it("any other text is local, not an error", () => {
    expect(parseRuntimeMode("local")).toBe("local");
    expect(parseRuntimeMode("daemon")).toBe("local");
    expect(parseRuntimeMode("remote2")).toBe("local");
  });
});

describe("resolveRuntimeMode", () => {
  it("an explicit value, even an empty one, is parsed and the environment is not consulted", () => {
    expect(resolveRuntimeMode("remote")).toBe("remote");
    expect(resolveRuntimeMode("")).toBe("local");
    expect(resolveRuntimeMode("nope")).toBe("local");
  });
  it("without a value it falls back to a mode (the build environment or local)", () => {
    expect(["local", "remote"]).toContain(resolveRuntimeMode());
    expect(["local", "remote"]).toContain(resolveRuntimeMode(null));
  });
});
