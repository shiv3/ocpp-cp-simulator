// scripts/check-station-timers.ts
//
// Timers armed on the clock in packages/core/src/cp/domain and
// packages/core/src/cp/application. A station's timers are state, a named
// deadline held by `StationTimers` (docs/analyses/station-core.md, slice
// `timers`, stage M9), so a station timer is armed with `timers.arm(name, ms)`
// and not with `clock.setTimeout`. Every `<x>.setTimeout(...)` and
// `<x>.setInterval(...)` that is left is listed in EXEMPTIONS with the reason
// it is not (yet) a station timer. This check fails when
//
//   * a file arms more of them than its exemption allows (none, for a file with
//     no exemption), or
//   * an exemption allows more than the file still has (the list only shrinks:
//     delete or lower the entry when you remove a use).
//
//   bun run scripts/check-station-timers.ts          # exit 1 on any violation
//   bun run scripts/check-station-timers.ts --list   # every call found
//
// The global `setTimeout` is `check-direct-time`'s. Tests are not scanned.
// Syntactic, like that check: an alias (`const arm = clock.setTimeout`) is not
// seen.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const REPO_ROOT = join(fileURLToPath(import.meta.url), "..", "..");

export const SCANNED_DIRS = [
  "packages/core/src/cp/domain",
  "packages/core/src/cp/application",
] as const;

export type CallKind = "setTimeout" | "setInterval";

export interface Call {
  readonly kind: CallKind;
  readonly line: number;
}

export interface Exemption {
  readonly file: string;
  /** How many calls the file may still make (`setTimeout` and `setInterval`
   *  together). */
  readonly count: number;
  readonly reason: string;
}

const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);

