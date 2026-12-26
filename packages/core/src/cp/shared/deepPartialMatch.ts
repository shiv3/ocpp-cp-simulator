import { isMatcher, matcherProblem, matchCase, MISSING } from "./valueMatch";

export interface PartialMatchOptions {
  /**
   * Schema 1.14, `payload_match` only: a value of `subset` that is a matcher
   * (`{ "$match": { ... } }`, the operators of a `switch` case) matches by its
   * operators instead of by equality; an absent key is the missing value. A
   * malformed matcher throws a `MatcherError`.
   */
  readonly matchers?: boolean;
}

/**
 * Deep partial match shared by assertion `payload_match` checks and the
 * #240 payload-conditioned csmsCallTrigger wait: every key in `subset` must
 * be present in `actual` with a deep-equal value. Objects are matched as a
 * subset (extra keys in `actual` are ignored); arrays are compared
 * element-by-element and must be the same length — an author pinning an
 * array generally means the whole array, not just a prefix.
 */
export function deepPartialMatch(
  subset: unknown,
  actual: unknown,
  options: PartialMatchOptions = {},
): boolean {
  if (options.matchers && isMatcher(subset)) {
    return matchCase(actual === undefined ? MISSING : actual, subset);
  }
  if (subset === actual) return true;
  if (
    typeof subset !== "object" ||
    subset === null ||
    typeof actual !== "object" ||
    actual === null
  ) {
    return false;
  }
  if (Array.isArray(subset)) {
    if (!Array.isArray(actual) || subset.length !== actual.length) {
      return false;
    }
    return subset.every((item, i) =>
      deepPartialMatch(item, actual[i], options),
    );
  }
  if (Array.isArray(actual)) return false;
  const subsetObj = subset as Record<string, unknown>;
  const actualObj = actual as Record<string, unknown>;
  return Object.keys(subsetObj).every((key) =>
    deepPartialMatch(subsetObj[key], actualObj[key], options),
  );
}

/**
 * Why a subset cannot be evaluated with `matchers: true`: the first matcher in
 * it that names an operator nobody knows or gives one an argument of the wrong
 * type, with its path. Null when every matcher in it can be evaluated.
 */
export function partialMatchProblem(subset: unknown, path = ""): string | null {
  if (isMatcher(subset)) {
    const problem = matcherProblem(subset);
    return problem
      ? `${path === "" ? "match" : path}: ${problem.message}`
      : null;
  }
  if (typeof subset !== "object" || subset === null) return null;
  const entries = Array.isArray(subset)
    ? subset.map((item, i) => [`${path}[${i}]`, item] as const)
    : Object.entries(subset).map(
        ([key, item]) => [path === "" ? key : `${path}.${key}`, item] as const,
      );
  for (const [where, item] of entries) {
    const problem = partialMatchProblem(item, where);
    if (problem) return problem;
  }
  return null;
}

/** Where {@link deepPartialMatch} fails first: the path and what differs. */
export interface PartialMismatch {
  /** Dotted path from the payload root, `[i]` for array items; "" for the root. */
  readonly path: string;
  /** `missing`: the key is absent; `length`: arrays of different lengths;
   *  `value`: a different value or type; `matcher`: a `$match` that does not
   *  hold (with {@link PartialMatchOptions.matchers}). */
  readonly kind: "missing" | "length" | "value" | "matcher";
  readonly expected: unknown;
  readonly actual: unknown;
}

/**
 * The first place where `actual` does not match `subset` under the rules of
 * {@link deepPartialMatch}, in key order, or undefined when it matches. Same
 * rules, so `firstPartialMismatch(s, a) === undefined` exactly when
 * `deepPartialMatch(s, a)`; it exists to name the field in a failure.
 */
export function firstPartialMismatch(
  subset: unknown,
  actual: unknown,
  path = "",
  options: PartialMatchOptions = {},
): PartialMismatch | undefined {
  if (options.matchers && isMatcher(subset)) {
    return matchCase(actual === undefined ? MISSING : actual, subset)
      ? undefined
      : { path, kind: "matcher", expected: subset, actual };
  }
  if (subset === actual) return undefined;
  if (
    typeof subset !== "object" ||
    subset === null ||
    typeof actual !== "object" ||
    actual === null
  ) {
    return {
      path,
      kind: actual === undefined ? "missing" : "value",
      expected: subset,
      actual,
    };
  }
  if (Array.isArray(subset)) {
    if (!Array.isArray(actual)) {
      return { path, kind: "value", expected: subset, actual };
    }
    if (subset.length !== actual.length) {
      return { path, kind: "length", expected: subset, actual };
    }
    for (let i = 0; i < subset.length; i++) {
      const m = firstPartialMismatch(
        subset[i],
        actual[i],
        `${path}[${i}]`,
        options,
      );
      if (m) return m;
    }
    return undefined;
  }
  if (Array.isArray(actual)) {
    return { path, kind: "value", expected: subset, actual };
  }
  const subsetObj = subset as Record<string, unknown>;
  const actualObj = actual as Record<string, unknown>;
  for (const key of Object.keys(subsetObj)) {
    const m = firstPartialMismatch(
      subsetObj[key],
      actualObj[key],
      path === "" ? key : `${path}.${key}`,
      options,
    );
    if (m) return m;
  }
  return undefined;
}
