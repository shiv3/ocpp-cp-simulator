import { XMLParser } from "fast-xml-parser";

const SOAP_XML_PARSER = new XMLParser({
  ignoreAttributes: false,
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  trimValues: true,
});

// The parser keeps entities literal (processEntities: false) so it never
// expands DOCTYPE entities. Decode only the five predefined XML entities and
// numeric character references afterwards, in one pass so "&amp;lt;" becomes
// "&lt;" and not "<". Unknown named references stay as they are.
const XML_REFERENCE_PATTERN =
  /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g;
const PREDEFINED_XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXmlReferences(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    XML_REFERENCE_PATTERN,
    (
      match,
      hex: string | undefined,
      dec: string | undefined,
      name?: string,
    ) => {
      if (name) return PREDEFINED_XML_ENTITIES[name] ?? match;
      const codePoint = Number.parseInt(hex ?? dec ?? "", hex ? 16 : 10);
      if (!Number.isFinite(codePoint) || codePoint > 0x10ffff) return match;
      return String.fromCodePoint(codePoint);
    },
  );
}

function decodeParsedXml(value: unknown): unknown {
  if (typeof value === "string") return decodeXmlReferences(value);
  if (Array.isArray(value)) return value.map(decodeParsedXml);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = decodeParsedXml(child);
    }
    return out;
  }
  return value;
}

export function parseSoapXml(xml: string): unknown {
  return decodeParsedXml(SOAP_XML_PARSER.parse(xml));
}
