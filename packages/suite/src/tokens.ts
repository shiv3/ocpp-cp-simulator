/**
 * Id tokens of the bundled templates (#1166). A template names the tokens it
 * uses and the role each plays (`csmsExpectations.tokens`: `CERT010` is
 * `valid`, `CERT023-INV` is `invalid`). A real CSMS does not know `CERT010`; a
 * profile that has a token for a role (`id_tokens.valid`) makes the suite
 * replace the template's token by it. A role the profile does not have leaves
 * the template's own token alone.
 */

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The token as it is in the template, to the one the profile has for its role. */
export function tokenReplacements(
  roles: Readonly<Record<string, string>> | undefined,
  idTokens: Readonly<Record<string, string>> | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  if (!roles || !idTokens) return out;
  for (const [token, role] of Object.entries(roles)) {
    const real = Object.hasOwn(idTokens, role) ? idTokens[role] : undefined;
    if (real !== undefined && real !== "" && real !== token) {
      out.set(token, real);
    }
  }
  return out;
}

/**
 * A copy of `value` with every token replaced wherever it stands as a whole
 * token in a string: the string's own value, or inside a description (`CERT010`
 * is not found inside `CERT0101` or `XCERT010`). Keys are not touched.
 */
export function replaceTokens<T>(
  value: T,
  replacements: ReadonlyMap<string, string>,
): T {
  if (replacements.size === 0) return value;
  const alternatives = [...replacements.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  const re = new RegExp(
    `(?<![A-Za-z0-9_-])(?:${alternatives})(?![A-Za-z0-9_-])`,
    "g",
  );
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      return v.replace(re, (m) => replacements.get(m) ?? m);
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, item] of Object.entries(v)) out[k] = walk(item);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}
