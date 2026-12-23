import {
  authorizationKeyToBasicPassword,
  buildOcppBasicAuthorization,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
import { createRedactor, type Redactor } from "@ocpp-cp-simulator/suite/redact";

/** The part of a station's settings that holds credentials. */
export interface SecretSource {
  readonly cpId?: string | null;
  readonly wsUrl?: string;
  readonly basicAuth?: {
    readonly username: string;
    readonly password: string;
  } | null;
  readonly authorizationKey?: string | null;
  readonly extraWsHeaders?: Readonly<Record<string, string>>;
}

/**
 * Header values that are not removed unless the header name says they are a
 * credential: ordinary words that would shred any text they were removed from.
 */
const COMMON_HEADER_VALUES = new Set([
  "true",
  "false",
  "null",
  "none",
  "yes",
  "json",
  "text",
  "utf-8",
  "gzip",
  "close",
  "keep-alive",
]);

/** Header names whose values are credentials, so even a common word goes. */
const SENSITIVE_HEADER = /authorization|cookie|token|secret|key|password|auth/i;

/**
 * The Basic credential in every encoding a station might put on the wire:
 * what core builds (`buildOcppBasicAuthorization`, latin-1 bytes through
 * `btoa`, which throws above U+00FF), and the UTF-8 form other clients send.
 */
function basicForms(user: string, password: string): string[] {
  const pair = `${user}:${password}`;
  const out = [pair, Buffer.from(pair, "utf8").toString("base64")];
  try {
    out.push(
      buildOcppBasicAuthorization({ username: user, password }).slice(
        "Basic ".length,
      ),
    );
  } catch {
    // not representable as latin-1: core would not send it either
  }
  return out;
}

/**
 * The secret values a suite run knows about: what the redactor of
 * `packages/suite` removes from every output (#1165). A CSMS may echo any of
 * them back (an `Authorization` header it received, a rejected key), so they
 * are removed from what it sends too, not only from what the run prints.
 * Profile secrets (#1166) are added here when the profile exists.
 */
export function secretsOf(options: SecretSource): string[] {
  const out: string[] = [];
  const auth = options.basicAuth;
  if (auth) {
    out.push(auth.password, ...basicForms(auth.username, auth.password));
  }
  const key = options.authorizationKey;
  if (key) {
    // The key as given, and the password the station really sends: a 16-20
    // byte key written as hex goes out decoded on 1.6 (see
    // authorizationKeyToBasicPassword) and as given on 2.x; the Basic header
    // is base64 of `cpId:password`.
    const decoded = authorizationKeyToBasicPassword(key);
    out.push(key, decoded);
    if (options.cpId) {
      for (const password of new Set([key, decoded])) {
        out.push(...basicForms(options.cpId, password));
      }
    }
  }
  out.push(...urlSecrets(options.wsUrl ?? ""));
  // Every `--header` value is a secret: a custom name (`X-Custom`) can carry a
  // credential as well as `Authorization` can.
  for (const [name, value] of Object.entries(options.extraWsHeaders ?? {})) {
    if (
      !SENSITIVE_HEADER.test(name) &&
      COMMON_HEADER_VALUES.has(value.trim().toLowerCase())
    ) {
      continue;
    }
    out.push(value);
    // "Bearer abc" / "Basic abc": the credential itself, too.
    const token = value.split(/\s+/).pop();
    if (token) out.push(token);
    // "Basic <base64 of user:password>": what it decodes to, and the parts.
    if (/^Basic\s+/i.test(value) && token) {
      for (const encoding of ["utf8", "latin1"] as const) {
        const decoded = Buffer.from(token, "base64").toString(encoding);
        const colon = decoded.indexOf(":");
        if (colon >= 0) out.push(decoded, decoded.slice(colon + 1));
      }
    }
  }
  return out;
}

/**
 * The userinfo of a URL (`wss://user:password@host`), raw and decoded. It
 * ends at the LAST `@` of the authority: a password may contain `@`.
 */
function urlSecrets(url: string): string[] {
  const scheme = url.indexOf("://");
  if (scheme <= 0 || !/^[a-zA-Z][a-zA-Z0-9+.-]*$/.test(url.slice(0, scheme))) {
    return [];
  }
  const rest = url.slice(scheme + 3);
  const authority = rest.slice(0, rest.search(/[/?#]|$/));
  const at = authority.lastIndexOf("@");
  if (at < 0) return [];
  const userinfo = authority.slice(0, at);
  const out = [userinfo];
  const colon = userinfo.indexOf(":");
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  if (colon >= 0) {
    const rawPassword = userinfo.slice(colon + 1);
    const user = decode(userinfo.slice(0, colon));
    const password = decode(rawPassword);
    out.push(rawPassword, password, ...basicForms(user, password));
    out.push(...basicForms(userinfo.slice(0, colon), rawPassword));
  } else {
    out.push(decode(userinfo));
  }
  return out;
}

/** The station settings of each live station, read when a report is made. */
const registered = new Map<object, () => SecretSource>();

/**
 * Remembers where a station's settings are (called when the service is
 * built), so output written outside `suite run`, such as `scenario_report` as
 * JUnit, is redacted with them. `owner` is the service; `forgetStationSecrets`
 * drops it when the service is cleaned up, and only the secrets of the
 * stations with the report's id are used. The settings are read at the time of
 * the report, so a changed key is covered.
 */
export function noteStationSecrets(
  owner: object,
  source: () => SecretSource,
): void {
  registered.set(owner, source);
}

/** Drops what `noteStationSecrets` kept for this station. */
export function forgetStationSecrets(owner: object): void {
  registered.delete(owner);
}

/** A redactor with the secrets of the stations with this id only. */
export function stationRedactor(cpId: string): Redactor {
  const secrets: string[] = [];
  for (const source of registered.values()) {
    const settings = source();
    if ((settings.cpId ?? "") === cpId) secrets.push(...secretsOf(settings));
  }
  return createRedactor(secrets);
}
