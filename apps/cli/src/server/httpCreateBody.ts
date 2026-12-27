import type { ChargePointInitOptions } from "../types";
import {
  checkSoapConsistency,
  isRecord,
  readBehaviors,
  readBootNotification,
  readCapabilities,
  readConnectors,
  readEndpoint,
  readFlags,
  readIdentity,
  readIdTagPool,
  readLabels,
  readOcppIdentity,
  readOcppVersion,
  readSecurity,
  readTls,
  readTopology,
  readTransport,
  readUrlDistribution,
  readVendorModel,
} from "./httpCreateBodyFields";

export interface ParseCreateBodyOptions {
  /**
   * The daemon has a SOAP public base (`--soap-public-base-url` or a
   * `--soap-tunnel`) and the registry derives a missing callback URL from it
   * at instantiation, so a SOAP body without one is complete (#183).
   */
  readonly soapCallbackUrlDerivable?: boolean;
}

export function parseCreateBody(
  body: unknown,
  opts: ParseCreateBodyOptions = {},
): ChargePointInitOptions {
  if (!isRecord(body)) throw new Error("body must be an object");
  const { cpId, wsUrl, supervisionUrls } = readIdentity(body);
  const urlDistribution = readUrlDistribution(body);
  const transport = readTransport(body);
  const { centralSystemUrl, soapCallbackUrl, soapPath } = readEndpoint(
    body,
    wsUrl,
  );
  const connectors = readConnectors(body);
  const { vendor, model } = readVendorModel(body);
  const ocppVersion = readOcppVersion(body);
  checkSoapConsistency(
    ocppVersion,
    opts,
    soapCallbackUrl,
    supervisionUrls,
    transport,
  );
  const { idTags, idTagTypes, idTagFile, idTagDistribution } =
    readIdTagPool(body);
  const { basicAuth, securityProfile } = readSecurity(body);
  const {
    authorizationKey,
    cpoName,
    txUpdatedMeterValues,
    inboundValidation,
    reservationAuthorizeIdTag,
    meterValueDecimalSeparator,
    emptyMeterValues,
    bootOnReconnect,
  } = readFlags(body);
  const { capabilityProfile, chargerCapabilities, modem } =
    readCapabilities(body);
  const { tlsCaPath, tlsTrust, tlsCertPath, tlsKeyPath, tls } = readTls(body);
  const bootNotification = readBootNotification(body);
  const { behaviors, behaviorParams } = readBehaviors(body);
  const labels = readLabels(body);
  const ocppIdentity = readOcppIdentity(body);
  return {
    cpId,
    wsUrl,
    centralSystemUrl,
    connectors,
    vendor,
    model,
    basicAuth,
    ocppVersion,
    ...(ocppIdentity !== undefined ? { ocppIdentity } : {}),
    ...(soapCallbackUrl ? { soapCallbackUrl } : {}),
    ...(soapPath ? { soapPath } : {}),
    ...(supervisionUrls && supervisionUrls.length > 1
      ? { supervisionUrls }
      : {}),
    ...(urlDistribution ? { urlDistribution } : {}),
    ...(transport ? { transport } : {}),
    ...(idTags ? { idTags } : {}),
    ...(idTagTypes ? { idTagTypes } : {}),
    ...(idTagFile ? { idTagFile } : {}),
    ...(idTagDistribution ? { idTagDistribution } : {}),
    securityProfile,
    authorizationKey,
    cpoName,
    ...(txUpdatedMeterValues !== undefined ? { txUpdatedMeterValues } : {}),
    ...(inboundValidation ? { inboundValidation } : {}),
    ...(reservationAuthorizeIdTag !== undefined
      ? { reservationAuthorizeIdTag }
      : {}),
    ...(meterValueDecimalSeparator !== undefined
      ? { meterValueDecimalSeparator }
      : {}),
    ...(emptyMeterValues !== undefined ? { emptyMeterValues } : {}),
    ...(bootOnReconnect !== undefined ? { bootOnReconnect } : {}),
    ...(capabilityProfile ? { capabilityProfile } : {}),
    ...(chargerCapabilities ? { chargerCapabilities } : {}),
    ...readTopology(body, connectors),
    ...(modem ? { modem } : {}),
    tls,
    tlsCaPath,
    ...(tlsTrust ? { tlsTrust } : {}),
    tlsCertPath,
    tlsKeyPath,
    ...(bootNotification ? { bootNotification } : {}),
    ...(labels !== undefined ? { labels } : {}),
    ...(behaviors !== undefined ? { behaviors } : {}),
    ...(behaviorParams !== undefined ? { behaviorParams } : {}),
  };
}
