import { SENSITIVE_KEY_NAMES } from "./sensitiveKeyNames";

/**
 * A key name with at most one `-` or `_` between two letters. Longer runs are
 * left to {@link NOT_PLAIN}, so nothing here repeats without a bound.
 */
const NAME = new RegExp(
  [...SENSITIVE_KEY_NAMES]
    .map((name) => name.split("").join("[-_]?"))
    .join("|"),
  "i",
);

/**
 * What can hide a name from {@link NAME}: a backslash (`"p\u0061ssword"` is
 * `password` once parsed), a letter outside ASCII that becomes an ASCII one in
 * lower case (the Kelvin sign), and a run of separators.
 */
const NOT_PLAIN = /[\\\u0080-\uffff]|[-_]{2}/;

/**
 * Whether the passes of `redactSensitiveText` that go by a name could change
 * `text`. `false` is certain: each of them needs one of the key names, or an
 * object under `vpn`. `true` says nothing, the passes decide.
 */
export function mayHoldNamedSecret(text: string): boolean {
  return text.includes("vpn") || NAME.test(text) || NOT_PLAIN.test(text);
}
