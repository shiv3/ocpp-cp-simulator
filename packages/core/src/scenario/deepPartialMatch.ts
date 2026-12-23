/**
 * Deep partial match shared by assertion `payload_match` checks and the
 * #240 payload-conditioned csmsCallTrigger wait: every key in `subset` must
 * be present in `actual` with a deep-equal value. Objects are matched as a
 * subset (extra keys in `actual` are ignored); arrays are compared
 * element-by-element and must be the same length — an author pinning an
 * array generally means the whole array, not just a prefix.
 */
export function deepPartialMatch(subset: unknown, actual: unknown): boolean {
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
    return subset.every((item, i) => deepPartialMatch(item, actual[i]));
  }
  if (Array.isArray(actual)) return false;
  const subsetObj = subset as Record<string, unknown>;
  const actualObj = actual as Record<string, unknown>;
  return Object.keys(subsetObj).every((key) =>
    deepPartialMatch(subsetObj[key], actualObj[key]),
  );
}

/** Where {@link deepPartialMatch} fails first: the path and what differs. */
export interface PartialMismatch {
  /** Dotted path from the payload root, `[i]` for array items; "" for the root. */
  readonly path: string;
  /** `missing`: the key is absent; `length`: arrays of different lengths;
   *  `value`: a different value or type. */
  readonly kind: "missing" | "length" | "value";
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
): PartialMismatch | undefined {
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
      const m = firstPartialMismatch(subset[i], actual[i], `${path}[${i}]`);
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
    );
    if (m) return m;
  }
  return undefined;
}
