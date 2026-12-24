// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import {
  AUTHORIZE_WAIT_SEC,
  BENCH_ID_ROOT,
  BENCH_OCPP_VERSIONS,
  BenchValidationError,
  CALL_WATCHDOG_SEC,
  MAX_FLEET_SIZE,
  MAX_ID_TAG_LENGTH,
  MAX_SOCKETS,
  MAX_SWEEP_POINTS,
  MAX_WARMUP_SEC,
  RPC_HEADROOM,
  RPC_RATE_PER_SOCKET,
  START_CONFIRM_MARGIN_SEC,
  START_CONFIRM_TIMEOUT_MS,
  benchCpId,
  benchIdPattern,
  benchIdTag,
  cyclePeriodSec,
  holdSec,
  maxSustainableFleet,
  minSustainableTxIntervalSec,
  newRunId,
  parseArgv,
  radicalInverseBase2,
  recommendedWarmupSec,
  requiredRpcPerSec,
  socketPoolSize,
  staggerOffsetsMs,
  sustainableRpcPerSec,
  validateOptions,
} from "../lib.ts";
import { argMap } from "./testKit.ts";

describe("parseArgv", () => {
  it("parses --flag value pairs", () => {
    const m = parseArgv(["--duration", "60", "--tx-interval", "1"]);
    expect(m.get("duration")?.value).toBe("60");
    expect(m.get("tx-interval")?.value).toBe("1");
  });

  it("rejects a flag missing its value", () => {
    expect(() => parseArgv(["--duration"])).toThrow(BenchValidationError);
  });

  it("rejects a bare positional argument", () => {
    expect(() => parseArgv(["bar"])).toThrow(BenchValidationError);
  });

  it("rejects an unknown flag instead of silently ignoring it", () => {
    // `--duraton 5` used to parse into the map, never be read, and let the
    // run proceed on the default duration — a typo that silently produced a
    // benchmark measuring something other than what was asked for.
    expect(() => parseArgv(["--duraton", "5"])).toThrow(/unknown flag/);
  });

  it("takes a boolean flag without swallowing the next argument", () => {
    const m = parseArgv(["--allow-existing", "--duration", "60"]);
    expect(m.has("allow-existing")).toBe(true);
    expect(m.get("duration")?.value).toBe("60");
  });

  it("takes a boolean flag as the last argument", () => {
    expect(parseArgv(["--allow-existing"]).has("allow-existing")).toBe(true);
  });
});

describe("validateOptions — happy path and defaults", () => {
  it("accepts the minimal required flags and fills in defaults", () => {
    const opts = validateOptions(argMap());
    expect(opts.csmsUrl).toBe("ws://localhost:8887/ocpp");
    expect(opts.daemonUrl).toBe("http://127.0.0.1:9700");
    expect(opts.counts).toEqual([10, 50, 100, 200]);
    expect(opts.durationSec).toBe(60);
    expect(opts.heartbeatIntervalSec).toBe(5);
    expect(opts.txIntervalSec).toBe(0);
    expect(opts.ocppVersion).toBe("OCPP-1.6J");
    expect(opts.warmupSec).toBe(CALL_WATCHDOG_SEC);
    expect(opts.daemonBasicAuth).toBeNull();
  });

  it("strips a trailing slash from --daemon-url", () => {
    const raw = parseArgv([
      "--csms-url",
      "ws://localhost:8887/ocpp",
      "--daemon-url",
      "http://127.0.0.1:9700/",
    ]);
    expect(validateOptions(raw).daemonUrl).toBe("http://127.0.0.1:9700");
  });

  it("accepts paired basic-auth flags", () => {
    const opts = validateOptions(
      argMap([
        "--daemon-basic-auth-user",
        "u",
        "--daemon-basic-auth-pass",
        "p",
      ]),
    );
    expect(opts.daemonBasicAuth).toEqual({ username: "u", password: "p" });
  });
});

