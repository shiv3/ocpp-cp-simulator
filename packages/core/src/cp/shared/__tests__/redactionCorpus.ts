/**
 * Log texts with a secret in every form and at every place the redactor knows,
 * and forms close to them. The same seed gives the same texts.
 */
import { SENSITIVE_KEY_NAMES } from "@ocpp-cp-simulator/contracts/sensitiveKeyNames";

type Random = () => number;

function random(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: Random, of: readonly T[]): T =>
  of[Math.floor(r() * of.length)]!;

/** Letters that become, or look like, an ASCII one. */
const LOOKALIKE: Record<string, string> = { k: "\u212a", s: "\u017f" };
const unicodeEscape = (c: string): string =>
  `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** A sensitive name as somebody might write it, or almost one. */
function name(r: Random): string {
  const base = pick(r, [
    ...SENSITIVE_KEY_NAMES,
    "vpn",
    "key",
    "token",
    "meterValue",
  ]);
  const separate = pick(r, [0, 0, 0.2, 0.6]);
  const upper = pick(r, [0, 0.2, 0.5, 1]);
  const odd = pick(r, [0, 0, 0, 0, 0.15]);
  let out = "";
  for (const c of base) {
    if (out !== "" && r() < separate) out += pick(r, ["-", "_", "--", "_-_"]);
    const letter = r() < upper ? c.toUpperCase() : c;
    if (r() >= odd) out += letter;
    else
      out += pick(r, [
        unicodeEscape(letter),
        LOOKALIKE[c] ?? letter,
        `%${letter.charCodeAt(0).toString(16)}`,
        " ",
        "",
        "\n",
      ]);
  }
  return `${pick(r, ["", "", "", "api", "OED_", "my-", "x."])}${out}${pick(r, ["", "", "", "", "_", "s", "2"])}`;
}

function secret(r: Random): string {
  return pick(r, [
    "S3CRET",
    "a b,c}d]e",
    'S1\\"S2',
    "S1\nS2",
    "1234",
    "S\u00e9cret",
    "'S1' \"S2\"",
    "-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----",
    "-----BEGIN KEY-----\\nAAAA\\n-----END KEY-----",
    "U0VDUkVU==",
    "%53%45%43",
    "",
    "S\\\\",
  ]);
}

const q = (r: Random, text: string): string => {
  const quote = pick(r, ['"', '"', '"', "'"]);
  return `${quote}${text}${quote}`;
};
const ws = (r: Random): string => pick(r, ["", "", "", " ", "\n", "\t"]);
const value = (r: Random): string =>
  pick(r, [
    () => q(r, secret(r)),
    () => q(r, secret(r)),
    () => String(Math.floor(r() * 1e6)),
    () => `{${q(r, name(r))}:${q(r, secret(r))}}`,
    () => `[${q(r, secret(r))},{"a":1}]`,
    () => "null",
    () => secret(r),
  ])();
const member = (r: Random, key: string, held: string): string =>
  `${q(r, key)}${ws(r)}:${ws(r)}${held}`;

/** One text that holds a secret (or nearly so). */
const HOLDERS: ReadonlyArray<(r: Random) => string> = [
  (r) => `{${member(r, name(r), value(r))}}`,
  (r) => {
    const parts = [
      member(r, "key", q(r, name(r))),
      member(r, "value", value(r)),
    ];
    if (r() < 0.5) parts.reverse();
    return `{${parts.join(`,${ws(r)}`)}}`;
  },
  (r) => {
    const parts = [
      '"component":{"name":"SecurityCtrlr"}',
      `"variable":{${member(r, "name", q(r, name(r)))}}`,
      member(r, "attributeValue", value(r)),
    ];
    if (r() < 0.5) parts.reverse();
    return `{${parts.join(",")}}`;
  },
  (r) =>
    `{"connectionData":{${member(r, pick(r, ["vpn", "vpn", "Vpn", "v\\u0070n", "apn"]), `{"server":"h",${member(r, pick(r, ["key", "key", "k\\u0065y"]), value(r))}}`)}}}`,
  (r) => {
    // JSON inside a string, up to four times.
    let text = `{${member(r, name(r), value(r))}}`;
    for (let i = Math.floor(r() * 4); i >= 0; i -= 1)
      text = `{"d":${JSON.stringify(text)}}`;
    return text;
  },
  (r) =>
    `${name(r)}${ws(r)}${pick(r, ["=", ":", " "])}${ws(r)}${pick(r, [q(r, secret(r)), secret(r)])}`,
  (r) => {
    const tag = `${pick(r, ["", "ns:", "a.b:"])}${name(r)}`;
    return `<${tag}${pick(r, ["", ' a="b"', "/"])}>${secret(r)}</${tag}>`;
  },
  (r) => {
    const ns = pick(r, ["", "cs:"]);
    return `<${ns}key>${ws(r)}${name(r)}${ws(r)}</${ns}key>${pick(r, ["", "<readonly>false</readonly>"])}<${ns}value>${secret(r)}</${ns}value>`;
  },
  (r) =>
    `${pick(r, ["ws", "wss", "HTTPS", "http"])}://${pick(r, ["user", "", "CP-1"])}${pick(r, [":", ":", ""])}${pick(r, ["S3CRET", "p%40ss", ""])}@host:80/${pick(r, ["", "CP1"])}`,
  (r) =>
    `ws://host/p${pick(r, ["?", "?a=1&", "&"])}${pick(r, ["ocpp_ws_secret", "Password", "token", "access_token", "api-key", "authkey", "auth_key", "AUTHORIZATION-KEY", "limit", name(r)])}=${pick(r, ["S3CRET", "a%20b", ""])}`,
  (r) =>
    `${pick(r, ["Authorization: ", ""])}${pick(r, ["Bearer", "Bearer", "bearer", "Basic"])} ${pick(r, ["abc.DEF-1_2==", "", "S3CRET"])}`,
];

