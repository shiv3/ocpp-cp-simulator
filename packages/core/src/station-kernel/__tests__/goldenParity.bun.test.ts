import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeFrames } from "../../test/goldenWire/normalize";
import { adapter16 } from "../adapters/v16";
import { createAdapter201 } from "../adapters/v201";
import { Drive, type DriveOptions } from "./drive";

/**
 * The proof the prototype is for: one station-domain script, run through the
 * 1.6 adapter and through the 2.0.1 adapter, produces the wire the current
 * implementation produces for the same flow. The oracle is the existing golden
 * fixtures (`test/goldenWire/fixtures`), read as they are and compared after
 * the golden rig's own normalization.
 */

const FIXTURES = join(import.meta.dir, "../../test/goldenWire/fixtures");
const fixture = (name: string): string[] =>
  readFileSync(join(FIXTURES, `${name}.jsonl`), "utf8")
    .trimEnd()
    .split("\n");

interface Flow {
  /** Fixture name without the version prefix. */
  readonly name: string;
  readonly options?: DriveOptions;
  readonly run: (station: Drive) => void;
}

const FLOWS: Flow[] = [
  { name: "boot", run: (s) => s.boot() },
  {
    name: "boot-two-connectors",
    options: { evses: [1, 1] },
    run: (s) => s.boot(),
  },
  { name: "authorize", run: (s) => s.boot().authorize("TAG-AUTH") },
  {
    name: "local-start-stop",
    run: (s) => s.boot().occupy().start("TAG-1").stop().leave(),
  },
  {
    name: "local-start-meter-stop",
    run: (s) =>
      s
        .boot()
        .occupy()
        .start("TAG-1")
        .meter(1500)
        .sample()
        .meter(4200)
        .sample()
        .stop(),
  },
];

const wire = (station: Drive): string[] =>
  normalizeFrames(station.runner.frames);

describe("the same domain script matches the golden wire of each version", () => {
  for (const flow of FLOWS) {
    test(`16-${flow.name}`, () => {
      const station = new Drive(adapter16, flow.options);
      flow.run(station);
      expect(wire(station)).toEqual(fixture(`16-${flow.name}`));
    });
    test(`201-${flow.name}`, () => {
      const station = new Drive(
        createAdapter201({ legacyStatusCadence: true }),
        flow.options,
      );
      flow.run(station);
      expect(wire(station)).toEqual(fixture(`201-${flow.name}`));
    });
  }
});

test("without the compatibility option 2.0.1 differs by the repeated Occupied only", () => {
  const flow = FLOWS[4];
  const station = new Drive(createAdapter201(), flow.options);
  flow.run(station);
  const golden = fixture("201-local-start-meter-stop");
  // The fixture reports Occupied a second time after the Ended event, where
  // the 2.x status did not change. Take that CALL and its answer out and the
  // rest is the same, in the same order (message ids renumbered).
  const repeated = golden.findIndex(
    (line, i) =>
      i > 6 &&
      line.includes('"a":"StatusNotification"') &&
      line.includes('"connectorStatus":"Occupied"'),
  );
  expect(repeated).toBeGreaterThan(0);
  const strip = (lines: string[]) =>
    lines.map((line) => line.replace(/"id":"id-\d+",/, ""));
  const expected = golden.filter(
    (_line, i) => i !== repeated && i !== repeated + 1,
  );
  expect(strip(wire(station))).toEqual(strip(expected));
});
