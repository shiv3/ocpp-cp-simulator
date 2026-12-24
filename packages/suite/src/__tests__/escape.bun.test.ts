import { describe, expect, it } from "bun:test";
import { escapeHtml, escapeXmlAttr, escapeXmlText } from "../escape";

describe("escapeXmlText", () => {
  it("escapes the three characters that can start markup", () => {
    expect(escapeXmlText(`a & b < c > d`)).toBe("a &amp; b &lt; c &gt; d");
  });
  it("leaves quotes and line breaks alone in element text", () => {
    expect(escapeXmlText(`"x"\n'y'\t`)).toBe(`"x"\n'y'\t`);
  });
  it("escapes an ampersand once (no double escaping of its own output)", () => {
    expect(escapeXmlText("&lt;")).toBe("&amp;lt;");
  });
  it("replaces characters XML 1.0 cannot carry and lone surrogates", () => {
    expect(escapeXmlText("a\u0000b\u0008c\u000Bd\u001Fe")).toBe(
      "a\uFFFDb\uFFFDc\uFFFDd\uFFFDe",
    );
    expect(escapeXmlText("x\uD800y")).toBe("x\uFFFDy");
    expect(escapeXmlText("x\uDC00y")).toBe("x\uFFFDy");
    expect(escapeXmlText("x\uFFFEy\uFFFF")).toBe("x\uFFFDy\uFFFD");
  });
  it("keeps a valid surrogate pair", () => {
    expect(escapeXmlText("\u{1F600}")).toBe("\u{1F600}");
  });
});

describe("escapeXmlAttr", () => {
  it("escapes both quote kinds so either delimiter is safe", () => {
    expect(escapeXmlAttr(`"a" 'b'`)).toBe("&quot;a&quot; &apos;b&apos;");
  });
  it("keeps tab and line breaks as character references (attribute-value normalisation)", () => {
    expect(escapeXmlAttr("a\tb\nc\rd")).toBe("a&#9;b&#10;c&#13;d");
  });
  it("still escapes markup characters", () => {
    expect(escapeXmlAttr(`"><x a="1"`)).toBe("&quot;&gt;&lt;x a=&quot;1&quot;");
  });
});

describe("escapeHtml", () => {
  it("escapes the five characters that matter in text and attributes", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });
  it("keeps tab, line feed and carriage return", () => {
    expect(escapeHtml("a\tb\nc\rd")).toBe("a\tb\nc\rd");
  });
  it("replaces NUL, C0, DEL, C1, noncharacters and lone surrogates", () => {
    for (const bad of [
      "\u0000",
      "\u001B",
      "\u007F",
      "\u0085",
      "\u009F",
      "\uFDD0",
      "\uFDEF",
      "\uFFFE",
      "\uFFFF",
      "\uD800",
      "\uDFFF",
    ]) {
      expect(escapeHtml(`a${bad}b`)).toBe("a\uFFFDb");
    }
  });
  it("keeps a valid surrogate pair and ordinary non-ASCII text", () => {
    expect(escapeHtml("\u{1F600} 充電")).toBe("\u{1F600} 充電");
  });
});
