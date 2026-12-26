/**
 * Pairs the CALLs the live CSMS sends with the CSMS CALLs of the recording.
 *
 * Policy: by action, in order. A live CALL takes the first recorded CALL of
 * the same action that no earlier live CALL took. It is "out of order" when
 * a recorded CALL of another action that precedes it in the recording has not
 * been taken yet. A live CALL with no recorded CALL left for its action is
 * "extra".
 */
import type { RecordedCsmsCall } from "./types";

export type MatchResult =
  | {
      readonly kind: "matched";
      readonly recorded: RecordedCsmsCall;
      readonly outOfOrder: boolean;
    }
  | { readonly kind: "extra" };

export class CsmsCallMatcher {
  private readonly taken = new Set<number>();

  constructor(private readonly recorded: readonly RecordedCsmsCall[]) {}

  match(action: string): MatchResult {
    const hit = this.recorded.find(
      (c) => c.action === action && !this.taken.has(c.index),
    );
    if (!hit) return { kind: "extra" };
    const firstFree = this.recorded.find((c) => !this.taken.has(c.index));
    this.taken.add(hit.index);
    return {
      kind: "matched",
      recorded: hit,
      outOfOrder: firstFree !== undefined && firstFree.index < hit.index,
    };
  }

  /** Recorded CALLs no live CALL has taken. */
  missing(): RecordedCsmsCall[] {
    return this.recorded.filter((c) => !this.taken.has(c.index));
  }
}
