import { describe, expect, it } from "bun:test";
import { escapeHtml } from "../escape";
import { createRedactor, scrubUrlCredentials } from "../redact";
import { escapeControl } from "../terminal";
import { toJunit } from "../junit";
import type { SuiteResult } from "../runSuite";

/** Time a call; the limit is generous, a quadratic scan misses it by 50x. */
function timed<T>(fn: () => T): { value: T; ms: number } {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
}

describe("URL userinfo ends at the last @ (review 2, finding 1)", () => {
  it("removes a password that contains @", () => {
    expect(scrubUrlCredentials("ws://usr:SEC@RETPW@127.0.0.1:1/")).toBe(
      "ws://[redacted]@127.0.0.1:1/",
    );
    expect(
      scrubUrlCredentials("failed: wss://u:a@b@c@host:9/x?y=1@z next"),
    ).toBe("failed: wss://[redacted]@host:9/x?y=1@z next");
  });

  it("keeps an @ after the authority", () => {
    expect(scrubUrlCredentials("wss://host/path@x")).toBe("wss://host/path@x");
    expect(scrubUrlCredentials("see wss://host:1 and a@b.example")).toBe(
      "see wss://host:1 and a@b.example",
    );
  });
});

describe("redaction is linear in the size of the text (finding 3)", () => {
  const MiB = 1024 * 1024;
  const inputs: Record<string, string> = {
    letters: "a".repeat(MiB),
    "authorization and spaces": "authorization" + " ".repeat(MiB),
    "repeated authorization": "authorization ".repeat(MiB / 14),
    "repeated query": "?a=1&".repeat(MiB / 5),
    "repeated scheme separator": "x://".repeat(MiB / 4),
    "long userinfo": "ws://" + "u".repeat(MiB),
    "long userinfo with at signs": "ws://" + "@".repeat(MiB),
    "letters then separator": "a".repeat(MiB) + "://",
    "secret-looking query": "&token=".repeat(MiB / 7),
  };
  for (const [name, text] of Object.entries(inputs)) {
    it(`handles 1 MiB of ${name}`, () => {
      const redact = createRedactor(["hunter22", "x"]);
      const { ms } = timed(() => redact(text));
      expect(ms).toBeLessThan(2000);
    });
  }

  it("the other renderers are linear too", () => {
    const text = "a".repeat(MiB) + "\u202e" + "&<".repeat(MiB / 4);
    expect(timed(() => escapeControl(text)).ms).toBeLessThan(2000);
    expect(timed(() => escapeHtml(text)).ms).toBeLessThan(2000);
    const suite: SuiteResult = {
      version: "OCPP-1.6J",
      csms: "wss://c/x",
      summary: { pass: 0, fail: 1, warn: 0, skip: 0 },
      results: [
        {
          templateId: "cert16-x",
          outcome: "FAIL",
          durationMs: 1,
          reason: text,
        },
      ],
    };
    expect(timed(() => toJunit(suite, createRedactor(["pw"]))).ms).toBeLessThan(
      4000,
    );
  });

  it("does not cut the text before redacting: a secret at the end is found", () => {
    const secret = "S3cretValue-end";
    const text = "a".repeat(MiB) + secret;
    expect(createRedactor([secret])(text).endsWith("[redacted]")).toBe(true);
  });
});

describe("terminal and HTML escaping (finding 7)", () => {
  it("escapes noncharacters and the bidi controls in the terminal", () => {
    const bidi = "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
    const out = escapeControl(`a${bidi}\uFFFE\uFFFFb`);
    expect(out).toBe(
      "a\\u202a\\u202b\\u202c\\u202d\\u202e\\u2066\\u2067\\u2068\\u2069\\ufffe\\uffffb",
    );
  });

  it("replaces what HTML does not allow, NUL and ESC included", () => {
    const out = escapeHtml(
      "a\u0000b\u001bc\u0007d\u0085e\uFFFEf\uD800g\ttab\n",
    );
    expect(out).toBe("a\uFFFDb\uFFFDc\uFFFDd\uFFFDe\uFFFDf\uFFFDg\ttab\n");
    expect(escapeHtml("<&>\"'")).toBe("&lt;&amp;&gt;&quot;&#39;");
  });
});