export function scanSource(fileName: string, text: string): Call[] {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const calls: Call[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        (callee.name.text === "setTimeout" ||
          callee.name.text === "setInterval") &&
        !(
          ts.isIdentifier(callee.expression) &&
          GLOBAL_OBJECTS.has(callee.expression.text)
        )
      ) {
        calls.push({
          kind: callee.name.text,
          line:
            source.getLineAndCharacterOfPosition(node.getStart(source)).line +
            1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

const RUN = "a run of a scenario, behavior or tool, not a timer of the station";
const KIND = (kind: string) =>
  `station timer, moves to StationTimers (${kind})`;

/**
 * The calls that stay, and why. Nothing here may grow; when a timer moves to
 * `StationTimers`, lower or delete its entry (the check fails on a stale one).
 */
export const EXEMPTIONS: readonly Exemption[] = [
  {
    file: "packages/core/src/cp/domain/services/StationTimers.ts",
    count: 1,
    reason: "the owner: arms the clock for each deadline",
  },
  {
    file: "packages/core/src/cp/application/engine/behaviorContext.ts",
    count: 2,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/engine/behaviorLifecycle.ts",
    count: 1,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/scenario/ScenarioExecutor.ts",
    count: 1,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/scenario/ScenarioRuntime.ts",
    count: 2,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/scenario/WaitControl.ts",
    count: 1,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/scenario/stateWaits.ts",
    count: 2,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/scenario/waits.ts",
    count: 3,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/services/AutoTrafficRunner.ts",
    count: 4,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/services/OperationalTimelineProjector.ts",
    count: 2,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/application/verification/wireQuiet.ts",
    count: 2,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/domain/charge-point/AuthorizationFlow.ts",
    count: 1,
    reason: KIND("authorization wait"),
  },
  {
    file: "packages/core/src/cp/domain/charge-point/BootLifecycle.ts",
    count: 1,
    reason: KIND("boot retry"),
  },
  {
    file: "packages/core/src/cp/domain/charge-point/ClockAlignedMeterScheduler.ts",
    count: 1,
    reason: KIND("meter sampling"),
  },
  {
    file: "packages/core/src/cp/domain/charge-point/ConnectionTimeouts.ts",
    count: 1,
    reason: KIND("connection timeouts"),
  },
  {
    file: "packages/core/src/cp/domain/charge-point/ConnectorStatusControl.ts",
    count: 1,
    reason: KIND("held status"),
  },
  {
    file: "packages/core/src/cp/domain/charge-point/IdentityRename.ts",
    count: 2,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/domain/charge-point/MeterSampling.ts",
    count: 2,
    reason: KIND("meter sampling"),
  },
  {
    file: "packages/core/src/cp/domain/charge-point/PowerLossController.ts",
    count: 1,
    reason: KIND("power restore"),
  },
  {
    file: "packages/core/src/cp/domain/charge-point/VehicleBehaviorDriver.ts",
    count: 2,
    reason: RUN,
  },
  {
    file: "packages/core/src/cp/domain/connector/ConnectorEnergy.ts",
    count: 1,
    reason: KIND("meter sampling"),
  },
  {
    file: "packages/core/src/cp/domain/connector/MeterValueScheduler.ts",
    count: 2,
    reason: KIND("meter sampling"),
  },
  {
    file: "packages/core/src/cp/domain/reservation/Reservation.ts",
    count: 2,
    reason: KIND("reservation expiry"),
  },
  {
    file: "packages/core/src/cp/domain/security/get15118EVCertificate.ts",
    count: 1,
    reason: RUN,
  },
];

export interface Finding {
  readonly file: string;
  readonly lines: readonly number[];
  readonly allowed: number;
}

export interface Report {
  readonly violations: Finding[];
  readonly stale: Array<{ exemption: Exemption; found: number }>;
}

export function evaluate(
  callsByFile: ReadonlyMap<string, readonly Call[]>,
  exemptions: readonly Exemption[] = EXEMPTIONS,
): Report {
  const allowed = new Map<string, number>();
  for (const e of exemptions) {
    allowed.set(e.file, (allowed.get(e.file) ?? 0) + e.count);
  }
  const violations: Finding[] = [];
  for (const [file, calls] of callsByFile) {
    const limit = allowed.get(file) ?? 0;
    if (calls.length > limit) {
      violations.push({
        file,
        lines: calls.map((c) => c.line),
        allowed: limit,
      });
    }
  }
  const stale: Report["stale"] = [];
  for (const e of exemptions) {
    const found = callsByFile.get(e.file)?.length ?? 0;
    if (found < (allowed.get(e.file) ?? 0)) stale.push({ exemption: e, found });
  }
  return { violations, stale };
}

function isTestFile(path: string): boolean {
  return (
    path.includes(`${sep}__tests__${sep}`) ||
    /\.(bun\.)?test\.tsx?$/.test(path) ||
    path.endsWith(".d.ts")
  );
}

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listSources(full));
    else if (/\.tsx?$/.test(name) && !isTestFile(full)) out.push(full);
  }
  return out.sort();
}

export function scanTree(root: string = REPO_ROOT): Map<string, Call[]> {
  const result = new Map<string, Call[]>();
  for (const dir of SCANNED_DIRS) {
    for (const file of listSources(join(root, dir))) {
      const rel = relative(root, file).split(sep).join("/");
      const calls = scanSource(rel, readFileSync(file, "utf8"));
      if (calls.length > 0) result.set(rel, calls);
    }
  }
  return result;
}

export function formatReport(report: Report): string {
  const lines: string[] = [];
  for (const v of report.violations) {
    lines.push(
      `${v.file}: ${v.lines.length} clock timer(s) armed directly (allowed ${v.allowed}) at line ${v.lines.join(", ")}`,
    );
  }
  for (const s of report.stale) {
    lines.push(
      `${s.exemption.file}: exemption allows ${s.exemption.count} but ${s.found} remain; lower or delete it in scripts/check-station-timers.ts`,
    );
  }
  return lines.join("\n");
}

function main(argv: string[]): number {
  const found = scanTree();
  if (argv.includes("--list")) {
    for (const [file, calls] of found) {
      for (const call of calls)
        console.log(`${file}:${call.line} ${call.kind}`);
    }
    return 0;
  }
  const report = evaluate(found);
  if (report.violations.length === 0 && report.stale.length === 0) {
    let total = 0;
    for (const calls of found.values()) total += calls.length;
    console.log(
      `station timers OK: ${total} clock timer call(s) left in ${found.size} file(s)`,
    );
    return 0;
  }
  console.error(formatReport(report));
  console.error(
    "\nA station's timer is a named deadline: arm it with StationTimers (domain/services/StationTimers.ts).",
  );
  return 1;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
