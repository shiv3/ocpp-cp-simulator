import { describe, expect, it } from "bun:test";
import { behaviorFlagProblem } from "../flags";

const base = {
  serverMode: true,
  behaviorFiles: ["a.ts"],
  allowBehaviorCode: true,
  unsafeRemote: false,
};

describe("behaviorFlagProblem: --allow-behavior-reload", () => {
  it("is allowed with the daemon and a --behavior file", () => {
    expect(
      behaviorFlagProblem({ ...base, allowBehaviorReload: true }),
    ).toBeNull();
  });
  it("does nothing outside the daemon, and says to use --watch-behaviors", () => {
    const problem = behaviorFlagProblem({
      ...base,
      serverMode: false,
      allowBehaviorReload: true,
    });
    expect(problem).toContain("--allow-behavior-reload");
    expect(problem).toContain("--watch-behaviors");
  });
  it("needs a --behavior file", () => {
    expect(
      behaviorFlagProblem({
        ...base,
        behaviorFiles: [],
        allowBehaviorReload: true,
      }),
    ).toContain("no --behavior file was given");
  });
});

describe("behaviorFlagProblem: precedence of the refusals", () => {
  it("--allow-behavior-code with --unsafe-remote is reported first", () => {
    const problem = behaviorFlagProblem({
      ...base,
      unsafeRemote: true,
      useBehaviors: ["x"],
      behaviorFiles: [],
    });
    expect(problem).toContain("cannot be combined with --unsafe-remote");
  });
  it("an empty --use-behavior list is not a selection", () => {
    expect(
      behaviorFlagProblem({ ...base, behaviorFiles: [], useBehaviors: [] }),
    ).toBeNull();
  });
  it("--watch-behaviors false is no request", () => {
    expect(
      behaviorFlagProblem({
        ...base,
        behaviorFiles: [],
        watchBehaviors: false,
      }),
    ).toBeNull();
  });
  it("every refusal starts with Error: so the CLI prints it as one", () => {
    const problems = [
      behaviorFlagProblem({ ...base, unsafeRemote: true }),
      behaviorFlagProblem({ ...base, allowBehaviorCode: false }),
      behaviorFlagProblem({ ...base, behaviorFiles: [], useBehaviors: ["a"] }),
      behaviorFlagProblem({ ...base, behaviorFiles: [], watchBehaviors: true }),
      behaviorFlagProblem({
        ...base,
        serverMode: false,
        allowBehaviorReload: true,
      }),
      behaviorFlagProblem({
        ...base,
        behaviorFiles: [],
        allowBehaviorReload: true,
      }),
    ];
    for (const p of problems) expect(p?.startsWith("Error: ")).toBe(true);
  });
});
