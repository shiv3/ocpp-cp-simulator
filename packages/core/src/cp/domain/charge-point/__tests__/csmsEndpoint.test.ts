import { describe, expect, it } from "vitest";

import {
  CSMS_URL_MAX_LENGTH,
  csmsUrlRejection,
  endpointUrlOf,
  sameEndpoint,
} from "../csmsEndpoint";

describe("csmsEndpoint (#569)", () => {
  it("accepts absolute ws:// and wss:// URLs", () => {
    expect(csmsUrlRejection("ws://csms.example/ocpp", "ws://a/")).toBe(
      undefined,
    );
    expect(csmsUrlRejection("wss://csms.example:8443/", "ws://a/")).toBe(
      undefined,
    );
    expect(csmsUrlRejection("wss://csms.example/", "wss://a/")).toBe(undefined);
  });

  it("refuses other schemes, relative values, queries, fragments, user info and long values", () => {
    const active = "ws://a/";
    for (const bad of [
      "",
      "csms.example/ocpp",
      "http://csms.example/",
      "https://csms.example/",
      "ws://csms.example/?a=1",
      "ws://csms.example/?",
      "ws://csms.example/#x",
      "ws://csms.example/#",
      "ws://user@csms.example/",
      "ws://user:pw@csms.example/",
      `ws://csms.example/${"x".repeat(CSMS_URL_MAX_LENGTH)}`,
    ]) {
      expect(csmsUrlRejection(bad, active)).toBeTypeOf("string");
    }
  });

  it("never turns TLS off: ws:// is refused while the active URL is wss://", () => {
    expect(csmsUrlRejection("ws://b/", "wss://a/")).toMatch(/TLS/);
    expect(csmsUrlRejection("ws://b/", "WSS://a/")).toMatch(/TLS/);
  });

  it("derives the endpoint from a URL that may end in the identity", () => {
    expect(endpointUrlOf("ws://a/ocpp/CP1", "CP1")).toBe("ws://a/ocpp");
    expect(endpointUrlOf("ws://a/ocpp/CP1/", "CP1")).toBe("ws://a/ocpp");
    expect(endpointUrlOf("ws://a/ocpp/", "CP1")).toBe("ws://a/ocpp/");
    expect(endpointUrlOf("ws://a/ocpp", "CP1")).toBe("ws://a/ocpp");
  });

  it("compares endpoints with a trailing slash aside", () => {
    expect(sameEndpoint("ws://a/ocpp", "ws://a/ocpp/")).toBe(true);
    expect(sameEndpoint("ws://a/ocpp", "ws://a/other")).toBe(false);
  });
});
