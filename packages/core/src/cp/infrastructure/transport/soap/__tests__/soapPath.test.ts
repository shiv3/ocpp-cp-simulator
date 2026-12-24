import { describe, expect, it } from "vitest";

import {
  DEFAULT_SOAP_PATH,
  SOAP_CHARGE_POINT_SERVICE_ROUTE,
  SOAP_SERVICE_SUFFIX,
  normalizeSoapPath,
} from "../soapPath";

describe("normalizeSoapPath", () => {
  it("adds a leading slash and strips trailing slashes", () => {
    expect(normalizeSoapPath("ocpp/soap")).toBe("/ocpp/soap");
    expect(normalizeSoapPath("/ocpp/soap/")).toBe("/ocpp/soap");
    expect(normalizeSoapPath("/ocpp/soap///")).toBe("/ocpp/soap");
    expect(normalizeSoapPath(DEFAULT_SOAP_PATH)).toBe(DEFAULT_SOAP_PATH);
  });

  it("collapses the empty path and the root to the root", () => {
    expect(normalizeSoapPath("")).toBe("/");
    expect(normalizeSoapPath("/")).toBe("/");
    expect(normalizeSoapPath("///")).toBe("/");
  });

  it("is idempotent", () => {
    for (const p of ["a", "/a/b/", "", "/"]) {
      const once = normalizeSoapPath(p);
      expect(normalizeSoapPath(once)).toBe(once);
    }
  });
});

describe("SOAP_CHARGE_POINT_SERVICE_ROUTE", () => {
  it("splits <basePath>/<cpId>/ChargePointService", () => {
    const m = SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(
      `/ocpp/soap/CP%201/${SOAP_SERVICE_SUFFIX}`,
    );
    expect(m?.[1]).toBe("/ocpp/soap");
    expect(m?.[2]).toBe("CP%201");
  });

  it("allows an empty base path", () => {
    const m = SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(
      `/CP1/${SOAP_SERVICE_SUFFIX}`,
    );
    expect(m?.[1]).toBe("");
    expect(m?.[2]).toBe("CP1");
  });

  it("does not match another service name or a trailing segment", () => {
    expect(
      SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(
        "/ocpp/soap/CP1/CentralSystemService",
      ),
    ).toBeNull();
    expect(
      SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(
        `/ocpp/soap/CP1/${SOAP_SERVICE_SUFFIX}/x`,
      ),
    ).toBeNull();
    expect(
      SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(`/${SOAP_SERVICE_SUFFIX}`),
    ).toBeNull();
  });

  it("is safe to reuse across exec calls (no global flag)", () => {
    const url = `/b/CP1/${SOAP_SERVICE_SUFFIX}`;
    expect(SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(url)).not.toBeNull();
    expect(SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(url)).not.toBeNull();
  });
});
