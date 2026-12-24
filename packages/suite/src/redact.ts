/**
 * Redaction of everything the suite prints (#1165).
 *
 * A `Redactor` removes known secret values and a few generic shapes from a
 * string. It is applied to the free-text values of a result (`redactResult`)
 * before a renderer writes the terminal output, the JSON object, the JUnit XML
 * or the HTML page, never to the finished text, and to the station's log
 * lines. Frames of the run transcript arrive already
 * redacted by key name by the simulator; what only the caller knows (the Basic
 * Auth password, the AuthorizationKey, header values, profile secrets) is
 * passed in as `secrets`, and a CSMS that echoes one back is covered too.
 */

import type { RunResult } from "./driver";
import type { SuiteResult, TemplateResult } from "./runSuite";

export const REDACTED = "[redacted]";

/**
 * Policy for short secrets. A secret of this many characters or more is
 * removed wherever it occurs in a free-text value. A shorter one (a password
 * like `0` or `abc`) would also match inside words and numbers and shred the
 * text, so it is removed only where it stands as a whole token: not touching
 * a letter, digit or underscore on either side. A very short secret cannot be
 * hidden inside a longer word; that is the limit of value-based redaction.
 * The structure of the output never depends on this: redaction only ever
 * touches the free-text values of a result (see `redactResult`), never an
 * outcome, id, key, count or markup.
 */
export const WHOLE_TOKEN_BELOW = 4;

export type Redactor = (text: string) => string;

/**
 * Removes the credentials of URLs (`wss://user:password@host`, and secret-
 * looking query parameters) and `Authorization` header values from text that
 * is about to be printed. Connection errors echo the URL they used.
 */
export function scrubUrlCredentials(text: string): string {
  return scrubUserinfo(text)
    .replace(
      /([?&;](?:token|access_token|id_token|auth|authorization|key|apikey|api_key|password|pass|secret|client_secret|sig|signature|jwt)=)[^&\s"'<>]*/gi,
      `$1${REDACTED}`,
    )
    .replace(
      /(authorization(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)(?:[A-Za-z][A-Za-z0-9!#$%&*+.^_`|~-]*\s+(?=[^\s"',;\\<]))?[^\s"',;\\<]+/gi,
      `$1${REDACTED}`,
    );
}

const SCHEME_CHAR = /[A-Za-z0-9+.-]/;
/** Ends the authority of a URL inside running text. */
const AUTHORITY_END = new Set([
  "/",
  "?",
  "#",
  '"',
  "'",
  "<",
  ">",
  "\\",
  " ",
  "\t",
  "\n",
  "\r",
]);

/**
 * Replaces the userinfo of every `scheme://userinfo@host` in the text. The
 * userinfo ends at the LAST `@` of the authority (a password may contain `@`),
 * and the authority ends at the first `/`, `?`, `#`, quote, bracket or
 * whitespace. One forward pass, each character looked at a bounded number of
 * times, so CSMS text of any size costs time linear in its length (a regex
 * that scans back for the scheme is quadratic on a long run of letters).
 */
function scrubUserinfo(text: string): string {
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf("://", from);
    if (at < 0) break;
    const start = at + 3;
    from = start;
    if (at === 0 || !SCHEME_CHAR.test(text[at - 1])) continue;
    let end = start;
    let lastAt = -1;
    while (end < text.length && !AUTHORITY_END.has(text[end])) {
      if (text[end] === "@") lastAt = end;
      end++;
    }
    from = end;
    if (lastAt < 0) continue;
    out += text.slice(copied, start) + REDACTED;
    copied = lastAt;
  }
  return copied === 0 && out === "" ? text : out + text.slice(copied);
}

/** The forms a secret can take once it has been quoted, escaped or encoded. */
function variantsOf(secret: string): string[] {
  const xml = secret
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  const json = JSON.stringify(secret).slice(1, -1);
  const percent = encodeURIComponent(secret);
  const base64 = Buffer.from(secret, "utf8").toString("base64");
  const base64url = base64.replace(/\+/g, "-").replace(/\//g, "_");
  const forms = new Set<string>([
    secret,
    json,
    xml,
    percent,
    // Percent-encoding with lower-case hex digits, and form encoding.
    percent.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
    percent.replace(/%20/g, "+"),
    base64,
    base64.replace(/=+$/, ""),
    base64url,
    base64url.replace(/=+$/, ""),
  ]);
  return [...forms].filter((f) => f.length > 0);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A redactor for these secret values (short ones by `WHOLE_TOKEN_BELOW`). The generic URL and `Authorization` scrub always applies.
 */
export function createRedactor(
  secrets: Iterable<string | null | undefined> = [],
): Redactor {
  const long = new Set<string>();
  const short = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.trim().length === 0) continue;
    for (const form of variantsOf(secret)) {
      (form.length < WHOLE_TOKEN_BELOW ? short : long).add(form);
    }
  }
  // Longest first, so a secret that contains another is removed whole.
  const ordered = [...long].sort((a, b) => b.length - a.length);
  const shortRe =
    short.size === 0
      ? undefined
      : new RegExp(
          `(?<![A-Za-z0-9_])(?:${[...short]
            .sort((a, b) => b.length - a.length)
            .map(escapeRegExp)
            .join("|")})(?![A-Za-z0-9_])`,
          "g",
        );
  return (text: string): string => {
    let out = scrubUrlCredentials(text);
    for (const needle of ordered) {
      if (out.includes(needle)) out = out.split(needle).join(REDACTED);
    }
    return shortRe ? out.replace(shortRe, REDACTED) : out;
  };
}

/** A copy of `value` with the redactor applied to every string in it. */
export function redactDeep<T>(value: T, redact: Redactor): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) {
    return value.map((item: unknown) => redactDeep(item, redact)) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[redact(key)] = redactDeep(item, redact);
    }
    return out as T;
  }
  return value;
}

