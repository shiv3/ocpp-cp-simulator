// End-to-end spawn test of `ocpp-cp-sim trace check` (#1227): the real
// main.ts reads a trace file, prints text or JSON and sets the exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "trace-check-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const rec = (o: Record<string, unknown>) =>
  JSON.stringify({
    schemaVersion: "1.1",
    ocppVersion: "1.6",
    transport: "json",
    chargePointId: "CP1",
    ...o,
  });
const call = (
  id: string,
  action: string,
  payload: unknown,
  timestamp: string,
) => [
  rec({
    timestamp,
    direction: "cp-to-csms",
    messageType: "CALL",
    messageId: id,
    action,
    payload,
  }),
  rec({
    timestamp,
    direction: "csms-to-cp",
    messageType: "CALLRESULT",
    messageId: id,
    action,
    payload:
      action === "StartTransaction"
        ? { transactionId: 7, idTagInfo: { status: "Accepted" } }
        : {},
  }),
];
const meter = (id: string, ts: string, wh: string) =>
  call(
    id,
    "MeterValues",
    {
      connectorId: 1,
      transactionId: 7,
      meterValue: [
        {
          timestamp: ts,
          sampledValue: [
            {
              value: wh,
              measurand: "Energy.Active.Import.Register",
              unit: "Wh",
            },
          ],
        },
      ],
    },
    ts,
  );

function trace(name: string, lastWh: string): string {
  const lines = [
    ...call(
      "1",
      "StartTransaction",
      {
        connectorId: 1,
        idTag: "T",
        meterStart: 0,
        timestamp: "2030-01-01T00:00:00.000Z",
      },
      "2030-01-01T00:00:00.000Z",
    ),
    ...meter("2", "2030-01-01T00:01:00.000Z", "500"),
    ...meter("3", "2030-01-01T00:02:00.000Z", lastWh),
  ];
  const path = join(dir, name);
  writeFileSync(path, lines.join("\n") + "\n");
  return path;
}

const run = (...args: string[]) =>
  Bun.spawnSync(["bun", "apps/cli/src/main.ts", "trace", "check", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });

describe("trace check subcommand (e2e spawn, #1227)", () => {
  test("exits 0 and says OK on a consistent trace", () => {
    const proc = run(trace("ok.jsonl", "900"));
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toStartWith(
      "OK: no invariant violated in 6 records",
    );
  });

  test("exits 1 and names the invariant and the records on a violation", () => {
    const proc = run(trace("bad.jsonl", "400"));
    expect(proc.exitCode).toBe(1);
    const out = proc.stdout.toString();
    expect(out).toStartWith("FAIL: 1 violation(s) in 6 records");
    expect(out).toContain("energy.monotonic (1)");
    expect(out).toContain("went from 500 Wh to 400 Wh");
    expect(out).toContain("(records #3 #5)");
  });

  test("--json prints one object with the offending records", () => {
    const proc = run(trace("bad2.jsonl", "400"), "--json");
    expect(proc.exitCode).toBe(1);
    const result = JSON.parse(proc.stdout.toString());
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toMatchObject({
      invariant: "energy.monotonic",
      transactionId: "7",
      values: { before: 500, after: 400 },
      records: [
        { index: 2, record: { action: "MeterValues" } },
        { index: 4, record: { action: "MeterValues" } },
      ],
    });
  });

  test("exits 2 on a file that is not a trace, and on bad flags", () => {
    const path = join(dir, "junk.jsonl");
    writeFileSync(path, "not json\n");
    const junk = run(path);
    expect(junk.exitCode).toBe(2);
    expect(junk.stderr.toString()).toContain("line 1: not JSON");
    expect(run().exitCode).toBe(2);
    expect(run(join(dir, "missing.jsonl")).exitCode).toBe(2);
  });
});
