import type {
  TariffCostChangeKind,
  TariffCostView,
  TariffMessage,
  TariffSource,
} from "@ocpp-cp-simulator/contracts/tariffCost";
import type { EventEmitter } from "../../shared/EventEmitter";
import { LogType, type Logger } from "../../shared/Logger";
import {
  connectorShowing,
  noteAuthorizeTariff,
  showView,
  shownView,
  takeAuthorizeTariff,
} from "../../../station-kernel/tariffCost";
import type { Connector } from "../connector/Connector";
import type { StationState } from "../services/StationState";
import type { ChargePointEvents } from "./ChargePointEvents";

/** `MessageContentType` of 2.0.1 and 2.1, as far as the display reads it. */
export interface MessageContentLike {
  readonly format: string;
  readonly language?: string;
  readonly content: string;
}

/** The parts of a TransactionEvent exchange the display reads. */
export interface TransactionEventExchange {
  readonly request: {
    readonly eventType: string;
    readonly offline?: boolean;
    readonly transactionInfo: { readonly transactionId: string };
  };
  readonly response: {
    readonly totalCost?: number;
    readonly idTokenInfo?: { readonly personalMessage?: MessageContentLike };
    readonly updatedPersonalMessage?: MessageContentLike;
  };
}

export interface TariffCostDisplayHost {
  readonly connectors: () => Map<number, Connector>;
  readonly events: () => EventEmitter<ChargePointEvents>;
  readonly nowDate: () => Date;
  readonly logger: () => Logger;
  readonly stationState: () => StationState;
}

/**
 * What an OCPP 2.x station shows its driver about tariff and cost (Part 2
 * block I). It computes no price: it keeps, per transaction, what the CSMS
 * sent:
 *
 * - the tariff text, `idTokenInfo.personalMessage` of the AuthorizeResponse
 *   (I01.FR.03) or of a TransactionEventResponse, replaced by a later
 *   `updatedPersonalMessage` (I06.FR.03);
 * - the running cost, from CostUpdated (I02.FR.03) or the `totalCost` of a
 *   TransactionEventResponse to a Started / Updated event (I02.FR.04);
 * - the final cost, the `totalCost` answering the Ended event (I03.FR.03).
 *
 * A connector keeps showing its last transaction after it ended, so the final
 * cost stays readable until the next transaction starts there. The running
 * transaction's view is also written onto it (`Transaction.tariffCost`), which
 * persists it with the transaction.
 */
export class TariffCostDisplay {
  constructor(private readonly host: TariffCostDisplayHost) {}

  /** The `tariffCost` slice: the transaction each connector shows, running or
   *  last ended, and I01's Authorize tariffs until a transaction of the token
   *  takes them. */
  private get state(): StationState {
    return this.host.stationState();
  }

  private setShown(connectorId: number, view: TariffCostView | undefined) {
    this.state.put(
      "tariffCost",
      showView(this.state.get("tariffCost"), connectorId, view),
    );
  }

  /**
   * Follow the transactions: a start drops the previous transaction's view
   * (or takes its Authorize tariff), a stop keeps the ended one on display,
   * so the answer to its Ended event finds it after the connector is
   * cleared. Called once by the charge point's constructor.
   */
  wire(): void {
    const events = this.host.events();
    events.on("transactionStarted", ({ connectorId }) => {
      this.view(connectorId);
    });
    events.on("transactionStopped", ({ connectorId }) => {
      const transactionId = this.host.connectors().get(connectorId)
        ?.transaction?.cpTransactionId;
      if (transactionId === undefined) return;
      if (this.view(connectorId) === null) {
        this.setShown(connectorId, emptyView(transactionId));
      }
    });
  }

  /** What `connectorId` shows: its 2.x transaction, else the last one. */
  view(connectorId: number): TariffCostView | null {
    const connector = this.host.connectors().get(connectorId);
    const transaction = connector?.transaction;
    const transactionId = transaction?.cpTransactionId;
    const shown =
      (shownView(this.state.get("tariffCost"), connectorId) as
        | TariffCostView
        | undefined) ?? null;
    if (!transaction || transactionId === undefined) return shown;
    if (shown?.transactionId === transactionId) return shown;
    // A transaction this display has not seen: one restored with its view,
    // or a new one that may take the tariff its token was authorized with.
    let next: TariffCostView | null = transaction.tariffCost ?? null;
    if (next === null) {
      const taken = takeAuthorizeTariff(
        this.state.get("tariffCost"),
        transaction.tagId,
      );
      if (taken.tariff !== undefined) {
        this.state.put("tariffCost", taken.next);
        next = {
          ...emptyView(transactionId),
          tariff: taken.tariff as TariffMessage,
        };
        connector!.patchTransaction({ tariffCost: next });
      }
    }
    this.setShown(connectorId, next ?? undefined);
    return next;
  }

