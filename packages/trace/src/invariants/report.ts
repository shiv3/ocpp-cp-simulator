import {
  INVARIANT_IDS,
  type InvariantId,
  type InvariantSummary,
  type Violation,
} from "./types";

/** Collects violations and per-invariant counts while the checks run. */
export class Report {
  readonly violations: Violation[] = [];
  readonly summary: Record<InvariantId, InvariantSummary>;

  constructor() {
    this.summary = Object.fromEntries(
      INVARIANT_IDS.map((id) => [
        id,
        { checked: 0, violations: 0, notEvaluated: 0 },
      ]),
    ) as Record<InvariantId, InvariantSummary>;
  }

  checked(id: InvariantId, n = 1): void {
    this.summary[id].checked += n;
  }

  skipped(id: InvariantId, n = 1): void {
    this.summary[id].notEvaluated += n;
  }

  add(v: Violation): void {
    this.violations.push(v);
    this.summary[v.invariant].violations++;
  }
}

/** Rounds for messages: at most 3 decimals, no trailing zeros. */
export function fmt(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}
