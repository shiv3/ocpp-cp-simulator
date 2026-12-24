import { describe, expect, it } from "vitest";

import {
  buildSoapCallbackUrl,
  isHttpUrl,
  joinSoapCallbackUrl,
  resolveSoapCallbackUrl,
  soapCallbackUrlSuffixWarning,
} from "../soapCallbackUrl";

describe("isHttpUrl", () => {
  it("accepts absolute http and https URLs only", () => {
    expect(isHttpUrl("http://csms.example")).toBe(true);
    expect(isHttpUrl("https://csms.example/base")).toBe(true);
    expect(isHttpUrl("ws://csms.example")).toBe(false);
    expect(isHttpUrl("ftp://csms.example")).toBe(false);
    expect(isHttpUrl("/relative")).toBe(false);
    expect(isHttpUrl("csms.example")).toBe(false);
    expect(isHttpUrl("")).toBe(false);
  });
});

describe("joinSoapCallbackUrl / buildSoapCallbackUrl", () => {
  it("builds {base}{soapPath}/{cpId}/ChargePointService", () => {
    expect(
      buildSoapCallbackUrl("https://cp.example", "CP1", "/ocpp/soap"),
    ).toBe("https://cp.example/ocpp/soap/CP1/ChargePointService");
  });

  it("tolerates a trailing slash on the base and a messy soap path", () => {
    expect(
      buildSoapCallbackUrl("https://cp.example/", "CP1", "ocpp/soap/"),
    ).toBe("https://cp.example/ocpp/soap/CP1/ChargePointService");
  });

  it("keeps a path prefix of the public base", () => {
    expect(buildSoapCallbackUrl("https://cp.example/pfx", "CP1", "/soap")).toBe(
      "https://cp.example/pfx/soap/CP1/ChargePointService",
    );
  });

  it("omits the soap path when it is the root", () => {
    expect(buildSoapCallbackUrl("https://cp.example", "CP1", "/")).toBe(
      "https://cp.example/CP1/ChargePointService",
    );
  });

  it("percent-encodes the cpId so the server's decodeURIComponent matches", () => {
    const url = buildSoapCallbackUrl("https://cp.example", "CP 1/a", "/s");
    expect(url).toBe("https://cp.example/s/CP%201%2Fa/ChargePointService");
    expect(decodeURIComponent(url.split("/")[4])).toBe("CP 1/a");
  });

  it("refuses a public base that is not an http(s) URL", () => {
    expect(() => buildSoapCallbackUrl("cp.example", "CP1", "/s")).toThrow(
      /Invalid SOAP public base URL/,
    );
  });

  it("uses a placeholder segment verbatim when joined directly", () => {
    expect(joinSoapCallbackUrl("https://cp.example", "<cp-id>", "/s")).toBe(
      "https://cp.example/s/<cp-id>/ChargePointService",
    );
  });
});

describe("resolveSoapCallbackUrl precedence", () => {
  const base = { cpId: "CP1", soapPath: "/s" };

  it("uses an explicit callback URL verbatim, ahead of the public base", () => {
    expect(
      resolveSoapCallbackUrl({
        ...base,
        explicitCallbackUrl: " https://explicit.example/x ",
        publicBaseUrl: "https://cp.example",
      }),
    ).toBe("https://explicit.example/x");
  });

  it("derives the URL from the public base when there is no explicit one", () => {
    expect(
      resolveSoapCallbackUrl({
        ...base,
        explicitCallbackUrl: "  ",
        publicBaseUrl: "https://cp.example",
      }),
    ).toBe("https://cp.example/s/CP1/ChargePointService");
  });

  it("is null without either, or without a cpId to derive a route from", () => {
    expect(resolveSoapCallbackUrl(base)).toBeNull();
    expect(
      resolveSoapCallbackUrl({
        ...base,
        cpId: null,
        publicBaseUrl: "https://cp.example",
      }),
    ).toBeNull();
    expect(
      resolveSoapCallbackUrl({
        ...base,
        cpId: "",
        publicBaseUrl: "https://cp.example",
      }),
    ).toBeNull();
  });

  it("rejects an invalid public base instead of guessing", () => {
    expect(() =>
      resolveSoapCallbackUrl({ ...base, publicBaseUrl: "nope" }),
    ).toThrow();
  });
});

describe("soapCallbackUrlSuffixWarning", () => {
  it("is quiet for a URL that ends in /ChargePointService, with or without a trailing slash", () => {
    expect(
      soapCallbackUrlSuffixWarning("https://h/s/CP1/ChargePointService"),
    ).toBeNull();
    expect(
      soapCallbackUrlSuffixWarning("https://h/s/CP1/ChargePointService/"),
    ).toBeNull();
  });

  it("warns about a URL that no daemon route would match", () => {
    const warning = soapCallbackUrlSuffixWarning("https://h/s/CP1");
    expect(warning).toContain("does not end in '/ChargePointService'");
    expect(warning).toContain("https://h/s/CP1");
  });
});
