import { authorizationKeyToBasicPassword } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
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

/** Header names whose values are credentials. */
const SENSITIVE_HEADER = /authorization|cookie|token|secret|key|password|auth/i;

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
    out.push(
      auth.password,
      `${auth.username}:${auth.password}`,
      Buffer.from(`${auth.username}:${auth.password}`).toString("base64"),
    );
  }
  const key = options.authorizationKey;
  if (key) {
    // The key as given, and the password the station really sends: a 16-20
    // byte key written as hex goes out decoded (see
    // authorizationKeyToBasicPassword), and its Basic header is base64 of
    // `cpId:password`.
    const password = authorizationKeyToBasicPassword(key);
    out.push(key, password);
    if (options.cpId) {
      out.push(
        `${options.cpId}:${password}`,
        Buffer.from(`${options.cpId}:${password}`).toString("base64"),
      );
    }
  }
  out.push(...urlSecrets(options.wsUrl ?? ""));
  for (const [name, value] of Object.entries(options.extraWsHeaders ?? {})) {
    if (!SENSITIVE_HEADER.test(name)) continue;
    out.push(value);
    // "Bearer abc" / "Basic abc": the credential itself, too.
    const token = value.split(/\s+/).pop();
    if (token) out.push(token);
    // "Basic <base64 of user:password>": what it decodes to, and the parts.
    if (/^Basic\s+/i.test(value) && token) {
      const decoded = Buffer.from(token, "base64").toString("utf8");
      if (decoded.includes(":")) {
        const colon = decoded.indexOf(":");
        out.push(decoded, decoded.slice(colon + 1));
      }
    }
  }
  return out;
}

/** The userinfo of a URL (`wss://user:password@host`), raw and decoded. */
function urlSecrets(url: string): string[] {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#@]*)@/.exec(url);
  if (!match) return [];
  const userinfo = match[1];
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
    out.push(rawPassword, password, `${user}:${password}`);
    out.push(Buffer.from(`${user}:${password}`).toString("base64"));
  } else {
    out.push(decode(userinfo));
  }
  return out;
}

const registered = new Set<string>();

/**
 * Remembers the secrets of a station this process runs (called when the
 * service is built), so output that is written outside `suite run`, such as
 * `scenario_report` as JUnit, is redacted with them too. A daemon keeps the
 * secrets of every station it has hosted; redacting more is the safe side.
 */
export function noteStationSecrets(source: SecretSource): void {
  for (const secret of secretsOf(source)) registered.add(secret);
}

/** A redactor with the secrets of every station of this process. */
export function stationRedactor(): Redactor {
  return createRedactor(registered);
}
