import * as os from "node:os";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  assertDaemonEmpty,
  assertSubscriptionSnapshotFits,
  assertMetricsAreCurrent,
  BENCH_ID_ROOT,
  fleetGauge,
  machineReport,
  parseExposition,
  type BenchOptions,
  type FleetGauge,
  type Sample,
} from "../lib.ts";
import { fetchWithDeadline } from "./context.ts";
import { reconnectsTotal } from "./growth.ts";

export async function fetchMetrics(
  daemonUrl: string,
  auth: { username: string; password: string } | null,
): Promise<Sample[]> {
  const headers: Record<string, string> = {};
  if (auth) {
    headers.Authorization =
      "Basic " +
      Buffer.from(`${auth.username}:${auth.password}`).toString("base64");
  }
  const res = await fetchWithDeadline(
    `${daemonUrl}/metrics`,
    { headers },
    "GET /metrics",
  );
  if (!res.ok) {
    throw new Error(`GET /metrics -> ${res.status} ${res.statusText}`);
  }
  return parseExposition(await res.text());
}

interface Preflight {
  readonly daemonVersion: string;
  /** The fleet gauge before this run created anything. Every later settle
   *  target and connected count is relative to it, so a run with
   *  `--allow-existing` still reports its own fleet rather than the daemon's. */
  readonly baseline: FleetGauge;
  /** `ocppcp_ws_reconnects_total` before this run created anything.
   *
   *  Needed because that counter is cumulative since **daemon** start, not
   *  since this run started. Seeding "reconnects seen so far" with 0 instead
   *  would make the first reading after an early event-socket loss include
   *  every reconnect the daemon had ever recorded — so `hb.load` would read
   *  `drift` on any daemon that had been up for a while, which is a marker
   *  that means nothing. */
  readonly reconnectsAtStart: number;
}

export async function preflight(
  opts: BenchOptions,
  runId: string,
): Promise<Preflight> {
  const headers: Record<string, string> = {};
  if (opts.daemonBasicAuth) {
    headers.Authorization =
      "Basic " +
      Buffer.from(
        `${opts.daemonBasicAuth.username}:${opts.daemonBasicAuth.password}`,
      ).toString("base64");
  }
  const healthRes = await fetchWithDeadline(
    `${opts.daemonUrl}${opts.healthPath}`,
    { headers },
    "the daemon health check",
  );
  if (!healthRes.ok) {
    throw new Error(
      `daemon health check failed: ${healthRes.status} ${healthRes.statusText}`,
    );
  }
  const health = (await healthRes.json()) as { ok?: boolean; version?: string };
  if (!health.ok) {
    throw new Error(`daemon health check returned ok:false`);
  }

  const metricsRes = await fetchWithDeadline(
    `${opts.daemonUrl}/metrics`,
    { headers },
    "GET /metrics",
  );
  if (metricsRes.status === 404) {
    throw new Error(
      "GET /metrics -> 404. Start the daemon with --metrics " +
        "(see docs/entities/daemon.md#metrics).",
    );
  }
  if (!metricsRes.ok) {
    throw new Error(
      `GET /metrics -> ${metricsRes.status} ${metricsRes.statusText}`,
    );
  }

  if (opts.outFile) {
    const dir = dirname(resolve(opts.outFile));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new Error(`--out ${opts.outFile}: directory ${dir} does not exist`);
    }
  }

  const samples = parseExposition(await metricsRes.text());
  // Before anything is created: a daemon predating this benchmark's counters
  // would otherwise run to completion and report zero abandoned calls, which
  // reads as "no problem" rather than "not measured".
  assertMetricsAreCurrent(samples);
  const preExisting = assertDaemonEmpty(samples, opts.allowExisting);
  // Before the banner and before anything is created, because this is the one
  // condition under which `--allow-existing` cannot run at all: the bench's
  // `events.subscribe` ack carries the daemon's whole registry through a
  // 10,000-element schema cap. Discovered here it names the condition; discovered
  // inside `FleetWatcher.open` it was a Zod error about `snapshot.cps`.
  // `preExisting` is the `ocppcp_charge_points` gauge total, used here as a
  // stand-in for `snapshot.cps.length`. The stand-in is **exact**, not
  // approximate: `renderMetrics` and `listChargePointSnapshots` both walk
  // `registry.list()` and both drop exactly the entries whose `getStatus()` is
  // falsy, so the two counts cannot differ.
  //
  // Verified by reading, not by test: removing this call — the mutation was
  // run — passes, because the `--allow-existing` smoke test puts one charge
  // point on the daemon and reaching the cap needs 1001. The predicate and the
  // message it throws are unit-tested in `lib.ts`; what is untested is only
  // that the preflight calls it.
  assertSubscriptionSnapshotFits(preExisting);
  if (preExisting > 0) {
    process.stderr.write(
      `[bench] WARNING: --allow-existing: ${preExisting} pre-existing charge ` +
        `point(s) are on this daemon. Their OCPP traffic is inside every ` +
        `measurement window below; N counts only this run's fleet. They cannot ` +
        `collide with it — this run's charge points are named ` +
        `${BENCH_ID_ROOT}-${runId}-* — and teardown deletes only that fleet. If any of ` +
        `them are ${BENCH_ID_ROOT}-* they are an earlier run's leftovers, and deleting ` +
        `them by hand is what the preflight is asking for.\n`,
    );
  }
  return {
    daemonVersion: health.version ?? "unknown",
    baseline: fleetGauge(samples),
    reconnectsAtStart: reconnectsTotal(samples),
  };
}

/** The hardware block, attributed to whoever it actually describes. `os.*`
 *  and `Bun.version` describe this process, which is the machine under test
 *  only when the daemon is local — see {@link machineReport}. */
export function machineInfo(daemonUrl: string, daemonVersion: string): string {
  const cpus = os.cpus();
  return machineReport({
    daemonUrl,
    cpuModel: cpus[0]?.model ?? "unknown CPU",
    cores: cpus.length,
    memGb: (os.totalmem() / 1024 ** 3).toFixed(1),
    platform: os.platform(),
    arch: os.arch(),
    bunVersion: Bun.version,
    daemonVersion,
  });
}