describe("validateOptions — bounds and guards", () => {
  it("requires --csms-url and --daemon-url", () => {
    expect(() => validateOptions(parseArgv([]))).toThrow(BenchValidationError);
  });

  it("rejects a csms-url with an unsupported scheme", () => {
    expect(() =>
      validateOptions(
        parseArgv([
          "--csms-url",
          "ftp://x",
          "--daemon-url",
          "http://127.0.0.1:9700",
        ]),
      ),
    ).toThrow(/--csms-url/);
  });

  it("rejects an http(s) --csms-url rather than silently running OCPP-J", () => {
    // An http(s) URL used to produce a WebSocket fleet against an HTTP
    // endpoint while the flag documentation promised SOAP — and SOAP has no
    // CALL duration histogram to report either way, which is why
    // `--ocpp-version` refuses the SOAP versions for the same reason.
    for (const url of ["http://localhost:8080/ocpp", "https://csms/ocpp"]) {
      expect(() =>
        validateOptions(
          parseArgv([
            "--csms-url",
            url,
            "--daemon-url",
            "http://127.0.0.1:9700",
          ]),
        ),
      ).toThrow(/--csms-url must use ws or wss/);
    }
  });

  it("rejects a daemon-url with a ws scheme", () => {
    expect(() =>
      validateOptions(
        parseArgv([
          "--csms-url",
          "ws://x",
          "--daemon-url",
          "ws://127.0.0.1:9700",
        ]),
      ),
    ).toThrow(BenchValidationError);
  });

  it("rejects a daemon-url longer than MAX_URL_LENGTH", () => {
    const long = "http://" + "a".repeat(2050) + ".test";
    expect(() =>
      validateOptions(
        parseArgv(["--csms-url", "ws://x", "--daemon-url", long]),
      ),
    ).toThrow(BenchValidationError);
  });

  it("rejects non-ascending --counts", () => {
    expect(() => validateOptions(argMap(["--counts", "10,5,20"]))).toThrow(
      /ascending/,
    );
  });

  it("rejects duplicate values in --counts", () => {
    expect(() => validateOptions(argMap(["--counts", "10,10,20"]))).toThrow(
      /ascending/,
    );
  });

  it("rejects a --counts entry above MAX_FLEET_SIZE", () => {
    expect(() =>
      validateOptions(argMap(["--counts", `10,${MAX_FLEET_SIZE + 1}`])),
    ).toThrow(BenchValidationError);
  });

  it("rejects more than MAX_SWEEP_POINTS entries in --counts", () => {
    const many = Array.from(
      { length: MAX_SWEEP_POINTS + 1 },
      (_, i) => i + 1,
    ).join(",");
    expect(() => validateOptions(argMap(["--counts", many]))).toThrow(
      BenchValidationError,
    );
  });

  it("rejects --duration below the minimum", () => {
    expect(() => validateOptions(argMap(["--duration", "1"]))).toThrow(
      BenchValidationError,
    );
  });

  it("rejects --heartbeat-interval of 0", () => {
    expect(() =>
      validateOptions(argMap(["--heartbeat-interval", "0"])),
    ).toThrow(BenchValidationError);
  });

  it("rejects a negative --tx-interval", () => {
    expect(() => validateOptions(argMap(["--tx-interval", "-1"]))).toThrow(
      BenchValidationError,
    );
  });

  it("rejects --duration shorter than 2x --heartbeat-interval", () => {
    expect(() =>
      validateOptions(argMap(["--duration", "5", "--heartbeat-interval", "5"])),
    ).toThrow(/twice/);
  });

  it("accepts --duration exactly 2x --heartbeat-interval", () => {
    expect(() =>
      validateOptions(
        argMap(["--duration", "10", "--heartbeat-interval", "5"]),
      ),
    ).not.toThrow();
  });

  it("rejects a --health-path without a leading slash", () => {
    expect(() => validateOptions(argMap(["--health-path", "healthz"]))).toThrow(
      BenchValidationError,
    );
  });

  it("rejects a lone --daemon-basic-auth-user without the password", () => {
    expect(() =>
      validateOptions(argMap(["--daemon-basic-auth-user", "u"])),
    ).toThrow(BenchValidationError);
  });
});

