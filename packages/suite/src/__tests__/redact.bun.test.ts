import { describe, expect, it } from "bun:test";
import { createRedactor, redactDeep, scrubUrlCredentials } from "../redact";

describe("redaction", () => {
  it("removes a secret in every form it can take", () => {
    const secret = "p&ss<w>\"o'rd";
    const redact = createRedactor([secret]);
    const forms = [
      secret,
      encodeURIComponent(secret),
      JSON.stringify(secret).slice(1, -1),
      "p&amp;ss&lt;w&gt;&quot;o&#39;rd",
      Buffer.from(secret).toString("base64"),
    ];
    for (const form of forms) {
      expect(redact(`before ${form} after`)).toBe("before [redacted] after");
    }
  });

  it("removes the longer secret whole when one contains another", () => {
    const redact = createRedactor(["abc", "abcdef-long"]);
    expect(redact("x abcdef-long y")).toBe("x [redacted] y");
  });

  it("ignores empty and blank secrets", () => {
    const redact = createRedactor(["", "  ", undefined, null]);
    expect(redact("a b c")).toBe("a b c");
  });

  it("removes a short secret only where it stands alone as a token", () => {
    const redact = createRedactor(["0", "abc"]);
    expect(redact("took 30 s, got 0 of 10")).toBe(
      "took 30 s, got [redacted] of 10",
    );
    expect(redact("abc: abcdef, xabc, (abc)")).toBe(
      "[redacted]: abcdef, xabc, ([redacted])",
    );
    // Four characters and more go wherever they are.
    expect(createRedactor(["pass"])("password")).toBe("[redacted]word");
  });

  it("covers Base64 without padding, base64url and lower-case percent-encoding", () => {
    const secret = "p?>a/ss \u00e9=";
    const base64 = Buffer.from(secret).toString("base64");
    expect(base64).toContain("=");
    const url = base64.replace(/\+/g, "-").replace(/\//g, "_");
    const percent = encodeURIComponent(secret);
    const redact = createRedactor([secret]);
    for (const form of [
      base64.replace(/=+$/, ""),
      url,
      url.replace(/=+$/, ""),
      percent.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
      percent.replace(/%20/g, "+"),
    ]) {
      expect(redact(`x ${form} y`)).toBe("x [redacted] y");
    }
  });

  it("scrubs credentials in URLs, query secrets and Authorization values", () => {
    expect(
      scrubUrlCredentials(
        "connect wss://admin:hunter2@csms.example/ocpp failed",
      ),
    ).toBe("connect wss://[redacted]@csms.example/ocpp failed");
    expect(
      scrubUrlCredentials("wss://csms.example/ocpp?token=abc123&x=1"),
    ).toBe("wss://csms.example/ocpp?token=[redacted]&x=1");
    expect(scrubUrlCredentials("Authorization: Basic dXNlcjpwYXNz")).toBe(
      "Authorization: [redacted]",
    );
    expect(scrubUrlCredentials('{"Authorization":"Bearer abc.def"}')).toBe(
      '{"Authorization":"[redacted]"}',
    );
    expect(scrubUrlCredentials("Basic configuration of the station")).toBe(
      "Basic configuration of the station",
    );
  });

  it("scrubs Authorization values of any scheme, and signed-URL parameters", () => {
    for (const scheme of [
      "Token",
      "ApiKey",
      "Negotiate",
      "SharedAccessSignature",
    ]) {
      expect(scrubUrlCredentials(`Authorization: ${scheme} abc123`)).toBe(
        "Authorization: [redacted]",
      );
    }
    expect(
      scrubUrlCredentials(
        "https://x.example/a?sig=s3cr3t&jwt=e.y.z&id_token=t",
      ),
    ).toBe(
      "https://x.example/a?sig=[redacted]&jwt=[redacted]&id_token=[redacted]",
    );
    expect(
      scrubUrlCredentials("https://x.example/a?signature=s&client_secret=c"),
    ).toBe("https://x.example/a?signature=[redacted]&client_secret=[redacted]");
  });

  it("redacts every string of a nested value, keys included", () => {
    const redact = createRedactor(["s3cret"]);
    expect(
      redactDeep<unknown>(
        { a: ["x s3cret"], s3cret: { b: "s3cret", n: 1, z: null } },
        redact,
      ),
    ).toEqual({
      a: ["x [redacted]"],
      "[redacted]": { b: "[redacted]", n: 1, z: null },
    });
  });
});
