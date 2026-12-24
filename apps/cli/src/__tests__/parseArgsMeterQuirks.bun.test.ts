import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseArgs } from "../cli/parseArgs";
import { buildBootstrap } from "../cli/serverOptions";

class Exit extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

let stderr = "";
const realExit = process.exit;
const realWrite = process.stderr.write.bind(process.stderr);
beforeEach(() => {
  stderr = "";
  process.exit = ((code?: number) => {
    throw new Exit(code);
  }) as never;
  process.stderr.write = ((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  }) as never;
});
afterEach(() => {
  process.exit = realExit;
  process.stderr.write = realWrite as never;
});

const base = [
  "bun",
  "main.ts",
  "--cp-id",
  "CP1",
  "--ws-url",
  "ws://csms.example.test/ocpp",
];
const run = (...flags: string[]) => parseArgs([...base, ...flags]);

function exitOf(fn: () => unknown): number | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof Exit) return e.code;
    throw e;
  }
  return -1;
}

describe("--meter-value-decimal-separator", () => {
  test("is off by default", () => {
    expect(run().meterValueDecimalSeparator).toBeUndefined();
  });

  test("takes a comma and carries it to the bootstrap charge point", () => {
    const o = run("--meter-value-decimal-separator", ",");
    expect(o.meterValueDecimalSeparator).toBe(",");
    expect(buildBootstrap(o)?.meterValueDecimalSeparator).toBe(",");
  });

  test("takes an explicit dot", () => {
    expect(
      run("--meter-value-decimal-separator", ".").meterValueDecimalSeparator,
    ).toBe(".");
  });

  test("another value exits 1 and says which are allowed", () => {
    expect(exitOf(() => run("--meter-value-decimal-separator", ";"))).toBe(1);
    expect(stderr).toBe(
      'Error: --meter-value-decimal-separator must be "." or ","\n',
    );
  });

  test("a missing value exits 1", () => {
    expect(
      exitOf(() => parseArgs([...base, "--meter-value-decimal-separator"])),
    ).toBe(1);
  });

  test("a comma on OCPP 2.0.1 is refused at startup", () => {
    expect(
      exitOf(() =>
        run(
          "--ocpp-version",
          "OCPP-2.0.1",
          "--meter-value-decimal-separator",
          ",",
        ),
      ),
    ).not.toBe(-1);
    expect(stderr).toContain("OCPP 1.6 only");
  });

  test("a comma on OCPP 1.6J is fine", () => {
    expect(
      run("--ocpp-version", "OCPP-1.6J", "--meter-value-decimal-separator", ",")
        .meterValueDecimalSeparator,
    ).toBe(",");
  });
});

describe("--empty-meter-values", () => {
  test("is off by default", () => {
    expect(run().emptyMeterValues).toBeFalsy();
  });

  test("turns the negative test on and carries it to the bootstrap charge point", () => {
    const o = run("--empty-meter-values");
    expect(o.emptyMeterValues).toBe(true);
    expect(buildBootstrap(o)?.emptyMeterValues).toBe(true);
  });

  test("the bootstrap omits it when off", () => {
    expect(buildBootstrap(run())).not.toHaveProperty("emptyMeterValues");
  });

  test("is refused on OCPP 1.5, which has no sampledValue list", () => {
    expect(
      exitOf(() => run("--ocpp-version", "OCPP-1.5", "--empty-meter-values")),
    ).not.toBe(-1);
    expect(stderr).toContain("emptyMeterValues is not supported on OCPP-1.5");
  });

  test("works on OCPP 2.0.1", () => {
    expect(
      run("--ocpp-version", "OCPP-2.0.1", "--empty-meter-values")
        .emptyMeterValues,
    ).toBe(true);
  });
});
