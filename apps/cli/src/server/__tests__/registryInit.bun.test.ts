import { describe, expect, test } from "bun:test";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/errors";
import type { CreateChargePointParams } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { ChargePointInitOptions } from "../../types";
import {
  refuseProfileOnSoap,
  toBasicAuth,
  toInitOptions,
} from "../registryInit";

const params = (o: Record<string, unknown> = {}) =>
  ({ cpId: "CP1", wsUrl: "ws://csms/ocpp", ...o }) as CreateChargePointParams;

const existing = (o: Record<string, unknown> = {}) =>
  ({
    cpId: "CP1",
    wsUrl: "ws://old",
    ...o,
  }) as unknown as ChargePointInitOptions;

describe("toInitOptions defaults", () => {
  test("a bare create gets the documented defaults", () => {
    const init = toInitOptions(params());
    expect(init).toMatchObject({
      cpId: "CP1",
      wsUrl: "ws://csms/ocpp",
      ocppVersion: "OCPP-1.6J",
      connectors: 1,
      vendor: "Server-Vendor",
      model: "Server-Model",
      basicAuth: null,
    });
  });

  test("optional groups stay out when not given", () => {
    const init = toInitOptions(params());
    expect("behaviors" in init).toBe(false);
    expect("behaviorParams" in init).toBe(false);
  });
});

describe("toInitOptions merging an update", () => {
  test("an omitted field keeps the existing value", () => {
    const init = toInitOptions(
      params(),
      existing({
        vendor: "V",
        model: "M",
        connectors: 4,
        ocppVersion: "OCPP-2.0.1",
        cpoName: "CPO",
        securityProfile: 2,
        authorizationKey: "key",
        txUpdatedMeterValues: false,
        inboundValidation: "enforce",
        tlsCaPath: "/ca.pem",
        soapPath: "/soap",
        centralSystemUrl: "http://cs",
      }),
    );
    expect(init).toMatchObject({
      vendor: "V",
      model: "M",
      connectors: 4,
      ocppVersion: "OCPP-2.0.1",
      cpoName: "CPO",
      securityProfile: 2,
      authorizationKey: "key",
      txUpdatedMeterValues: false,
      inboundValidation: "enforce",
      tlsCaPath: "/ca.pem",
      soapPath: "/soap",
      centralSystemUrl: "http://cs",
    });
  });

  test("a given field wins over the existing value", () => {
    const init = toInitOptions(
      params({ vendor: "New", connectors: 2, txUpdatedMeterValues: true }),
      existing({ vendor: "Old", connectors: 4, txUpdatedMeterValues: false }),
    );
    expect(init.vendor).toBe("New");
    expect(init.connectors).toBe(2);
    expect(init.txUpdatedMeterValues).toBe(true);
  });

  test("a false boolean in the update is kept, not replaced by the existing true", () => {
    const init = toInitOptions(
      params({ emptyMeterValues: false, reservationAuthorizeIdTag: false }),
      existing({ emptyMeterValues: true, reservationAuthorizeIdTag: true }),
    );
    expect(init.emptyMeterValues).toBe(false);
    expect(init.reservationAuthorizeIdTag).toBe(false);
  });

  test("the URL configuration is fully specified by the update, with no fallback", () => {
    const init = toInitOptions(
      params(),
      existing({
        supervisionUrls: ["ws://a", "ws://b"],
        urlDistribution: "random",
        idTags: ["T"],
        idTagFile: "tags.json",
        idTagDistribution: "random",
        soapCallbackUrl: "http://old/soap",
      }),
    );
    expect(init.supervisionUrls).toBeUndefined();
    expect(init.urlDistribution).toBeUndefined();
    expect(init.idTags).toBeUndefined();
    expect(init.idTagFile).toBeUndefined();
    expect(init.idTagDistribution).toBeUndefined();
    expect(init.soapCallbackUrl).toBeUndefined();
  });

  test("labels are not merged here: the registry decides", () => {
    const init = toInitOptions(params(), existing({ labels: { a: "1" } }));
    expect(init.labels).toBeUndefined();
  });

  test("transport falls back to the existing one", () => {
    const transport = { reconnect: { maxAttempts: 3 } };
    expect(toInitOptions(params(), existing({ transport })).transport).toEqual(
      transport,
    );
    const own = { reconnect: { maxAttempts: 1 } };
    expect(
      toInitOptions(params({ transport: own }), existing({ transport }))
        .transport,
    ).toEqual(own);
  });

  test("behaviors and params are carried when given, including an empty list", () => {
    const init = toInitOptions(
      params({ behaviors: [], behaviorParams: { a: { n: 1 } } }),
    );
    expect(init.behaviors).toEqual([]);
    expect(init.behaviorParams).toEqual({ a: { n: 1 } });
  });
});