const PLAIN: readonly string[] = [
  '{"connectorId":1,"meterValue":[{"timestamp":"2026-01-01T00:00:00.000Z","sampledValue":[{"value":"12345","context":"Sample.Periodic"}]}]}',
  '{"currentTime":"2026-01-01T00:00:00.000Z"}',
  '{"key":"HeartbeatInterval","value":"300"}',
  '{"variable":{"name":"Enabled"},"attributeValue":"true"}',
  "Connector 1 status changed from Preparing to Charging",
  "<status>Accepted</status>",
  "ws://host:80/CP1",
  "{}",
];

/** Where the holder stands in the line. */
const PLACES: ReadonlyArray<(r: Random, text: string) => string> = [
  (_r, text) => text,
  (_r, text) => `Sent: [2,"6f1b2c9e-1b7a-4c2e","DataTransfer",${text}]`,
  (r, text) =>
    `Received: [3,"u1",{"a":[${pick(r, PLAIN)},${text},${pick(r, PLAIN)}]}]`,
  (r, text) => `${pick(r, PLAIN)} ${text}`,
  (r, text) => `${text} ${pick(r, PLAIN)}`,
  (r, text) => `${text}${pick(r, ["", ",", "\n", " "])}${pick(r, HOLDERS)(r)}`,
];

/** Split, cut or change a text by a few characters. */
function disturb(r: Random, text: string): string {
  const at = Math.floor(r() * (text.length + 1));
  return pick(r, [
    () => text,
    () => text,
    () => text.slice(0, at),
    () => text.slice(at),
    () =>
      text.slice(0, at) +
      pick(r, ["\n", "\\", '"', "'", "-", "_", " ", "{", "}", "<", "\u212a"]) +
      text.slice(at),
    () => text.slice(0, at) + text.slice(at + 1 + Math.floor(r() * 3)),
  ])();
}

/** How many forms take turns: text `i` is of form `i % CORPUS_FORMS`. */
export const CORPUS_FORMS = HOLDERS.length;

/** `count` texts; every form comes at every place in turn. */
export function* redactionCorpus(
  seed: number,
  count: number,
): Generator<string> {
  const r = random(seed);
  for (let i = 0; i < count; i += 1) {
    const holder = HOLDERS[i % HOLDERS.length]!;
    const place = PLACES[Math.floor(i / HOLDERS.length) % PLACES.length]!;
    yield disturb(r, i % 10 === 0 ? pick(r, PLAIN) : place(r, holder(r)));
  }
}