describe("--ocpp-version", () => {
  it("defaults to OCPP-1.6J and is carried into the options block", () => {
    // Not cosmetic: `cp.create_many` defaults to 1.6J on its own, so this is
    // the value `growFleet` has to send for a 2.x CSMS to see 2.x stations.
    expect(validateOptions(argMap()).ocppVersion).toBe("OCPP-1.6J");
  });

  it("accepts every OCPP-J version the simulator supports", () => {
    for (const version of ["OCPP-1.6J", "OCPP-2.0.1", "OCPP-2.1"] as const) {
      expect(
        validateOptions(argMap(["--ocpp-version", version])).ocppVersion,
      ).toBe(version);
    }
    expect([...BENCH_OCPP_VERSIONS].sort()).toEqual([
      "OCPP-1.6J",
      "OCPP-2.0.1",
      "OCPP-2.1",
    ]);
  });

  it("rejects the SOAP versions, which have no CALL duration histogram", () => {
    // A SOAP log line carries no message id to correlate a response back
    // with, so `ocppcp_ocpp_call_duration_seconds` stays empty and the run
    // would print a latency table of dashes and call it a measurement.
    for (const version of ["OCPP-1.2", "OCPP-1.5", "OCPP-1.6S"]) {
      expect(() =>
        validateOptions(argMap(["--ocpp-version", version])),
      ).toThrow(/--ocpp-version must be one of/);
    }
  });

  it("rejects a version the simulator does not know at all", () => {
    expect(() =>
      validateOptions(argMap(["--ocpp-version", "OCPP-3.0"])),
    ).toThrow(BenchValidationError);
    // A near-miss spelling is a typo, not a request for the default.
    expect(() =>
      validateOptions(argMap(["--ocpp-version", "ocpp-2.0.1"])),
    ).toThrow(BenchValidationError);
  });
});

describe("--warmup", () => {
  it("adds the ramp only when there is a cycle to ramp up", () => {
    // `holdSec` floors at 1s, so `cyclePeriodSec(0)` is 2 — but the idle axis
    // starts no transactions at all and has nothing to ramp. Asking for the
    // period unconditionally invented a 2s ramp for a fleet that never uses
    // one.
    expect(recommendedWarmupSec(0)).toBe(CALL_WATCHDOG_SEC);
    // `--tx-interval 1` really cycles every 2s, so its ramp is 2s, not 1s.
    expect(recommendedWarmupSec(1)).toBe(CALL_WATCHDOG_SEC + 2);
    expect(recommendedWarmupSec(15)).toBe(CALL_WATCHDOG_SEC + 15);
  });

  it("defaults to one CALL watchdog on the idle axis", () => {
    expect(validateOptions(argMap()).warmupSec).toBe(CALL_WATCHDOG_SEC);
  });

  it("defaults to the stagger ramp plus one watchdog on the active axis", () => {
    // The active axis spreads first transactions across one --tx-interval, so
    // a fixed 30s warmup would open the window while part of the fleet had
    // still not issued its first StartTransaction.
    const opts = validateOptions(argMap(["--tx-interval", "45"]));
    expect(opts.warmupSec).toBe(CALL_WATCHDOG_SEC + 45);
    expect(recommendedWarmupSec(45)).toBe(CALL_WATCHDOG_SEC + 45);
  });

  it("caps the computed default at MAX_WARMUP_SEC", () => {
    expect(recommendedWarmupSec(3600)).toBe(MAX_WARMUP_SEC);
    expect(
      validateOptions(argMap(["--tx-interval", "3600"])).warmupSec,
    ).toBeLessThanOrEqual(MAX_WARMUP_SEC);
  });

  it("accepts an explicit value, including 0", () => {
    expect(validateOptions(argMap(["--warmup", "90"])).warmupSec).toBe(90);
    // 0 is a deliberate opt-out for a smoke run; the script prints a note
    // rather than refusing, since the cost is attribution, not correctness
    // of the latency columns.
    expect(validateOptions(argMap(["--warmup", "0"])).warmupSec).toBe(0);
  });

  it("rejects a negative --warmup and one past MAX_WARMUP_SEC", () => {
    expect(() => validateOptions(argMap(["--warmup", "-1"]))).toThrow(
      /--warmup must be between 0 and/,
    );
    expect(() =>
      validateOptions(argMap(["--warmup", String(MAX_WARMUP_SEC + 1)])),
    ).toThrow(/--warmup must be between 0 and/);
  });
});

