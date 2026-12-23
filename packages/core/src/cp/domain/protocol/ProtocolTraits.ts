import {
  OCPP_1_2,
  OCPP_1_5,
  OCPP_1_6,
  OCPP_1_6_SOAP,
  OCPP_2_0_1,
  OCPP_2_1,
  parseOcppVersion,
  type OcppVersion,
} from "../types/OcppVersion";

/**
 * Named protocol rules that differ between OCPP versions (ARCH-02).
 *
 * Each member is one rule that domain and application code today expresses
 * as an anonymous conditional on the version string (`isOcpp2Version(...)`,
 * `ocppVersion === ...`). The value per version lives in one table below, with
 * the specification clause in the comment, so that a new version or dialect
 * is a new table row instead of an audit of every conditional.
 *
 * Data and small pure values only: no transport import, no behaviour. This
 * first step adds the table; no call site reads it yet.
 */
export interface ProtocolTraits {
  /**
   * The CSMS assigns the transaction id in its answer to the start message,
   * so until that answer arrives the station holds a placeholder id and a
   * stop requested meanwhile waits for the start.
   * 1.6 §6.46 StartTransaction.conf: "the transaction id supplied by the
   * Central System". 2.x E01.FR.08: the Charging Station generates it.
   * Today: `application/engine/behaviors/transactionStart.ts`
   * (`startUnanswered`, `deferStops`).
   */
  readonly transactionIdFromCsms: boolean;

  /**
   * An Authorize request waits behind other outbound CALLs, so its answer
   * timeout is armed when it is written, not when it is queued.
   * OCPP-J 2.0.1 Part 4 §4.1.1 Synchronicity (one CALL at a time per
   * connection), #708, #762.
   * Today: `domain/charge-point/AuthorizationFlow.ts` (`queued`).
   */
  readonly authorizeQueuedBehindCalls: boolean;

  /**
   * The longest `idToken` / `parentId` the station carries.
   * 1.6 §7.28 IdToken is CiString20Type (1.2, 1.5 and 1.6S alike); 2.0.1
   * IdTokenType.idToken is identifierString [0..36]; 2.1 [0..255].
   * Today: `domain/auth/AuthorizationCacheSeed.ts` (`idTokenMaxLength`).
   */
  readonly idTokenMaxLength: number;

  /**
   * A connector whose transaction is already running does not arm the
   * connection timeout: it waits in Preparing for the start answer (#527).
   * 1.6 §9.1.6 ConnectionTimeOut. On 2.x the setting is
   * TxCtrlr.EVConnectionTimeOut, which targets exactly a transaction started
   * before the cable is plugged in.
   * Today: `domain/charge-point/ConnectionTimeouts.ts`
   * (`holdsConnectionTimeout`).
   */
  readonly runningTransactionHoldsConnectionTimeout: boolean;

  /**
   * When the connection timeout elapses on a connector whose transaction is
   * running, the transaction is ended (stoppedReason Timeout).
   * 2.x E03.FR.05. 1.6 keeps the B6 Preparing to Finishing move instead.
   * Today: `domain/charge-point/ConnectionTimeouts.ts` (`start`).
   */
  readonly connectionTimeoutEndsTransaction: boolean;
}

const OCPP_1X_TRAITS: ProtocolTraits = Object.freeze({
  transactionIdFromCsms: true,
  authorizeQueuedBehindCalls: false,
  idTokenMaxLength: 20,
  runningTransactionHoldsConnectionTimeout: true,
  connectionTimeoutEndsTransaction: false,
});

const OCPP_2_0_1_TRAITS: ProtocolTraits = Object.freeze({
  transactionIdFromCsms: false,
  authorizeQueuedBehindCalls: true,
  idTokenMaxLength: 36,
  runningTransactionHoldsConnectionTimeout: false,
  connectionTimeoutEndsTransaction: true,
});

const OCPP_2_1_TRAITS: ProtocolTraits = Object.freeze({
  ...OCPP_2_0_1_TRAITS,
  idTokenMaxLength: 255,
});

/** One frozen traits object per supported version. */
export const PROTOCOL_TRAITS: Readonly<Record<OcppVersion, ProtocolTraits>> =
  Object.freeze({
    [OCPP_1_2]: OCPP_1X_TRAITS,
    [OCPP_1_5]: OCPP_1X_TRAITS,
    [OCPP_1_6]: OCPP_1X_TRAITS,
    [OCPP_1_6_SOAP]: OCPP_1X_TRAITS,
    [OCPP_2_0_1]: OCPP_2_0_1_TRAITS,
    [OCPP_2_1]: OCPP_2_1_TRAITS,
  });

/**
 * The traits of `ocppVersion`. Unknown strings resolve like
 * `parseOcppVersion` does (the legacy 1.6J fallback).
 */
export function protocolTraitsFor(ocppVersion: string): ProtocolTraits {
  return PROTOCOL_TRAITS[parseOcppVersion(ocppVersion)];
}
