import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTlsFromPaths, restoreTlsFromPaths } from "../registry/tlsPaths";

const dir = mkdtempSync(join(tmpdir(), "tls-paths-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function pem(name: string, mode = 0o600): string {
  const path = join(dir, name);
  writeFileSync(path, `PEM:${name}`);
  chmodSync(path, mode);
  return path;
}

let stderr = "";
const realWrite = process.stderr.write;
beforeEach(() => {
  stderr = "";
  process.stderr.write = ((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
});
afterEach(() => {
  process.stderr.write = realWrite;
});

const paths = (extra: object = {}) => ({
  cpId: "CP1",
  tlsCaPath: null,
  tlsCertPath: null,
  tlsKeyPath: null,
  ...extra,
});

describe("readTlsFromPaths", () => {
  it("is undefined when no path is stored", () => {
    expect(readTlsFromPaths({}, paths())).toBeUndefined();
  });
  it("reads each stored file into its field", () => {
    expect(
      readTlsFromPaths(
        {},
        paths({
          tlsCaPath: pem("ca.pem"),
          tlsCertPath: pem("cert.pem"),
          tlsKeyPath: pem("key.pem"),
        }),
      ),
    ).toEqual({ ca: "PEM:ca.pem", cert: "PEM:cert.pem", key: "PEM:key.pem" });
  });
  it("only the stored files appear", () => {
    expect(
      readTlsFromPaths({}, paths({ tlsCaPath: pem("only-ca.pem") })),
    ).toEqual({ ca: "PEM:only-ca.pem" });
  });
  it("refuses a missing file and names the charge point, the flag and the path", () => {
    const missing = join(dir, "nope.pem");
    expect(() => readTlsFromPaths({}, paths({ tlsCertPath: missing }))).toThrow(
      `Refusing to restore CP "CP1": failed to read --tls-cert file '${missing}'`,
    );
  });
  it("refuses a group-readable key unless the override is set", () => {
    const key = pem("loose.pem", 0o640);
    expect(() => readTlsFromPaths({}, paths({ tlsKeyPath: key }))).toThrow(
      "--insecure-tls-key-perms",
    );
  });
  it("with the override it proceeds and warns on stderr", () => {
    const key = pem("loose2.pem", 0o644);
    expect(
      readTlsFromPaths(
        { allowInsecureTlsKeyPerms: true },
        paths({ tlsKeyPath: key }),
      ),
    ).toEqual({ key: "PEM:loose2.pem" });
    expect(stderr).toContain("proceeding because --insecure-tls-key-perms");
  });
  it("a tight key does not warn", () => {
    readTlsFromPaths({}, paths({ tlsKeyPath: pem("tight.pem", 0o600) }));
    expect(stderr).toBe("");
  });
});

describe("restoreTlsFromPaths", () => {
  const row = (extra: object = {}) =>
    ({
      cp_id: "CP9",
      authorization_key: null,
      tls_ca_path: null,
      tls_cert_path: null,
      tls_key_path: null,
      ...extra,
    }) as never;

  it.each([1, 2] as const)(
    "refuses security profile %i without an authorization key",
    (profile) => {
      expect(() => restoreTlsFromPaths({}, row(), profile)).toThrow(
        `securityProfile ${profile}: authorizationKey is required`,
      );
    },
  );
  it("accepts profile 1 or 2 with a key and reads no files", () => {
    expect(
      restoreTlsFromPaths({}, row({ authorization_key: "k" }), 2),
    ).toBeUndefined();
  });
  it("refuses profile 3 unless both the certificate and the key are stored", () => {
    for (const extra of [{}, { tls_cert_path: "c" }, { tls_key_path: "k" }]) {
      expect(() => restoreTlsFromPaths({}, row(extra), 3)).toThrow(
        "securityProfile 3: tlsCertPath and tlsKeyPath are required for mTLS",
      );
    }
  });
  it("profile 3 with both paths reads them", () => {
    expect(
      restoreTlsFromPaths(
        {},
        row({
          tls_cert_path: pem("c3.pem"),
          tls_key_path: pem("k3.pem"),
        }),
        3,
      ),
    ).toEqual({ cert: "PEM:c3.pem", key: "PEM:k3.pem" });
  });
  it("profile 0 or none restores whatever files are stored", () => {
    expect(restoreTlsFromPaths({}, row(), undefined)).toBeUndefined();
    expect(restoreTlsFromPaths({}, row(), 0)).toBeUndefined();
    expect(
      restoreTlsFromPaths({}, row({ tls_ca_path: pem("ca0.pem") }), 0),
    ).toEqual({ ca: "PEM:ca0.pem" });
  });
});