describe("staggerOffsetsMs", () => {
  const PERIOD_MS = 60_000;

  /** The widest silent stretch in the cycle, as a fraction of one period —
   *  the thing a stagger exists to keep small, and what a burst blows up. */
  function maxGapFraction(offsetsMs: readonly number[]): number {
    const sorted = [...offsetsMs].sort((a, b) => a - b);
    let widest = 0;
    for (let i = 0; i < sorted.length; i++) {
      const next = sorted[(i + 1) % sorted.length]!;
      const gap =
        i === sorted.length - 1
          ? next + PERIOD_MS - sorted[i]!
          : next - sorted[i]!;
      widest = Math.max(widest, gap);
    }
    return widest / PERIOD_MS;
  }

  it("spreads one cohort across the cycle period", () => {
    expect(staggerOffsetsMs(0, 4, 60)).toEqual([0, 30_000, 15_000, 45_000]);
    // Never reaches the full period: an offset of one period would collide
    // with the first CP's next cycle rather than sit between the others.
    expect(staggerOffsetsMs(0, 4, 60).every((ms) => ms < PERIOD_MS)).toBe(true);
  });

  it("spans the cycle period, not the raw --tx-interval", () => {
    // A hold is floored at 1s, so `--tx-interval 1` really cycles every 2s.
    // Spreading over 1s would bunch the whole fleet into half the phase space.
    expect(staggerOffsetsMs(0, 2, 1)).toEqual([0, 1_000]);
    expect(cyclePeriodSec(1)).toBe(2);
  });

  it("keeps later cohorts out of the phases earlier ones already hold", () => {
    // The finding: `armLoad` gets only the step's *new* charge points, so a
    // per-cohort stagger restarted at phase 0 every step. With --counts 1,2,3
    // and step durations that are multiples of the period, all three singleton
    // cohorts landed in nearly the same phase — a burst, and a knee belonging
    // to this script rather than to the daemon.
    const first = staggerOffsetsMs(0, 1, 60);
    const second = staggerOffsetsMs(1, 1, 60);
    const third = staggerOffsetsMs(2, 1, 60);
    expect(new Set([...first, ...second, ...third]).size).toBe(3);
    // And they are genuinely spread, not merely distinct.
    expect(maxGapFraction([...first, ...second, ...third])).toBeLessThanOrEqual(
      2 / 3,
    );
  });

  it("stays well spread at every fleet size a growing sweep passes through", () => {
    // The property that makes fixed global phases work at all: *every prefix*
    // of the sequence is near-uniform, so the fleet is spread at each step of
    // the sweep without ever re-phasing a charge point that is already
    // cycling. A perfect ring would be 1/n; a burst would be ~1.
    //
    // Swept over the **whole accepted range**, not a sample of it: the docs
    // promise `2/n` in three places, and `--counts` reaches MAX_FLEET_SIZE.
    // The worst case sits at n = 2^k + 1, where the true bound
    // `1/2^floor(log2 n)` is at its closest to `2/n`, so a loop that stopped
    // early would leave the promise untested exactly where it is tightest.
    for (let n = 1; n <= MAX_FLEET_SIZE; n++) {
      expect(maxGapFraction(staggerOffsetsMs(0, n, 60))).toBeLessThanOrEqual(
        2 / n,
      );
    }
    // And the tightest points specifically, named so a regression says why.
    // From k = 1: `floor(log2 n)` is k only once n = 2^k + 1 exceeds 2, and at
    // n = 2 the two phases are 0 and ½, a gap of ½ rather than 1.
    for (let k = 1; k <= 10; k++) {
      const n = 2 ** k + 1;
      expect(maxGapFraction(staggerOffsetsMs(0, n, 60))).toBeCloseTo(
        1 / 2 ** k,
        10,
      );
    }
  });

  it("gives a grown fleet the same phases as one created all at once", () => {
    // Grow-in-place must not change the answer: cohorts of 10, then 40, then
    // 50 must leave the fleet in exactly the arrangement 100 at once would.
    const grown = [
      ...staggerOffsetsMs(0, 10, 60),
      ...staggerOffsetsMs(10, 40, 60),
      ...staggerOffsetsMs(50, 50, 60),
    ];
    expect(grown).toEqual(staggerOffsetsMs(0, 100, 60));
    expect(new Set(grown).size).toBe(100);
  });

  it("is deterministic, so two identical runs issue the same pattern", () => {
    // The project's contract is that every random behaviour is seeded and
    // replayable (docs/analyses/fleet-load-and-observability-roadmap.md).
    // `Math.random()` here made the phase distribution — and so the observed
    // knee — differ between two runs with identical flags.
    const a = staggerOffsetsMs(0, 50, 30);
    const b = staggerOffsetsMs(0, 50, 30);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(50);
  });

  it("returns nothing for an empty step and zeros for the idle axis", () => {
    expect(staggerOffsetsMs(0, 0, 30)).toEqual([]);
    expect(staggerOffsetsMs(0, 3, 0)).toEqual([0, 0, 0]);
  });

  it("generates the van der Corput sequence it documents", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(radicalInverseBase2)).toEqual([
      0, 0.5, 0.25, 0.75, 0.125, 0.625, 0.375, 0.875,
    ]);
  });
});

