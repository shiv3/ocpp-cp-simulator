// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import {
  parseArgv,
  redactOptions,
  redactUrlUserinfo,
  redactUrlsInText,
  validateOptions,
} from "../lib.ts";
import { argMap } from "./testKit.ts";

describe("redaction of a --out result file", () => {
  it("replaces the daemon basic-auth password and keeps the username", () => {
    // A result file is meant to be kept and shared; serialising the options
    // verbatim wrote the daemon's Basic Auth password into it in plaintext.
    const opts = validateOptions(
      argMap([
        "--daemon-basic-auth-user",
        "ops",
        "--daemon-basic-auth-pass",
        "hunter2",
      ]),
    );
    const redacted = redactOptions(opts);
    expect(JSON.stringify(redacted)).not.toContain("hunter2");
    expect(redacted.daemonBasicAuth).toEqual({
      username: "ops",
      password: "***",
    });
  });

  it("leaves a null basic-auth block null", () => {
    expect(redactOptions(validateOptions(argMap())).daemonBasicAuth).toBeNull();
  });

  it("strips userinfo embedded in a URL", () => {
    expect(redactUrlUserinfo("wss://user:pass@csms.example/ocpp")).toBe(
      "wss://user:***@csms.example/ocpp",
    );
    expect(redactUrlUserinfo("https://admin:s3cr3t@127.0.0.1:9700")).toBe(
      "https://admin:***@127.0.0.1:9700",
    );
  });

  it("redacts a password containing an @, to the last delimiter", () => {
    // WHATWG URL parsing takes the LAST @ before the path as the userinfo
    // delimiter, so `p@ss` is a legal password. Stopping at the first @ would
    // have published its tail.
    expect(redactUrlUserinfo("wss://user:p@ss@host/ocpp")).toBe(
      "wss://user:***@host/ocpp",
    );
    expect(redactUrlUserinfo("https://ops:a@b@c@127.0.0.1:9700")).toBe(
      "https://ops:***@127.0.0.1:9700",
    );
  });

  it("leaves a URL with no password untouched", () => {
    expect(redactUrlUserinfo("wss://user@csms.example/ocpp")).toBe(
      "wss://user@csms.example/ocpp",
    );
    expect(redactUrlUserinfo("ws://localhost:8887/ocpp")).toBe(
      "ws://localhost:8887/ocpp",
    );
  });

  it("does not mistake a path or query for userinfo", () => {
    expect(redactUrlUserinfo("http://127.0.0.1:9700/a@b?c=d@e")).toBe(
      "http://127.0.0.1:9700/a@b?c=d@e",
    );
  });

  it("redacts both URLs in the options block", () => {
    const opts = validateOptions(
      parseArgv([
        "--csms-url",
        "wss://cp:tok@csms.example/ocpp",
        "--daemon-url",
        "https://ops:pw@127.0.0.1:9700",
      ]),
    );
    const redacted = redactOptions(opts);
    expect(redacted.csmsUrl).toBe("wss://cp:***@csms.example/ocpp");
    expect(redacted.daemonUrl).toBe("https://ops:***@127.0.0.1:9700");
    expect(JSON.stringify(redacted)).not.toContain("tok");
  });
});

describe("credentials never reach an error message (#302)", () => {
  it("redacts userinfo from a URL too malformed to parse", () => {
    // `ws://user:secret@` is exactly the shape that makes `new URL` throw, and
    // the message goes to stderr, which commonly ends up in a CI log.
    let message = "";
    try {
      validateOptions(
        parseArgv([
          "--csms-url",
          "ws://user:secret@",
          "--daemon-url",
          "http://127.0.0.1:9700",
        ]),
      );
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("is not a valid URL");
    expect(message).not.toContain("secret");
    expect(message).toContain("***");
  });

  it("still redacts a well-formed URL that fails the scheme check", () => {
    let message = "";
    try {
      validateOptions(
        parseArgv([
          "--csms-url",
          "http://user:secret@example.test/ocpp",
          "--daemon-url",
          "http://127.0.0.1:9700",
        ]),
      );
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toContain("secret");
  });
});

describe("redacting URLs inside a message (#302)", () => {
  it("redacts a URL that is not at the start of the text", () => {
    // The finding: `redactUrlUserinfo` is anchored, so a URL embedded in an
    // exception message passed through with the password intact — and caught
    // exceptions go to stderr.
    const message =
      "TypeError: fetch failed for https://admin:hunter2@daemon.test/metrics";
    expect(redactUrlsInText(message)).not.toContain("hunter2");
    expect(redactUrlsInText(message)).toContain("admin:***@daemon.test");
    // The anchored helper is exactly what did not catch it.
    expect(redactUrlUserinfo(message)).toContain("hunter2");
  });

  it("redacts every URL in the text, not just the first", () => {
    const message =
      "connect ws://a:s1@csms.test failed while polling http://b:s2@daemon.test";
    const out = redactUrlsInText(message);
    expect(out).not.toContain("s1");
    expect(out).not.toContain("s2");
    expect(out).toContain("a:***@csms.test");
    expect(out).toContain("b:***@daemon.test");
  });

  it("still handles a bare URL, so it is a safe superset", () => {
    expect(redactUrlsInText("wss://u:p@host/ocpp")).toBe(
      "wss://u:***@host/ocpp",
    );
  });

  it("leaves text with no credentials alone", () => {
    const plain = "GET /metrics -> 503 Service Unavailable";
    expect(redactUrlsInText(plain)).toBe(plain);
    expect(redactUrlsInText("https://daemon.test/x")).toBe(
      "https://daemon.test/x",
    );
  });

  it("keeps a userinfo with no password readable", () => {
    expect(redactUrlsInText("at http://user@host/x")).toBe(
      "at http://user@host/x",
    );
  });
});
