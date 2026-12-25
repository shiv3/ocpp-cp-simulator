import { describe, expect, it } from "bun:test";

import {
  parseStoredTlsTrust,
  resolveTlsTrustCa,
  TLS_TRUST_MAX_ROOTS,
  TlsTrustError,
} from "../tlsTrust";

const A = "a".repeat(64);
const B = "b".repeat(64);
const pems: Record<string, string> = {
  [A]: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
  [B]: "-----BEGIN CERTIFICATE-----\nBBBB\n-----END CERTIFICATE-----",
};
const pemOf = (fp: string): string | null => pems[fp] ?? null;

describe("resolveTlsTrustCa (#1144)", () => {
  it("default adds nothing", () => {
    expect(resolveTlsTrustCa({ mode: "default" }, pemOf)).toBeUndefined();
  });

  it("default with roots is refused, not ignored", () => {
    expect(() =>
      resolveTlsTrustCa({ mode: "default", rootFingerprints: [A] }, pemOf),
    ).toThrow(TlsTrustError);
  });

  it("custom-only joins the selected roots in fingerprint order, once each", () => {
    const ca = resolveTlsTrustCa(
      { mode: "custom-only", rootFingerprints: [B, A, B] },
      pemOf,
    );
    expect(ca).toBe(`${pems[A]}${pems[B]}\n`);
    // The same selection in another order is the identical string.
    expect(
      resolveTlsTrustCa(
        { mode: "custom-only", rootFingerprints: [A, B] },
        pemOf,
      ),
    ).toBe(ca);
  });

  it("refuses an empty custom-only, an unknown root and too many roots", () => {
    expect(() => resolveTlsTrustCa({ mode: "custom-only" }, pemOf)).toThrow(
      /at least one/,
    );
    expect(() =>
      resolveTlsTrustCa(
        { mode: "custom-only", rootFingerprints: [A, "c".repeat(64)] },
        pemOf,
      ),
    ).toThrow(/not in the registry/);
    const many = Array.from({ length: TLS_TRUST_MAX_ROOTS + 1 }, (_, i) =>
      i.toString(16).padStart(64, "0"),
    );
    expect(() =>
      resolveTlsTrustCa({ mode: "custom-only", rootFingerprints: many }, pemOf),
    ).toThrow(/at most/);
  });
});

describe("parseStoredTlsTrust", () => {
  it("reads the stored JSON; no choice is NULL", () => {
    expect(parseStoredTlsTrust(null)).toBeUndefined();
    expect(parseStoredTlsTrust(undefined)).toBeUndefined();
    expect(parseStoredTlsTrust('{"mode":"default"}')).toEqual({
      mode: "default",
    });
    expect(
      parseStoredTlsTrust(`{"mode":"custom-only","rootFingerprints":["${A}"]}`),
    ).toEqual({ mode: "custom-only", rootFingerprints: [A] });
  });

  it.each([
    ["bad JSON", "{"],
    ["empty text", ""],
    ["an unknown mode", '{"mode":"other"}'],
    ["no mode", "{}"],
    ["a string", '"custom-only"'],
    ["an array", "[]"],
    ["custom-only without a list", '{"mode":"custom-only"}'],
    [
      "custom-only with an empty list",
      '{"mode":"custom-only","rootFingerprints":[]}',
    ],
    ["a list of non-strings", '{"mode":"custom-only","rootFingerprints":[1]}'],
    ["a list that is not a list", '{"mode":"default","rootFingerprints":"x"}'],
  ])("refuses %s instead of falling back to the default roots", (_n, raw) => {
    expect(() => parseStoredTlsTrust(raw)).toThrow(TlsTrustError);
  });
});
