import {
  RpcFailure,
  TLS_ROOT_IMPORT_MAX_CERTS,
  TLS_ROOT_MAX_STORED,
  type Params,
  type TlsRoot,
  type TlsRootImportResult,
} from "@ocpp-cp-simulator/contracts/index";
import {
  isOutsideValidity,
  parseTlsRootDer,
  parseTlsRootPem,
  TlsRootInputError,
  type ParsedTlsRoot,
} from "@ocpp-cp-simulator/core/cp/domain/security/tlsTrustRoot";
import type {
  StoredTlsRoot,
  TlsRootRepository,
} from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/TlsRootRepository";
import type { RuntimeSocketIoDeps } from "../socketServer";

/**
 * The shared TLS root registry (#1143): public CA certificates, by SHA-256
 * fingerprint. Nothing here changes how any charge point connects; #1144 lets a
 * charge point select roots from it.
 */

export function toWireRoot(root: StoredTlsRoot, now: Date): TlsRoot {
  return {
    fingerprint: root.fingerprint,
    subject: root.subject,
    issuer: root.issuer,
    notBefore: root.notBefore,
    notAfter: root.notAfter,
    selfSigned: root.selfSigned,
    expired: isOutsideValidity(root, now),
    createdAt: root.createdAt,
  };
}

export function listTlsRoots(deps: RuntimeSocketIoDeps): TlsRoot[] {
  const now = new Date();
  return deps.registry.tlsRoots.list().map((root) => toWireRoot(root, now));
}

export async function importTlsRoots(
  deps: RuntimeSocketIoDeps,
  params: Params<"tls_root.import">,
): Promise<TlsRootImportResult> {
  if ((params.pem === undefined) === (params.der === undefined)) {
    throw new RpcFailure("invalid_params", "give exactly one of pem and der");
  }
  let parsed: ParsedTlsRoot[];
  try {
    parsed =
      params.pem !== undefined
        ? await parseTlsRootPem(params.pem, {
            maxCerts: TLS_ROOT_IMPORT_MAX_CERTS,
          })
        : [await parseTlsRootDer(derBytes(params.der ?? ""))];
  } catch (err) {
    if (err instanceof TlsRootInputError) {
      throw new RpcFailure("invalid_params", err.message);
    }
    throw err;
  }
  // One fingerprint twice in the same call is one root.
  const unique = [...new Map(parsed.map((r) => [r.fingerprint, r])).values()];
  const repo: TlsRootRepository = deps.registry.tlsRoots;
  const fresh = unique.filter((r) => repo.get(r.fingerprint) === null);
  // Checked before any write, so a refused import stores nothing.
  if (repo.count() + fresh.length > TLS_ROOT_MAX_STORED) {
    throw new RpcFailure(
      "invalid_params",
      `at most ${TLS_ROOT_MAX_STORED} roots can be stored; delete some first`,
    );
  }
  const now = new Date();
  const createdAt = now.toISOString();
  const imported: TlsRoot[] = [];
  for (const root of fresh) {
    repo.add(root, createdAt);
    imported.push(toWireRoot({ ...root, createdAt }, now));
  }
  return {
    imported,
    duplicates: unique
      .filter((r) => !fresh.includes(r))
      .map((r) => r.fingerprint),
  };
}

export function deleteTlsRoot(
  deps: RuntimeSocketIoDeps,
  { fingerprint }: Params<"tls_root.delete">,
): { ok: true } {
  if (!deps.registry.tlsRoots.get(fingerprint)) {
    throw new RpcFailure("not_found", "");
  }
  // A root a charge point trusts cannot go: the charge point would restart
  // without it (or not at all). Name the charge points, so the operator can
  // change them first.
  const users = deps.registry.tlsRootReferences(fingerprint);
  if (users.length > 0) {
    throw new RpcFailure(
      "invalid_params",
      `the root is trusted by ${users.length} charge point(s): ${users
        .slice(0, 10)
        .join(
          ", ",
        )}${users.length > 10 ? ", ..." : ""}; change their tlsTrust first`,
    );
  }
  deps.registry.tlsRoots.delete(fingerprint);
  return { ok: true };
}

function derBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  if (clean === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new TlsRootInputError("malformed DER: invalid base64");
  }
  return Buffer.from(clean, "base64");
}

type TlsRootCall =
  | { method: "tls_root.list" }
  | { method: "tls_root.import"; params: Params<"tls_root.import"> }
  | { method: "tls_root.delete"; params: Params<"tls_root.delete"> };

/** One entry for the three `tls_root.*` methods. */
export async function tlsRootRpc(deps: RuntimeSocketIoDeps, call: TlsRootCall) {
  switch (call.method) {
    case "tls_root.list":
      return listTlsRoots(deps);
    case "tls_root.import":
      return importTlsRoots(deps, call.params);
    case "tls_root.delete":
      return deleteTlsRoot(deps, call.params);
  }
}
