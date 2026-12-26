import { REDACTED_VALUE } from "./sensitiveKeyNames";

/**
 * Runs `redact` (the object-aware text pass) on text that may be cut off at
 * its end, a truncated frame or a log line cut for length: a string value
 * that runs to the end of the input is a value, and the objects and arrays
 * still open are closed for the pass, so
 * `{"key":"AuthorizationKey","value":"SECRET` reads as `"[redacted]"` and not
 * as the start of a secret in clear. What the pass added is taken off again.
 * Text that is not cut off goes through `redact` as it is.
 */
export function redactCutText(
  text: string,
  redact: (text: string) => string,
): string {
  const open: string[] = [];
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      // A raw newline ends no JSON string: the text is not one frame cut off.
      if (char === "\n") return redact(text);
      if (char === "\\") index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "{") {
      open.push("}");
    } else if (char === "[") {
      open.push("]");
    } else if (char === "}" || char === "]") {
      if (open[open.length - 1] === char) open.pop();
    }
  }
  if (open.length === 0) return redact(text);

  // An odd run of backslashes at the end escapes the quote added below.
  let backslashes = 0;
  while (text[text.length - 1 - backslashes] === "\\") backslashes += 1;
  const pad = inString && backslashes % 2 === 1 ? "x" : "";
  const quote = inString ? '"' : "";
  const closers = open.reverse().join("");
  const completed = text + pad + quote + closers;
  const redacted = redact(completed);
  if (redacted === completed) return text;
  let out = redacted.endsWith(closers)
    ? redacted.slice(0, redacted.length - closers.length)
    : redacted;
  // A quote that was added stays only as the end of a placeholder.
  if (quote !== "" && !out.endsWith(`${REDACTED_VALUE}"`)) {
    out = out.slice(0, out.length - quote.length - pad.length);
  }
  return out;
}