  /**
   * I01: an AuthorizeResponse for `idToken`. Its personalMessage is the
   * tariff the token's next transaction starts with; an answer without one
   * withdraws an earlier one.
   */
  noteAuthorize(
    idToken: string,
    message: MessageContentLike | undefined,
  ): void {
    const tariff =
      message === undefined ? undefined : this.message(message, "Authorize");
    this.state.put(
      "tariffCost",
      noteAuthorizeTariff(this.state.get("tariffCost"), idToken, tariff),
    );
    if (message === undefined || tariff === undefined) return;
    this.log(`Authorize tariff for ${idToken}: ${message.content}`);
    this.host.events().emit("tariffCostChange", {
      connectorId: null,
      transactionId: null,
      change: "tariff",
      view: null,
      idToken,
      tariff,
    });
  }

  /** I01, I02.FR.04, I03, I06: what a TransactionEventResponse carries. */
  noteTransactionEvent({ request, response }: TransactionEventExchange): void {
    const transactionId = request.transactionInfo.transactionId;
    const target = this.find(transactionId);
    if (target === null) return;
    let view = target.view ?? emptyView(transactionId);
    const changes: TariffCostChangeKind[] = [];
    const personal = response.idTokenInfo?.personalMessage;
    if (personal !== undefined) {
      view = { ...view, tariff: this.message(personal, "TransactionEvent") };
    }
    if (response.updatedPersonalMessage !== undefined) {
      view = {
        ...view,
        tariff: this.message(
          response.updatedPersonalMessage,
          "UpdatedPersonalMessage",
        ),
      };
    }
    if (view.tariff !== (target.view?.tariff ?? null)) changes.push("tariff");
    const amount = response.totalCost;
    if (typeof amount === "number") {
      const at = this.now();
      if (request.eventType === "Ended") {
        view = {
          ...view,
          finalCost: { amount, at, stoppedOffline: request.offline === true },
        };
        changes.push("finalCost");
      } else {
        view = {
          ...view,
          runningCost: { amount, source: "TransactionEvent", at },
        };
        changes.push("runningCost");
      }
    }
    if (changes.length === 0) return;
    this.show(target.connectorId, view, changes);
  }

  /**
   * I02: a CostUpdatedRequest. The answer is the same either way (it has no
   * status, I02.FR.02); a transaction the station does not know is only
   * reported. Returns whether the transaction was known.
   */
  noteCostUpdated(transactionId: string, totalCost: number): boolean {
    const target = this.find(transactionId);
    if (target === null) {
      this.host
        .logger()
        .warn(
          `[v2.x] CostUpdated for unknown transaction ${transactionId} (totalCost ${totalCost})`,
          LogType.TRANSACTION,
        );
      this.host.events().emit("tariffCostChange", {
        connectorId: null,
        transactionId,
        change: "unknownTransaction",
        view: null,
        totalCost,
      });
      return false;
    }
    const view: TariffCostView = {
      ...(target.view ?? emptyView(transactionId)),
      runningCost: { amount: totalCost, source: "CostUpdated", at: this.now() },
    };
    this.show(target.connectorId, view, ["runningCost"]);
    return true;
  }

  /** The connector that runs or last showed `transactionId`. */
  private find(
    transactionId: string,
  ): { connectorId: number; view: TariffCostView | null } | null {
    for (const [connectorId, connector] of this.host.connectors()) {
      if (connector.transaction?.cpTransactionId === transactionId) {
        return { connectorId, view: this.view(connectorId) };
      }
    }
    const slice = this.state.get("tariffCost");
    const shownAt = connectorShowing(slice, transactionId);
    if (shownAt === undefined) return null;
    return {
      connectorId: shownAt,
      view: shownView(slice, shownAt) as TariffCostView,
    };
  }

  private show(
    connectorId: number,
    view: TariffCostView,
    changes: readonly TariffCostChangeKind[],
  ): void {
    this.setShown(connectorId, view);
    const connector = this.host.connectors().get(connectorId);
    if (connector?.transaction?.cpTransactionId === view.transactionId) {
      connector.patchTransaction({ tariffCost: view });
    }
    this.log(
      `connector ${connectorId} transaction ${view.transactionId}: ${changes.join(", ")} (${describe(view)})`,
    );
    for (const change of changes) {
      this.host.events().emit("tariffCostChange", {
        connectorId,
        transactionId: view.transactionId,
        change,
        view,
      });
    }
  }

  private message(m: MessageContentLike, source: TariffSource): TariffMessage {
    return {
      format: m.format,
      ...(m.language !== undefined ? { language: m.language } : {}),
      content: m.content,
      source,
      at: this.now(),
    };
  }

  private now(): string {
    return this.host.nowDate().toISOString();
  }

  private log(message: string): void {
    this.host.logger().info(`[tariff/cost] ${message}`, LogType.TRANSACTION);
  }
}

function emptyView(transactionId: string): TariffCostView {
  return { transactionId, tariff: null, runningCost: null, finalCost: null };
}

function describe(view: TariffCostView): string {
  const parts: string[] = [];
  if (view.tariff) parts.push(`tariff "${view.tariff.content}"`);
  if (view.runningCost) parts.push(`running ${view.runningCost.amount}`);
  if (view.finalCost) parts.push(`final ${view.finalCost.amount}`);
  return parts.join(", ");
}
