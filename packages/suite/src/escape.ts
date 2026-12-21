/**
 * Escaping for the two markup outputs. What a CSMS sends (action names, error
 * descriptions, payload strings) is untrusted: it reaches the XML and HTML only
 * through these functions.
 */

/** Characters XML 1.0 cannot carry at all, and unpaired surrogates. */
const XML_ILLEGAL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function stripIllegal(text: string): string {
  return text.replace(XML_ILLEGAL, "�");
}

/** Text content of an XML element. */
export function escapeXmlText(text: string): string {
  return stripIllegal(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** A double-quoted XML attribute value; line breaks survive as references. */
export function escapeXmlAttr(text: string): string {
  return escapeXmlText(text)
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/\t/g, "&#9;")
    .replace(/\n/g, "&#10;")
    .replace(/\r/g, "&#13;");
}

/**
 * What HTML does not allow in a document: NUL, the C0 and C1 controls (but
 * tab, line feed, carriage return), noncharacters and lone surrogates.
 */
const HTML_ILLEGAL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFDD0-\uFDEF\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text or a double-quoted attribute value of an HTML page. */
export function escapeHtml(text: string): string {
  return text
    .replace(HTML_ILLEGAL, "\uFFFD")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