const optional = (
  value: string | undefined,
  redact: Redactor,
): string | undefined => (value === undefined ? undefined : redact(value));

function redactRun(run: RunResult, redact: Redactor): RunResult {
  return {
    ...run,
    assertions: run.assertions.map((a) => ({
      ...a,
      description: redact(a.description),
      ...(a.detail === undefined ? {} : { detail: redact(a.detail) }),
    })),
    transcript: run.transcript.map((f) => ({
      ...f,
      uniqueId: redact(f.uniqueId),
      ...(f.action === undefined ? {} : { action: redact(f.action) }),
      ...(f.payload === undefined
        ? {}
        : { payload: redactDeep(f.payload, redact) }),
      ...(f.errorCode === undefined ? {} : { errorCode: redact(f.errorCode) }),
      ...(f.errorDescription === undefined
        ? {}
        : { errorDescription: redact(f.errorDescription) }),
    })),
    errors: run.errors.map(redact),
    ...(run.connectionLoss
      ? {
          connectionLoss: {
            ...run.connectionLoss,
            reason: redact(run.connectionLoss.reason),
          },
        }
      : {}),
  };
}

function redactNote<T extends { reason: string; link?: string }>(
  note: T,
  redact: Redactor,
): T {
  return {
    ...note,
    reason: redact(note.reason),
    ...(note.link === undefined ? {} : { link: redact(note.link) }),
  };
}

/** One template result with the redactor applied to its free text only. */
export function redactTemplateResult(
  result: TemplateResult,
  redact: Redactor,
): TemplateResult {
  const reason = optional(result.reason, redact);
  return {
    ...result,
    ...(reason === undefined ? {} : { reason }),
    ...(result.deviation === undefined
      ? {}
      : { deviation: redactNote(result.deviation, redact) }),
    ...(result.run ? { run: redactRun(result.run, redact) } : {}),
  };
}

/**
 * A copy of the result with the redactor applied to its free-text values: the
 * CSMS text, reasons, assertion descriptions and details, run errors and the
 * strings of the transcript. Outcomes, verdicts, ids, keys, counts, sequence
 * numbers and timestamps are left alone, so the run is counted and the exit
 * code decided on the real data, and a short or odd secret can never turn a
 * `FAIL` into a `[redacted]` or break the markup a renderer builds. Renderers
 * call this first and escape afterwards.
 */
export function redactResult(
  result: SuiteResult,
  redact: Redactor,
): SuiteResult {
  const setupError = optional(result.setupError, redact);
  return {
    ...result,
    csms: redact(result.csms),
    results: result.results.map((r) => redactTemplateResult(r, redact)),
    ...(result.staleDeviations === undefined
      ? {}
      : {
          staleDeviations: result.staleDeviations.map((d) =>
            redactNote(d, redact),
          ),
        }),
    ...(setupError === undefined ? {} : { setupError }),
  };
}

/** The redactor used when none is given: the generic scrub only. */
export const defaultRedactor: Redactor = createRedactor();
