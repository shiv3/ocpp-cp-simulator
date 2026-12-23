// XML-aware log redaction for OCPP-S envelopes, with the name rules of
// `redaction.ts` (which calls it from `redactSensitiveText`).
import {
  REDACTED_VALUE,
  endsWithSensitiveKeyName,
  isSensitiveKeyName,
} from "./redaction";

/**
 * OCPP-S envelopes are logged as XML (CODE-10), so the JSON rules in `redaction.ts` never
 * see their secrets. Two rules mirror the JSON ones: a `<key>` naming a
 * sensitive key redacts the text of the next sibling `<value>` (up to three
 * simple siblings such as `<readonly>` may sit between, as in GetConfiguration's
 * `configurationKey`), and an element whose local name ends in a sensitive
 * key name has its text redacted. Both only take text content (`[^<]*`), so
 * each attempt is linear. No part crosses a `<`, so a
 * failed attempt stops at the next tag.
 */
const XML_KEY_THEN_VALUE =
  /(<([\w.-]+:)?key\b[^<>]*>)([^<]*)(<\/\2?key\s*>(?:\s*<[\w.:-]+\b[^<>]*?(?:\/>|>[^<]*<\/[\w.:-]+\s*>)){0,3}?\s*<\2?value\b[^<>]*>)[^<]*(?=<\/\2?value\s*>)/g;
const XML_TEXT_ELEMENT =
  /(<([\w.-]+:)?([\w.-]+)(?![\w.-])[^<>]*(?<!\/)>)[^<]+(?=<\/\2?\3\s*>)/g;

export function redactXmlText(text: string): string {
  if (!text.includes("<")) return text;
  let redacted = text;
  if (/key\b[^<>]*>/i.test(redacted)) {
    redacted = redacted.replace(
      XML_KEY_THEN_VALUE,
      (match, open: string, _prefix, name: string, between: string) =>
        isSensitiveKeyName(name.trim())
          ? `${open}${name}${between}${REDACTED_VALUE}`
          : match,
    );
  }
  return redacted.replace(
    XML_TEXT_ELEMENT,
    (match, open: string, _prefix, local: string) =>
      endsWithSensitiveKeyName(local) ? `${open}${REDACTED_VALUE}` : match,
  );
}
