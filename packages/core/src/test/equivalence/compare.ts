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

/** How far two records may be apart that were made on timers that fire late. */
export interface Tolerance {
  /** Of an instant, in ms. */
  readonly ms: number;
  /** Of any other quantity, in its own unit or as a share of it: the larger. */
  readonly amount: number;
  readonly share: number;
}

const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const INSTANT = /\d{4}-\d\d-\d\dT[\d:.]+Z|(?<![\w.-])1\d{12}(?![\w.])/g;
const NUMBER = /(?<![\w.])-?\d+(\.\d+)?(e-?\d+)?(?!\w)/g;

/** An entry as its text without any quantity, and the quantities. */
interface Reading {
  readonly text: string;
  readonly shape: string;
  readonly instants: readonly number[];
  readonly amounts: readonly number[];
}

function readingOf(text: string): Reading {
  const space = text.indexOf(" ");
  const instants = [Number(text.slice(0, space))];
  const amounts: number[] = [];
  const shape = text
    .slice(space)
    .replace(UUID, "<id>")
    .replace(INSTANT, (s) => {
      instants.push(/^\d+$/.test(s) ? Number(s) : Date.parse(s));
      return "<instant>";
    })
    .replace(NUMBER, (s) => {
      amounts.push(Number(s));
      return "<n>";
    });
  return { text, shape, instants, amounts };
}

/**
 * {@link firstDifference} for timers that fire late: the same entries, each
 * kind of them in the same order, with every quantity within `tolerance`. The
 * order of two different entries is not compared, nor the message ids, which
 * are drawn in that order.
 */
export function firstDifferenceBeyond(
  tolerance: Tolerance,
  a: readonly string[],
  b: readonly string[],
): Difference | null {
  const left = new Map<string, Reading[]>();
  for (const reading of b.map(readingOf)) {
    const same = left.get(reading.shape);
    if (same) same.push(reading);
    else left.set(reading.shape, [reading]);
  }
  const near = (
    x: readonly number[],
    y: readonly number[],
    by: number,
    share = 0,
  ) =>
    x.every((v, i) => Math.abs(v - y[i]) <= Math.max(by, share * Math.abs(v)));
  for (const [index, text] of a.entries()) {
    const x = readingOf(text);
    const y = left.get(x.shape)?.shift();
    if (
      !y ||
      !near(x.instants, y.instants, tolerance.ms) ||
      !near(x.amounts, y.amounts, tolerance.amount, tolerance.share)
    ) {
      return { index, a: text, b: y?.text };
    }
  }
  const extra = [...left.values()].flat()[0];
  return extra ? { index: a.length, a: undefined, b: extra.text } : null;
}
