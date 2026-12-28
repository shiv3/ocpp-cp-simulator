import "reflect-metadata";
import * as x509 from "@peculiar/x509";

import type {
  DeleteCertificateRequest as DeleteCertificateRequestV16,
  DeleteCertificateResponse as DeleteCertificateResponseV16,
  GetInstalledCertificateIdsRequest as GetInstalledCertificateIdsRequestV16,
  GetInstalledCertificateIdsResponse as GetInstalledCertificateIdsResponseV16,
  InstallCertificateRequest as InstallCertificateRequestV16,
  InstallCertificateResponse as InstallCertificateResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import {
  isCertificateInBundle,
  type CertificateHashData,
} from "../../../../domain/security/certificateHash";
import { LogType } from "../../../../shared/Logger";
import { rootUseFromV16, rootUseToV16 } from "../../certificateUseMapping";
import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import { payloadGuard } from "../../../../shared/ocppPayloads";

const isValidDeleteCertificateRequestV16 = payloadGuard(
  "1.6",
  "DeleteCertificate",
  "request",
);
const isValidGetInstalledCertificateIdsRequestV16 = payloadGuard(
  "1.6",
  "GetInstalledCertificateIds",
  "request",
);
const isValidInstallCertificateRequestV16 = payloadGuard(
  "1.6",
  "InstallCertificate",
  "request",
);

x509.cryptoProvider.set(globalThis.crypto as Crypto);

/**
 * §2 InstallCertificate.req (OCPP 1.6 Security Whitepaper): stores a root
 * certificate (CentralSystemRootCertificate / ManufacturerRootCertificate)
 * for later use validating the CSMS or a firmware signer. `Rejected`
 * covers both a malformed/unparseable PEM and a full certificate store
 * (M05.FR.03 / M05.FR.06); `Failed` a certificate the state database
 * refused (M05.FR.04). The store hashes the certificate at install time,
 * so this handler is async.
 */
export class InstallCertificateHandler implements CallHandler<
  InstallCertificateRequestV16,
  InstallCertificateResponseV16
> {
  async handle(
    payload: InstallCertificateRequestV16,
    context: HandlerContext,
  ): Promise<InstallCertificateResponseV16> {
    const use = isValidInstallCertificateRequestV16(payload)
      ? rootUseFromV16(payload.certificateType)
      : undefined;
    if (!use) {
      context.logger.warn(
        "InstallCertificate rejected: invalid request payload",
        LogType.OCPP,
      );
      return { status: "Rejected" };
    }

    try {
      // Structural validation only; throws on malformed PEM.
      new x509.X509Certificate(payload.certificate);
    } catch {
      context.logger.warn(
        "InstallCertificate rejected: malformed certificate",
        LogType.OCPP,
      );
      return { status: "Rejected" };
    }

    const maxLength =
      context.chargePoint.configuration.certificateStoreMaxLength();
    const outcome =
      await context.chargePoint.certificateStore.installRootCertificate(
        use,
        payload.certificate,
        { maxEntries: maxLength },
      );
    switch (outcome.status) {
      case "Installed":
        context.logger.info(
          `InstallCertificate accepted: type=${payload.certificateType}`,
          LogType.OCPP,
        );
        return { status: "Accepted" };
      case "StoreFull":
        context.logger.warn(
          `InstallCertificate rejected: store at CertificateStoreMaxLength (${maxLength})`,
          LogType.OCPP,
        );
        return { status: "Rejected" };
      case "Malformed":
        context.logger.warn(
          "InstallCertificate rejected: malformed certificate",
          LogType.OCPP,
        );
        return { status: "Rejected" };
      case "PersistFailed":
        context.logger.error(
          "InstallCertificate failed: the certificate could not be saved",
          LogType.OCPP,
        );
        return { status: "Failed" };
    }
  }
}

/**
 * §2 GetInstalledCertificateIds.req: reports `certificateHashData` for
 * every stored root cert matching the requested `certificateType`
 * (M03.FR.02 NotFound / M03.FR.03-04 Accepted). The hash data was
 * computed at install time.
 */
export class GetInstalledCertificateIdsHandler implements CallHandler<
  GetInstalledCertificateIdsRequestV16,
  GetInstalledCertificateIdsResponseV16
> {
  async handle(
    payload: GetInstalledCertificateIdsRequestV16,
    context: HandlerContext,
  ): Promise<GetInstalledCertificateIdsResponseV16> {
    const use = isValidGetInstalledCertificateIdsRequestV16(payload)
      ? rootUseFromV16(payload.certificateType)
      : undefined;
    if (!use) {
      context.logger.warn(
        "GetInstalledCertificateIds: invalid request payload",
        LogType.OCPP,
      );
      return { status: "NotFound" };
    }

    // After any install dispatched before this query (CertificateStore
    // runs its operations one at a time).
    const store = context.chargePoint.certificateStore;
    const matches = await store.runExclusive(() =>
      store.listRootCertificates([use]),
    );

    if (matches.length === 0) {
      context.logger.info(
        `GetInstalledCertificateIds: no stored certs of type=${payload.certificateType}`,
        LogType.OCPP,
      );
      return { status: "NotFound" };
    }

    const certificateHashData = matches.map((cert) => ({
      ...cert.hashData,
    })) as [CertificateHashData, ...CertificateHashData[]];

    context.logger.info(
      `GetInstalledCertificateIds: returning ${certificateHashData.length} entr${
        certificateHashData.length === 1 ? "y" : "ies"
      } for type=${payload.certificateType}`,
      LogType.OCPP,
    );
    return { status: "Accepted", certificateHashData };
  }
}

/**
 * §2 DeleteCertificate.req: matches the request's `certificateHashData`
 * against every stored root cert (across both types — the request itself
 * carries no `certificateType`) and deletes on the first match. Signed
 * chains are outside the 1.6 scope: their hashes answer NotFound, which
 * also keeps the Charge Point Certificate undeletable (M04.FR.05). A
 * CentralSystemRootCertificate that validates the current connection (one
 * of the `--tls-ca` certificates of a `wss://` connection, narrowed to the
 * root that ended the server's chain where the transport can read it, #563)
 * answers Failed and stays installed (M04.FR.06, #537).
 */
export class DeleteCertificateHandler implements CallHandler<
  DeleteCertificateRequestV16,
  DeleteCertificateResponseV16
> {
  async handle(
    payload: DeleteCertificateRequestV16,
    context: HandlerContext,
  ): Promise<DeleteCertificateResponseV16> {
    if (!isValidDeleteCertificateRequestV16(payload)) {
      context.logger.warn(
        "DeleteCertificate: invalid request payload",
        LogType.OCPP,
      );
      return { status: "Failed" };
    }

    const store = context.chargePoint.certificateStore;
    const trustAnchors = context.chargePoint.connectionTrustAnchorsPem();
    // One store operation: the root checked is the root deleted.
    const deleted = await store.runExclusive(() => {
      const root = store.findRootCertificate(payload.certificateHashData);
      if (
        root?.use === "CsmsRootCertificate" &&
        trustAnchors !== undefined &&
        isCertificateInBundle(root.pem, trustAnchors)
      ) {
        return "InUse" as const;
      }
      return store.deleteRootCertificate(payload.certificateHashData);
    });
    if (deleted === "InUse") {
      context.logger.warn(
        "DeleteCertificate refused: the CentralSystemRootCertificate validates the current connection (M04.FR.06)",
        LogType.OCPP,
      );
      return { status: "Failed" };
    }
    if (deleted) {
      context.logger.info(
        `DeleteCertificate accepted: removed type=${rootUseToV16(deleted.use) ?? deleted.use}`,
        LogType.OCPP,
      );
      return { status: "Accepted" };
    }

    context.logger.info(
      "DeleteCertificate: no stored cert matched the given hash data",
      LogType.OCPP,
    );
    return { status: "NotFound" };
  }
}
