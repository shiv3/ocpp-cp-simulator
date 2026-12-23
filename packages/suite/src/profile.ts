import { parseDocument } from "yaml";
import type { TemplateInfo } from "./driver";
import type { Prerequisite } from "./runSuite";

/**
 * The run profile of `suite run --profile <file>` (#1166): what belongs to the
 * CSMS under test and not to a template. YAML or JSON.
 */
export interface Profile {
  readonly station?: {
    readonly vendor?: string;
    readonly model?: string;
    readonly serial?: string;
  };
  /** Free-form names (`valid`, `invalid`, ...) to id tokens. */
  readonly id_tokens?: Readonly<Record<string, string>>;
  readonly connector_id?: number;
  readonly evse_id?: number;
  /** Seconds a template may take (the cap per template). */
  readonly default_timeout?: number;
  /** Seconds a hook may take. */
  readonly hooks_timeout?: number;
  /** Free-form hook names to shell commands; `default` serves every name without its own. */
  readonly hooks?: Readonly<Record<string, string>>;
  /** Where the CSMS may upload diagnostics: fills `<uploadUrl>` in a call example. */
  readonly upload_url?: string;
  /** Where the CSMS may fetch firmware: fills `<firmwareUrl>`. */
  readonly firmware_url?: string;
  /** The known-deviations ledger, a path relative to the profile file; `--deviations` wins. */
  readonly deviations?: string;
  /** true: a listed template that now passes exits 1 (`--fail-on-stale-deviation`). */
  readonly fail_on_stale_deviation?: boolean;
}

/**
 * The hook names the bundled templates use (docs: scenario-templates.md, "Hook
 * names"). A profile may name others; they get a warning, because no bundled
 * template will ever call them.
 */
export const HOOK_NAMES: readonly string[] = [
  "remote_start",
  "remote_stop",
  "reset_soft",
  "reset_hard",
  "reset_on_idle",
  "reset_immediate",
  "get_configuration",
  "change_configuration",
  "get_variables",
  "set_variables",
  "trigger_status_notification",
  "trigger_message",
  "unlock_connector",
  "clear_cache",
  "reserve_now",
  "cancel_reservation",
  "send_local_list",
  "send_local_list_full",
  "send_local_list_differential",
  "get_local_list_version",
  "update_firmware",
  "get_diagnostics",
  "set_charging_profile",
  "clear_charging_profile",
  "get_composite_schedule",
  // CSMS-initiated calls of the OCPP 2.0.1 Part 6 CSMS test cases; each has a
  // payload contract in hookContracts.ts.
  "set_display_message",
  "change_availability",
  "get_charging_profiles",
  "customer_information",
  "get_display_messages",
  "install_certificate",
  "get_transaction_status",
  "get_monitoring_report",
  "publish_firmware",
  "get_log",
  "unpublish_firmware",
  "set_network_profile",
  "reset_evse",
  "get_base_report",
  "set_variable_monitoring",
  "set_monitoring_level",
  "get_installed_certificates",
  "delete_certificate",
  "clear_variable_monitoring",
  "clear_display_message",
  "set_monitoring_base",
  "get_report",
  "data_transfer",
];

export const DEFAULT_HOOKS_TIMEOUT_SECONDS = 30;

/** The biggest profile read: parsing and the duplicate-key check grow with the file. */
export const MAX_PROFILE_BYTES = 1024 * 1024;
/** The most hooks, and the most id tokens, a profile may hold. */
export const MAX_PROFILE_ENTRIES = 100;
/** The longest timeout in seconds: what `setTimeout` can carry (2^31 - 1 ms). */
export const MAX_TIMEOUT_SECONDS = 2_147_483;

export type ProfileParse =
  | {
      readonly ok: true;
      readonly profile: Profile;
      readonly warnings: readonly string[];
    }
  | { readonly ok: false; readonly errors: readonly string[] };

