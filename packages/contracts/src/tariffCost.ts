import { z } from "zod";

/**
 * What an OCPP 2.x station shows its driver about tariff and cost
 * (2.0.1 Part 2 block I, I01-I06). The simulator computes no price: every
 * value is what the CSMS sent, kept per transaction so a tester can see
 * which tariff text and which cost arrived, and when.
 */

/** Where the tariff text on display came from. */
export const TARIFF_SOURCES = [
  /** I01: `idTokenInfo.personalMessage` of the AuthorizeResponse. */
  "Authorize",
  /** I01: `idTokenInfo.personalMessage` of a TransactionEventResponse. */
  "TransactionEvent",
  /** I06: `updatedPersonalMessage` of a TransactionEventResponse. */
  "UpdatedPersonalMessage",
  /** I04: TariffCostCtrlr.TariffFallbackMessage, for a transaction that
   *  started without a driver-specific tariff. */
  "TariffFallbackMessage",
] as const;
export type TariffSource = (typeof TARIFF_SOURCES)[number];

/** Where the running cost on display came from (I02). */
export const RUNNING_COST_SOURCES = [
  "CostUpdated",
  "TransactionEvent",
] as const;
export type RunningCostSource = (typeof RUNNING_COST_SOURCES)[number];

/** A `MessageContentType` the CSMS sent, with its origin. */
export interface TariffMessage {
  /** `MessageFormatEnumType` as sent (ASCII, HTML, URI, UTF8; 2.1 QRCODE). */
  readonly format: string;
  readonly language?: string;
  readonly content: string;
  readonly source: TariffSource;
  /** ISO 8601 instant the station received it. */
  readonly at: string;
}

export interface RunningCost {
  /** `totalCost` as sent, in the station's currency. */
  readonly amount: number;
  readonly source: RunningCostSource;
  readonly at: string;
  /** TariffCostCtrlr.Currency when the station publishes it. */
  readonly currency?: string;
}

export interface FinalCost {
  /** `totalCost` of the TransactionEventResponse to the Ended event (I03). */
  readonly amount: number;
  readonly at: string;
  /**
   * The Ended event was queued while offline (`offline: true`): the driver
   * has likely left, so a real station would not show it (I03.FR.03).
   */
  readonly stoppedOffline: boolean;
  /** TariffCostCtrlr.Currency when the station publishes it. */
  readonly currency?: string;
}

/** The tariff and cost of one transaction, as the station shows them. */
export interface TariffCostView {
  /** The 2.x transaction id (`transactionInfo.transactionId`). */
  readonly transactionId: string;
  /** The tariff text on display: the latest one received. */
  readonly tariff: TariffMessage | null;
  /** The latest running cost (CostUpdated or an Updated answer). */
  readonly runningCost: RunningCost | null;
  /** The final cost, once the Ended event was answered with `totalCost`. */
  readonly finalCost: FinalCost | null;
  /**
   * I05: TariffCostCtrlr.TotalCostFallbackMessage, shown because the
   * transaction ended while the station was offline. Absent otherwise.
   */
  readonly totalCostFallback?: {
    readonly content: string;
    readonly at: string;
  };
}

const messageSchema = z
  .object({
    format: z.string().max(64),
    language: z.string().max(64).optional(),
    content: z.string().max(4096),
    source: z.enum(TARIFF_SOURCES),
    at: z.string().max(64),
  })
  .strict();

/** {@link TariffCostView} on the control-plane wire. */
export const tariffCostViewSchema = z
  .object({
    transactionId: z.string().max(64),
    tariff: messageSchema.nullable(),
    runningCost: z
      .object({
        amount: z.number(),
        source: z.enum(RUNNING_COST_SOURCES),
        at: z.string().max(64),
        currency: z.string().max(3).optional(),
      })
      .strict()
      .nullable(),
    finalCost: z
      .object({
        amount: z.number(),
        at: z.string().max(64),
        stoppedOffline: z.boolean(),
        currency: z.string().max(3).optional(),
      })
      .strict()
      .nullable(),
    totalCostFallback: z
      .object({ content: z.string().max(255), at: z.string().max(64) })
      .strict()
      .optional(),
  })
  .strict();

/** What changed in a `tariff_cost` event. */
export const TARIFF_COST_CHANGES = [
  "tariff",
  "runningCost",
  "finalCost",
  /** A CostUpdated named a transaction the station does not know. */
  "unknownTransaction",
  /** I05: the total-cost fallback message is shown. */
  "totalCostFallback",
] as const;
export type TariffCostChangeKind = (typeof TARIFF_COST_CHANGES)[number];