describe("waiting for a transaction to start (#302)", () => {
  it("waits for authorization, never merely for a hold", () => {
    // The finding: `--tx-interval 2` gives a 1s hold while `authorizeAndWait`
    // may legitimately take 10s, so a hold-length wait declared the start dead
    // while it was still pending — the stop then hit a transaction that did
    // not exist and the next cycle began into the arrival of the old one.
    expect(START_CONFIRM_TIMEOUT_MS).toBeGreaterThan(AUTHORIZE_WAIT_SEC * 1000);
    for (const tx of [1, 2, 3, 5, 10]) {
      expect(START_CONFIRM_TIMEOUT_MS).toBeGreaterThan(holdSec(tx) * 1000);
    }
  });

  it("waits long enough for the answer to be definitive", () => {
    // `authorizeAndWait` never rejects: on timeout it warns and resolves
    // "Accepted". So past its bound the start was genuinely denied, and a
    // cycle that waited this long waited for an answer rather than giving up.
    expect(START_CONFIRM_TIMEOUT_MS).toBe(
      (AUTHORIZE_WAIT_SEC + START_CONFIRM_MARGIN_SEC) * 1000,
    );
    expect(START_CONFIRM_MARGIN_SEC).toBeGreaterThan(0);
  });
});

describe("--allow-existing", () => {
  it("defaults to false", () => {
    expect(validateOptions(argMap()).allowExisting).toBe(false);
  });

  it("is set by the flag", () => {
    expect(validateOptions(argMap(["--allow-existing"])).allowExisting).toBe(
      true,
    );
  });
});

