import "reflect-metadata";
import { describe, expect, it } from "vitest";

import type { StoredCertificate } from "../../persistence/CertificateRepository";
import {
  isRootCertificateUse,
  isSignedCertificateUse,
  ROOT_CERTIFICATE_USES,
  SIGNED_CERTIFICATE_USES,
  V2G_CERTIFICATE_USES,
} from "../certificateUse";
import {
  hierarchyRootUse,
  isHashData,
  isPromiseLike,
  normalizeHashData,
  rowToEntry,
  subjectOf,
} from "../certificateStoreRows";

const hash = {
  hashAlgorithm: "SHA256",
  issuerNameHash: "aa",
  issuerKeyHash: "bb",
  serialNumber: "00AB",
} as const;

function row(
  over: Omit<Partial<StoredCertificate>, "body"> & { body: unknown },
): StoredCertificate {
  return {
    seq: 4,
    kind: "root",
    use: "CsmsRootCertificate",
    installedAt: "2026-01-01T00:00:00Z",
    ...over,
    body: typeof over.body === "string" ? over.body : JSON.stringify(over.body),
  };
}

describe("certificate uses", () => {
  it("recognises exactly the root and the signed uses", () => {
    for (const use of ROOT_CERTIFICATE_USES) {
      expect(isRootCertificateUse(use)).toBe(true);
      expect(isSignedCertificateUse(use)).toBe(false);
    }
    for (const use of SIGNED_CERTIFICATE_USES) {
      expect(isSignedCertificateUse(use)).toBe(true);
      expect(isRootCertificateUse(use)).toBe(false);
    }
    expect(isRootCertificateUse("V2GCertificateChain")).toBe(false);
    expect(isRootCertificateUse(undefined)).toBe(false);
    expect(isSignedCertificateUse(7)).toBe(false);
  });

  it("lists the V2G certificates a V2GCertificateChain query returns (M03.FR.05)", () => {
    expect(V2G_CERTIFICATE_USES).toEqual([
      "V2GCertificate",
      "V2G20Certificate",
    ]);
  });

  it("anchors a charging station certificate in the CSMS root and V2G ones in the V2G root", () => {
    expect(hierarchyRootUse("ChargingStationCertificate")).toBe(
      "CsmsRootCertificate",
    );
    expect(hierarchyRootUse("V2GCertificate")).toBe("V2GRootCertificate");
    expect(hierarchyRootUse("V2G20Certificate")).toBe("V2GRootCertificate");
  });
});

describe("isHashData / normalizeHashData", () => {
  it("accepts a SHA256 hash data object and nothing else", () => {
    expect(isHashData(hash)).toBe(true);
    expect(isHashData({ ...hash, hashAlgorithm: "SHA384" })).toBe(false);
    expect(isHashData({ ...hash, issuerKeyHash: 1 })).toBe(false);
    expect(isHashData({ hashAlgorithm: "SHA256" })).toBe(false);
    expect(isHashData(null)).toBe(false);
    expect(isHashData("x")).toBe(false);
  });

  it("reads an older row's serialNumber in the current form: lower case, no leading zeroes", () => {
    expect(normalizeHashData(hash).serialNumber).toBe("ab");
    expect(
      normalizeHashData({ ...hash, serialNumber: "000" }).serialNumber,
    ).toBe("0");
  });
});

describe("rowToEntry", () => {
  it("decodes a root row, normalising its hash data", () => {
    const entry = rowToEntry(row({ body: { pem: "PEM", hashData: hash } }));
    expect(entry).toEqual({
      kind: "root",
      seq: 4,
      value: {
        use: "CsmsRootCertificate",
        pem: "PEM",
        hashData: { ...hash, serialNumber: "ab" },
        installedAt: "2026-01-01T00:00:00Z",
      },
    });
  });

  it("decodes a chain row with one hash data per certificate", () => {
    const entry = rowToEntry(
      row({
        kind: "chain",
        use: "V2GCertificate",
        body: { pems: ["A", "B"], hashData: [hash, hash] },
      }),
    );
    expect(entry?.kind).toBe("chain");
    expect(entry?.kind === "chain" && entry.value.pems).toEqual(["A", "B"]);
    expect(entry?.kind === "chain" && entry.value.storedAt).toBe(
      "2026-01-01T00:00:00Z",
    );
  });

  it.each([
    ["a body that is not JSON", row({ body: "{not json" })],
    ["a body that is not an object", row({ body: "7" })],
    ["a null body", row({ body: "null" })],
    ["a root without a pem", row({ body: { hashData: hash } })],
    [
      "a root with bad hash data",
      row({ body: { pem: "P", hashData: { hashAlgorithm: "MD5" } } }),
    ],
    [
      "a root of an unknown use",
      row({ use: "Nope", body: { pem: "P", hashData: hash } }),
    ],
    [
      "a root row with a signed use",
      row({ use: "V2GCertificate", body: { pem: "P", hashData: hash } }),
    ],
    [
      "an unknown kind",
      row({ kind: "other", body: { pem: "P", hashData: hash } }),
    ],
    [
      "an empty chain",
      row({
        kind: "chain",
        use: "V2GCertificate",
        body: { pems: [], hashData: [] },
      }),
    ],
    [
      "a chain whose hash data count differs",
      row({
        kind: "chain",
        use: "V2GCertificate",
        body: { pems: ["A", "B"], hashData: [hash] },
      }),
    ],
    [
      "a chain with a non-string pem",
      row({
        kind: "chain",
        use: "V2GCertificate",
        body: { pems: ["A", 1], hashData: [hash, hash] },
      }),
    ],
    [
      "a chain of a root use",
      row({
        kind: "chain",
        use: "CsmsRootCertificate",
        body: { pems: ["A"], hashData: [hash] },
      }),
    ],
  ])("drops %s", (_label, r) => {
    expect(rowToEntry(r)).toBeNull();
  });
});

describe("subjectOf / isPromiseLike", () => {
  it("is undefined for a PEM that does not parse", () => {
    expect(subjectOf("not a certificate")).toBeUndefined();
  });

  it("recognises thenables", () => {
    expect(isPromiseLike(Promise.resolve())).toBe(true);
    expect(isPromiseLike({ then: () => {} })).toBe(true);
    expect(isPromiseLike({})).toBe(false);
    expect(isPromiseLike(null)).toBe(false);
    expect(isPromiseLike(undefined)).toBe(false);
  });
});
