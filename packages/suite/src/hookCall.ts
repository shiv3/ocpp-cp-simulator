import { replaceTokens } from "./tokens";

/**
 * What a hook is told about the call that should happen (#1166): the template's
 * own example of the CSMS call the node waits for, with its placeholders
 * resolved. A hook that posts `$OCPP_CALL_ACTION` and `$OCPP_CALL_PAYLOAD` to
 * the CSMS serves every template.
 */

/** The call the template expects at one node (`csmsExpectations.calls[]`). */
export interface ExpectedCall {
  readonly action: string;
  readonly node?: string;
  readonly example?: Readonly<Record<string, unknown>>;
}

/** What reaches the hook: both set, or only `error`. */
export interface HookCall {
  readonly action?: string;
  /** The payload as one JSON text. */
  readonly payload?: string;
  /** Why there is no payload; shown to the operator, never a placeholder sent. */
  readonly error?: string;
}

/** The longest payload the environment can carry (an argument string is capped near 128 KiB). */
export const MAX_CALL_PAYLOAD_BYTES = 100_000;

export interface ResolveInput {
  /** The call of the node, or undefined when the template lists none for it. */
  readonly call: ExpectedCall | undefined;
  readonly nodeId: string;
  /** Wire version: `OCPP-1.6J`, `OCPP-2.0.1`, ... */
  readonly ocppVersion: string;
  /** The running transaction's id in the form the CSMS knows; "" when none. */
  readonly transactionId: string;
  readonly uploadUrl?: string;
  readonly firmwareUrl?: string;
  /** Template token to the profile's. */
  readonly tokens: ReadonlyMap<string, string>;
  /**
   * Completes the example once its tokens are the profile's: a template leaves
   * out the type of an OCPP 2.x IdToken, which depends on the token.
   */
  readonly complete?: <T>(example: T) => T;
  /** Epoch ms of now, for `<now+Ns>`. */
  readonly now: number;
  /** The connector the run uses (profile `connector_id`); an example's own 1 follows it. */
  readonly connectorId?: number;
  /** The EVSE the run uses (profile `evse_id`), for 2.x. */
  readonly evseId?: number;
}

/** The connector and EVSE every bundled template uses; a call example that names them follows the run's. */
const TEMPLATE_OWN = 1;

const NOW = /<now\+(\d+)s>/g;
const ANY_PLACEHOLDER = /<[A-Za-z][A-Za-z0-9+]*>/;

/** The placeholders that need a profile key, with the key. */
export const PLACEHOLDER_KEYS: Readonly<Record<string, string>> = {
  "<uploadUrl>": "upload_url",
  "<firmwareUrl>": "firmware_url",
};

/** Profile keys the placeholders of a call example need. */
export function profileKeysOfCall(call: ExpectedCall | undefined): string[] {
  const keys = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      for (const [placeholder, key] of Object.entries(PLACEHOLDER_KEYS)) {
        if (v.includes(placeholder)) keys.add(key);
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object")
      Object.values(v).forEach(walk);
  };
  walk(call?.example);
  return [...keys];
}

/**
 * Resolves the example of the node's call. `<transactionId>` is a number on
 * 1.6 (the id the CSMS assigned) and a string on 2.x; `<now+Ns>` an ISO time;
 * `<uploadUrl>` and `<firmwareUrl>` come from the profile. A placeholder that
 * cannot be resolved gives an `error` and no payload: a literal placeholder is
 * never sent.
 */
export function resolveCall(input: ResolveInput): HookCall {
  const { call } = input;
  if (call === undefined) {
    return {
      error: `the template lists no call for node ${input.nodeId} (csmsExpectations.calls)`,
    };
  }
  if (call.example === undefined) {
    return { action: call.action, payload: "{}" };
  }
  const is16 = /1\.6/.test(input.ocppVersion);
  let problem: string | undefined;
  const fail = (message: string): void => {
    problem ??= message;
  };
  const resolveString = (text: string): unknown => {
    if (text === "<transactionId>") {
      if (input.transactionId === "") {
        fail(
          "<transactionId>: the run has no transaction id (none running, or the CSMS has not assigned one)",
        );
        return text;
      }
      if (is16) {
        const n = Number(input.transactionId);
        if (!Number.isInteger(n)) {
          fail("<transactionId>: a 1.6 transaction id must be a whole number");
          return text;
        }
        return n;
      }
      return input.transactionId;
    }
    let out = text.replace(NOW, (_m, seconds: string) =>
      new Date(input.now + Number(seconds) * 1000).toISOString(),
    );
    for (const [placeholder, key] of Object.entries(PLACEHOLDER_KEYS)) {
      if (!out.includes(placeholder)) continue;
      const value = key === "upload_url" ? input.uploadUrl : input.firmwareUrl;
      if (value === undefined || value === "") {
        fail(`${placeholder}: the profile has no ${key}`);
      } else {
        out = out.split(placeholder).join(value);
      }
    }
    if (ANY_PLACEHOLDER.test(out)) {
      fail(`unknown placeholder in "${out.slice(0, 40)}"`);
    }
    return out;
  };
  // `connectorId` (any version) and `evseId` / `evse.id` (2.x) equal to the
  // template's own 1 become the run's; 0, the unknown connector of a probe
  // and ids of other things (a reservation id) are left alone.
  const own = (key: string, parent: string): number | undefined => {
    if (key === "connectorId") return input.connectorId;
    if (!is16 && (key === "evseId" || (key === "id" && parent === "evse"))) {
      return input.evseId;
    }
    return undefined;
  };
  const walk = (v: unknown, parent = ""): unknown => {
    if (typeof v === "string") return resolveString(v);
    if (Array.isArray(v)) return v.map((item) => walk(item, parent));
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v).map(([k, item]) => {
          const mine = own(k, parent);
          return [
            k,
            item === TEMPLATE_OWN && mine !== undefined ? mine : walk(item, k),
          ];
        }),
      );
    }
    return v;
  };
  const example = replaceTokens(call.example, input.tokens);
  const resolved = walk(input.complete ? input.complete(example) : example);
  if (problem !== undefined) return { action: call.action, error: problem };
  const payload = JSON.stringify(resolved);
  const bytes = new TextEncoder().encode(payload).length;
  if (bytes > MAX_CALL_PAYLOAD_BYTES) {
    return {
      action: call.action,
      error: `the payload is ${bytes} bytes, above the limit of ${MAX_CALL_PAYLOAD_BYTES} for an environment value`,
    };
  }
  return { action: call.action, payload };
}

/** The first id token of a call example (`idTag`, or `idToken.idToken`), "" when none. */
export function tokenOfExample(
  example: Readonly<Record<string, unknown>> | undefined,
): string {
  if (!example) return "";
  if (typeof example.idTag === "string") return example.idTag;
  const token = example.idToken;
  if (typeof token === "string") return token;
  if (token !== null && typeof token === "object") {
    const inner = (token as Record<string, unknown>).idToken;
    if (typeof inner === "string") return inner;
  }
  return "";
}