describe("the socket pool's sustainable load ceiling (#302)", () => {
  it("derives the required rate from the real cycle period, not the raw flag", () => {
    // `holdMs` is floored at 1s, so --tx-interval 1 really cycles every 2s.
    // Computing the requirement from the flag would have overstated it by 2x
    // there and rejected runs the pool can actually drive.
    expect(holdSec(1)).toBe(1);
    expect(cyclePeriodSec(1)).toBe(2);
    expect(cyclePeriodSec(4)).toBe(4);
    // Two RPCs (start + stop) per charge point per cycle.
    expect(requiredRpcPerSec(1000, 4)).toBe(500);
    expect(requiredRpcPerSec(1000, 1)).toBe(1000);
    // The idle axis issues nothing after arming.
    expect(requiredRpcPerSec(2000, 0)).toBe(0);
  });

  it("sizes the pool by the transaction rate, not only by the fleet", () => {
    // 200 CPs fit on one socket by count, but at --tx-interval 2 they need
    // 200 RPC/s and one socket allows 64 — the throttle that made the bench
    // apply a third of the configured load and report its latency as the
    // configured load's.
    expect(socketPoolSize(200, 0)).toBe(1);
    expect(socketPoolSize(200, 2)).toBe(
      Math.ceil(200 / (RPC_RATE_PER_SOCKET * RPC_HEADROOM)),
    );
    expect(socketPoolSize(200, 2)).toBeGreaterThan(1);
    // Never past the cap; validateOptions is what refuses those runs.
    expect(socketPoolSize(MAX_FLEET_SIZE, 2)).toBe(MAX_SOCKETS);
  });

  it("refuses a sweep the pool cannot sustain, with the numbers", () => {
    // The finding verbatim: N=2000 at --tx-interval 2 needs ~2000 RPC/s and
    // ten sockets allow 640.
    expect(() =>
      validateOptions(argMap(["--counts", "2000", "--tx-interval", "2"])),
    ).toThrow(BenchValidationError);
    let message = "";
    try {
      validateOptions(argMap(["--counts", "2000", "--tx-interval", "2"]));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("2000 control-plane RPC/s");
    expect(message).toContain(
      `${sustainableRpcPerSec(MAX_SOCKETS).toFixed(0)} RPC/s`,
    );
    expect(message).toContain(
      `--tx-interval to ${minSustainableTxIntervalSec(2000)}`,
    );
    expect(message).toContain(`--counts at ${maxSustainableFleet(2)}`);
  });

  it("accepts the same fleet once --tx-interval clears the ceiling", () => {
    const tx = minSustainableTxIntervalSec(2000);
    const opts = validateOptions(
      argMap(["--counts", "2000", "--tx-interval", String(tx)]),
    );
    expect(opts.counts.at(-1)).toBe(2000);
    expect(requiredRpcPerSec(2000, tx)).toBeLessThanOrEqual(
      sustainableRpcPerSec(MAX_SOCKETS),
    );
    // And one below it does not.
    expect(() =>
      validateOptions(
        argMap(["--counts", "2000", "--tx-interval", String(tx - 1)]),
      ),
    ).toThrow(BenchValidationError);
  });

  it("never rejects the idle axis, whatever the fleet size", () => {
    // Heartbeats are daemon-side timers; the bench issues no recurring RPC.
    expect(
      validateOptions(argMap(["--counts", String(MAX_FLEET_SIZE)])).counts.at(
        -1,
      ),
    ).toBe(MAX_FLEET_SIZE);
  });

  it("states a ceiling the two helpers agree on", () => {
    for (const tx of [2, 3, 5, 10, 60]) {
      const n = maxSustainableFleet(tx);
      expect(requiredRpcPerSec(n, tx)).toBeLessThanOrEqual(
        sustainableRpcPerSec(MAX_SOCKETS),
      );
      expect(requiredRpcPerSec(n + 1, tx)).toBeGreaterThan(
        sustainableRpcPerSec(MAX_SOCKETS),
      );
    }
  });
});

describe("predicted charge point ids (#302)", () => {
  it("expands the pattern the daemon is asked for", () => {
    // The ids a batch offers must be nameable before its RPC answers: a
    // create that times out after the daemon created the charge points leaves
    // them registered, and the next run's preflight refuses that daemon.
    const runId = "abc-1234";
    expect(benchIdPattern(runId)).toBe("BENCH-abc-1234-{n:06}");
    expect(benchCpId(runId, 1)).toBe("BENCH-abc-1234-000001");
    expect(benchCpId(runId, 42)).toBe("BENCH-abc-1234-000042");
    expect(benchCpId(runId, 1000)).toBe("BENCH-abc-1234-001000");
    expect(benchCpId(runId, 999_999)).toBe("BENCH-abc-1234-999999");
    // Past the pad width the index simply grows, exactly as padStart does in
    // `expandIdPattern`.
    expect(benchCpId(runId, 1_000_000)).toBe("BENCH-abc-1234-1000000");
  });

  it("gives every run its own id space, so a collision cannot arise", () => {
    // The primary fix for "the benchmark deletes charge points it did not
    // create": it is not that we reason about the ack correctly, it is that a
    // pre-existing charge point cannot be sitting on an id this run offers.
    const a = newRunId(1_700_000_000_000);
    const b = newRunId(1_700_000_000_000);
    expect(a).not.toBe(b);
    expect(benchCpId(a, 1)).not.toBe(benchCpId(b, 1));
    // The shared root is what still recognises an older run's leftovers.
    expect(benchCpId(a, 1).startsWith(`${BENCH_ID_ROOT}-`)).toBe(true);
    // A run id never contains the `{n}` placeholder or anything that would
    // change how the daemon expands the pattern.
    expect(a).toMatch(/^[0-9a-z]+-[0-9a-z]{4}$/);
  });

  it("sorts run ids in run order and stays inside the daemon's id cap", () => {
    const early = newRunId(1_700_000_000_000, () => 0);
    const later = newRunId(1_700_000_001_000, () => 0);
    expect(later > early).toBe(true);
    // MAX_GENERATED_CP_ID_LENGTH is 256 in packages/contracts/src/methods.ts.
    expect(benchCpId(newRunId(Date.now()), 999_999).length).toBeLessThan(64);
  });
});

describe("per-charge-point idTags (#302)", () => {
  const RUN_A = "m1a2b3c-9f2x";
  const RUN_B = "m1a2b3c-7k4p";

  it("gives every charge point in a run a different tag", () => {
    // All of them presenting DEFAULT_ID_TAG made a CSMS that enforces
    // per-idTag concurrency answer ConcurrentTx to every concurrent start
    // after the first, so the run applied a fraction of the load it reported.
    const tags = new Set(
      Array.from({ length: 500 }, (_, i) => benchIdTag(RUN_A, i + 1)),
    );
    expect(tags.size).toBe(500);
  });

  it("keeps two runs against one CSMS out of each other's way", () => {
    expect(benchIdTag(RUN_A, 1)).not.toBe(benchIdTag(RUN_B, 1));
  });

  it("is deterministic, so the traffic stays replayable", () => {
    expect(benchIdTag(RUN_A, 42)).toBe(benchIdTag(RUN_A, 42));
  });

  it("fits OCPP 1.6's CiString20 IdToken", () => {
    // 20 is the wire limit, not a style choice: a longer tag is invalid on the
    // wire and a conforming CSMS may reject the Authorize outright.
    for (const index of [1, 999, 999_999, MAX_FLEET_SIZE]) {
      const tag = benchIdTag(newRunId(Date.now()), index);
      expect(tag.length).toBeLessThanOrEqual(MAX_ID_TAG_LENGTH);
      expect(tag.length).toBeGreaterThan(0);
    }
  });

  it("stays printable ASCII, whatever the run id looked like", () => {
    expect(benchIdTag("weird/id:with@stuff", 7)).toMatch(/^[A-Za-z0-9]+$/);
  });
});