describe("toInitOptions refuses meter quirks the merged version cannot have", () => {
  const refusal = (fn: () => unknown): RpcFailure => {
    try {
      fn();
    } catch (e) {
      return e as RpcFailure;
    }
    throw new Error("no refusal");
  };

  test("a decimal comma on OCPP 2.0.1 is invalid_params", () => {
    const e = refusal(() =>
      toInitOptions(
        params({ ocppVersion: "OCPP-2.0.1", meterValueDecimalSeparator: "," }),
      ),
    );
    expect(e).toBeInstanceOf(RpcFailure);
    expect(e.code).toBe("invalid_params");
    expect(e.message).toContain("OCPP 1.6 only");
  });

  test("an update to 2.x that keeps an existing decimal comma is refused too", () => {
    const e = refusal(() =>
      toInitOptions(
        params({ ocppVersion: "OCPP-2.0.1" }),
        existing({ ocppVersion: "OCPP-1.6J", meterValueDecimalSeparator: "," }),
      ),
    );
    expect(e.code).toBe("invalid_params");
  });

  test("a decimal comma on OCPP 1.6J and 1.6S is fine", () => {
    for (const ocppVersion of ["OCPP-1.6J", "OCPP-1.6S"]) {
      expect(
        toInitOptions(params({ ocppVersion, meterValueDecimalSeparator: "," }))
          .meterValueDecimalSeparator,
      ).toBe(",");
    }
  });

  test("empty meter values on OCPP 1.5 is refused", () => {
    const e = refusal(() =>
      toInitOptions(
        params({ ocppVersion: "OCPP-1.5", emptyMeterValues: true }),
      ),
    );
    expect(e.code).toBe("invalid_params");
  });
});

describe("toBasicAuth", () => {
  test("null clears the credentials", () => {
    expect(toBasicAuth(null, { username: "u", password: "p" })).toBeNull();
  });

  test("undefined keeps the existing credentials, or none", () => {
    expect(toBasicAuth(undefined, { username: "u", password: "p" })).toEqual({
      username: "u",
      password: "p",
    });
    expect(toBasicAuth(undefined)).toBeNull();
  });

  test("a new user and password replace the old", () => {
    expect(
      toBasicAuth(
        { username: "n", password: "np" },
        { username: "u", password: "p" },
      ),
    ).toEqual({ username: "n", password: "np" });
  });

  test("an update without a password keeps the stored one (write-only secret)", () => {
    expect(
      toBasicAuth({ username: "n" } as never, { username: "u", password: "p" }),
    ).toEqual({ username: "n", password: "p" });
  });

  test("an empty password also keeps the stored one", () => {
    expect(
      toBasicAuth(
        { username: "u", password: "" },
        { username: "u", password: "p" },
      ),
    ).toEqual({ username: "u", password: "p" });
  });

  test("no password and nothing stored gives no credentials at all", () => {
    expect(toBasicAuth({ username: "u" } as never)).toBeNull();
  });

  test("an empty password with nothing stored stays empty", () => {
    expect(toBasicAuth({ username: "u", password: "" })).toEqual({
      username: "u",
      password: "",
    });
  });
});

describe("refuseProfileOnSoap", () => {
  const profile = { disabledActions: ["ReserveNow"] };

  test("a profile on a SOAP version is refused", () => {
    expect(() =>
      refuseProfileOnSoap(
        params({ capabilityProfile: profile, ocppVersion: "OCPP-1.6S" }),
      ),
    ).toThrow("not supported for the OCPP SOAP versions");
  });

  test("the existing version counts when the update names none", () => {
    expect(() =>
      refuseProfileOnSoap(params({ capabilityProfile: profile }), "OCPP-1.6S"),
    ).toThrow(/SOAP/);
  });

  test("an OCPP-J version accepts a profile", () => {
    expect(() =>
      refuseProfileOnSoap(
        params({ capabilityProfile: profile, ocppVersion: "OCPP-2.0.1" }),
      ),
    ).not.toThrow();
    expect(() =>
      refuseProfileOnSoap(params({ capabilityProfile: profile })),
    ).not.toThrow();
  });

  test("a SOAP version without a profile is fine", () => {
    expect(() =>
      refuseProfileOnSoap(params({ ocppVersion: "OCPP-1.6S" })),
    ).not.toThrow();
  });
});
