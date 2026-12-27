// Compares two records of runCase.ts.

export interface Difference {
  readonly index: number;
  readonly a: string | undefined;
  readonly b: string | undefined;
}

/** The first entry that is not the same text, or `null`. */
export function firstDifference(
  a: readonly string[],
  b: readonly string[],
): Difference | null {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return { index: i, a: a[i], b: b[i] };
  }
  return null;
}
