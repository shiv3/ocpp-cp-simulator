// A behavior's un-awaited work that throws its own error must not take the
// process, and with it the other stations, down.
import { describe, expect, test } from "bun:test";
import path from "node:path";

const fixture = path.join(import.meta.dir, "behaviorRejectionGuard.fixture.ts");

async function runFixture(mode: "guard" | "none") {
  const proc = Bun.spawn([process.execPath, "run", fixture, mode], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out, err, code };
}

describe("installBehaviorRejectionGuard", () => {
  test("contains a behavior's own un-awaited error: reported on its station, the other station keeps answering", async () => {
    const { out, code, err } = await runFixture("guard");
    expect(err).not.toMatch(/my own error/);
    expect(code).toBe(0);
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual({
      warned: true,
      otherOnline: true,
      otherAnswers: "result",
    });
  }, 30_000);

  test("without the guard the same behavior fails the process (control)", async () => {
    const { code, err } = await runFixture("none");
    expect(code).not.toBe(0);
    expect(err).toMatch(/my own error/);
  }, 30_000);
});