const TOP_KEYS: ReadonlySet<string> = new Set([
  "station",
  "id_tokens",
  "connector_id",
  "evse_id",
  "default_timeout",
  "hooks_timeout",
  "hooks",
  "upload_url",
  "firmware_url",
  "deviations",
  "fail_on_stale_deviation",
]);
const STATION_KEYS: ReadonlySet<string> = new Set([
  "vendor",
  "model",
  "serial",
]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Reads and checks a profile. Every problem names the key (a dotted path) and
 * what is wrong with it, never the value: a profile holds tokens and
 * commands. A YAML syntax error names the line only.
 */
export function parseProfile(text: string): ProfileParse {
  if (new TextEncoder().encode(text).length > MAX_PROFILE_BYTES) {
    return {
      ok: false,
      errors: ["the profile is larger than 1 MiB, which is not read"],
    };
  }
  const doc = parseDocument(text, { uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length > 0) {
    const e = doc.errors[0];
    const at = e.pos?.[0];
    const line =
      at === undefined ? undefined : text.slice(0, at).split("\n").length;
    return {
      ok: false,
      errors: [
        `the profile is not valid YAML or JSON (${e.code}${line === undefined ? "" : `, line ${line}`})`,
      ],
    };
  }
  let root: unknown;
  try {
    root = doc.toJS();
  } catch {
    // An alias bomb (`maxAliasCount`), or anything else that cannot be read.
    return {
      ok: false,
      errors: [
        "the profile cannot be read: too many aliases, or a structure that is too deep",
      ],
    };
  }
  if (!isRecord(root)) {
    return {
      ok: false,
      errors: ["the profile must be a mapping of keys to values"],
    };
  }
  const errors: string[] = [];
  const warnings: string[] = [];

  const unknownKeys = (
    obj: Record<string, unknown>,
    allowed: ReadonlySet<string>,
    path: string,
  ): void => {
    for (const key of Object.keys(obj)) {
      if (!allowed.has(key)) {
        errors.push(`${path === "" ? "" : `${path}.`}${key}: unknown key`);
      }
    }
  };
  const text1 = (v: unknown, path: string): void => {
    if (typeof v !== "string" || v.trim() === "") {
      errors.push(
        `${path}: must be a non-empty string${typeof v === "number" || typeof v === "boolean" ? " (quote it, so it is not read as a number or a boolean)" : ""}`,
      );
    }
  };
  const positiveInt = (v: unknown, path: string): void => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
      errors.push(`${path}: must be a whole number of at least 1`);
    }
  };
  const positiveNumber = (v: unknown, path: string): void => {
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      errors.push(`${path}: must be a number of seconds above 0`);
    } else if (v > MAX_TIMEOUT_SECONDS) {
      errors.push(
        `${path}: must be at most ${MAX_TIMEOUT_SECONDS} seconds (a longer timer fires at once)`,
      );
    }
  };
  const mapOfStrings = (v: unknown, path: string): void => {
    if (!isRecord(v)) {
      errors.push(`${path}: must be a mapping of names to strings`);
      return;
    }
    if (Object.keys(v).length > MAX_PROFILE_ENTRIES) {
      errors.push(`${path}: at most ${MAX_PROFILE_ENTRIES} entries`);
      return;
    }
    for (const [name, value] of Object.entries(v)) {
      if (name.trim() === "") errors.push(`${path}: a name is empty`);
      text1(value, `${path}.${name}`);
    }
  };

  unknownKeys(root, TOP_KEYS, "");
  if ("station" in root) {
    const station = root.station;
    if (!isRecord(station)) {
      errors.push("station: must be a mapping");
    } else {
      unknownKeys(station, STATION_KEYS, "station");
      for (const key of STATION_KEYS) {
        if (key in station) text1(station[key], `station.${key}`);
      }
    }
  }
  if ("id_tokens" in root) mapOfStrings(root.id_tokens, "id_tokens");
  if ("connector_id" in root) positiveInt(root.connector_id, "connector_id");
  if ("evse_id" in root) positiveInt(root.evse_id, "evse_id");
  if ("default_timeout" in root) {
    positiveNumber(root.default_timeout, "default_timeout");
  }
  if ("upload_url" in root) text1(root.upload_url, "upload_url");
  if ("firmware_url" in root) text1(root.firmware_url, "firmware_url");
  if ("deviations" in root) text1(root.deviations, "deviations");
  if ("fail_on_stale_deviation" in root) {
    if (typeof root.fail_on_stale_deviation !== "boolean") {
      errors.push("fail_on_stale_deviation: must be true or false");
    }
  }
  if ("hooks_timeout" in root) {
    positiveNumber(root.hooks_timeout, "hooks_timeout");
  }
  if ("hooks" in root) {
    mapOfStrings(root.hooks, "hooks");
    if (isRecord(root.hooks)) {
      for (const name of Object.keys(root.hooks)) {
        if (name !== "default" && !HOOK_NAMES.includes(name)) {
          warnings.push(
            `hooks.${name}: not a documented hook name; no bundled template calls it`,
          );
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, profile: root as Profile, warnings };
}

/**
 * The part of the profile templates may read through `$from: "profile.…"`.
 * The hook commands are left out: they may hold a token, and a template could
 * put what it reads into a frame it sends to the CSMS.
 */
export function templateProfile(profile: Profile): Record<string, unknown> {
  const exposed: Record<string, unknown> = { ...profile };
  delete exposed.hooks;
  return exposed;
}

function hasPath(root: unknown, path: string): boolean {
  let at: unknown = root;
  for (const key of path.split(".")) {
    if (!isRecord(at) || !Object.hasOwn(at, key)) return false;
    at = at[key];
  }
  return true;
}

/** What the profile lacks for a template: the hook names and profile keys. */
export function missingForTemplate(
  template: TemplateInfo,
  profile: Profile,
): string[] {
  if (!template.needs) return [];
  const exposed = templateProfile(profile);
  return [
    ...template.needs.hooks
      .filter(
        (h) =>
          !Object.hasOwn(profile.hooks ?? {}, h) &&
          !Object.hasOwn(profile.hooks ?? {}, "default"),
      )
      .map((h) => `hook ${h}`),
    ...template.needs.profileKeys
      .filter((k) => !hasPath(exposed, k))
      .map((k) => `profile key ${k}`),
  ];
}

/**
 * The hook names of a template that are not documented: a typo would
 * otherwise run the profile's `default` hook for a call nobody specified.
 */
export function unknownHooks(template: TemplateInfo): string[] {
  return (template.needs?.hooks ?? []).filter((h) => !HOOK_NAMES.includes(h));
}

/**
 * The SKIP rule of #1166: a template whose hooks or profile keys the profile
 * does not have is skipped, naming each missing one. A template that names
 * a hook that is not documented is skipped too, whatever the profile has.
 */
export function profilePrerequisite(profile: Profile): Prerequisite {
  return (template) => {
    const unknown = unknownHooks(template);
    if (unknown.length > 0) {
      return `names ${unknown.map((h) => `hook ${h}`).join(", ")}, which ${unknown.length === 1 ? "is not a documented hook name" : "are not documented hook names"} (docs: scenario-templates.md, Hook names)`;
    }
    const missing = missingForTemplate(template, profile);
    return missing.length === 0
      ? undefined
      : `needs ${missing.join(", ")}, which the profile does not have`;
  };
}

/** Command-line shapes that carry a credential, whatever program runs. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /(?:token|key|secret|password|passwd|pass|auth|apikey|api_key)=([^&\s"'`;|)]+)/gi,
  /bearer\s+([^\s"'`;|)]+)/gi,
  /[a-z][a-z0-9+.-]*:\/\/([^/\s@'"]+)@/gi,
];

/** `-u user:password` / `--user user:password`: an option of curl only. */
const CURL_USER = /(?:^|\s)(?:-u|--user)(?:\s+|=)['"]?([^\s'"`-][^\s'"`]*)/g;

/** A variable named like this holds a credential: its value goes, however short. */
const CREDENTIAL_NAME =
  /token|key|secret|pass|pwd|auth|cred|cookie|bearer|session|signature|private|sig$/i;

/** Values shorter than this are not removed unless the name says credential: they would shred the text. */
const MIN_PLAIN_VALUE = 8;

/** `https://host/path` with no userinfo, query or fragment: an address, not a secret. */
function isPlainUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^@?#\s]+$/i.test(value);
}

/**
 * The parts of a URL that are credentials: userinfo (raw and decoded) and the
 * values of the query and the fragment. The scheme, host and path stay.
 */
export function urlCredentials(url: string): string[] {
  const out: string[] = [];
  const m =
    /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(
      url.trim(),
    );
  if (!m) return out;
  const decode = (t: string): string => {
    try {
      return decodeURIComponent(t.replace(/\+/g, " "));
    } catch {
      return t;
    }
  };
  const authority = m[1];
  const at = authority.lastIndexOf("@");
  if (at >= 0) {
    const userinfo = authority.slice(0, at);
    out.push(userinfo, decode(userinfo));
    const colon = userinfo.indexOf(":");
    if (colon >= 0) {
      const password = userinfo.slice(colon + 1);
      out.push(password, decode(password));
    }
  }
  for (const part of [m[3], m[4]]) {
    if (part === undefined || part === "") continue;
    for (const pair of part.split("&")) {
      const eq = pair.indexOf("=");
      const value = eq >= 0 ? pair.slice(eq + 1) : pair;
      if (value !== "") out.push(value, decode(value));
    }
  }
  return out;
}

/**
 * Strings to remove from every output because they came with the profile:
 * each hook command as a whole, the credential-looking parts of it, the
 * userinfo and query values of `upload_url` / `firmware_url`, and the value of
 * an environment variable a command refers to (`$NAME`, `${NAME}`), since a
 * failing hook may print it on stderr. A variable named like a credential is
 * always removed. Any other is removed only when its value has 8 characters or
 * more and is not a plain URL, so `connector 1` and the CSMS address stay
 * readable. Best effort: keep tokens out of the command line and in the
 * caller's environment.
 */
export function profileSecrets(
  profile: Profile,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const out: string[] = [];
  for (const url of [profile.upload_url, profile.firmware_url]) {
    if (url !== undefined) out.push(...urlCredentials(url));
  }
  for (const command of Object.values(profile.hooks ?? {})) {
    out.push(command);
    for (const re of SECRET_PATTERNS) {
      for (const m of command.matchAll(re)) out.push(m[1]);
    }
    // `-u` belongs to curl: `date -u -d ...` and `$(...)` are not read.
    for (const segment of command.matchAll(
      /\bcurl\b((?:(?!&&|[;|\n])[\s\S])*)/g,
    )) {
      const own = segment[1].replace(/\$\([^)]*\)/g, " ");
      for (const m of own.matchAll(CURL_USER)) out.push(m[1]);
    }
    for (const m of command.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const name = m[1];
      if (/^OCPP_/.test(name)) continue;
      const value = env[name];
      if (!value) continue;
      if (CREDENTIAL_NAME.test(name)) {
        out.push(value);
        out.push(...urlCredentials(value));
      } else if (!isPlainUrl(value) && value.length >= MIN_PLAIN_VALUE) {
        out.push(value);
      } else if (!isPlainUrl(value)) {
        // Short and ordinary: left readable, but a URL's own credentials go.
        out.push(...urlCredentials(value));
      }
    }
  }
  return out;
}
