import { describe, expect, it } from "vitest";
import { EventEmitter } from "../../../shared/EventEmitter";
import { Logger } from "../../../shared/Logger";
import type { Connector } from "../../connector/Connector";
import type { Transaction } from "../../connector/Transaction";
import type { ChargePointEvents } from "../ChargePointEvents";
import { StationState } from "../../services/StationState";
import { TariffCostDisplay } from "../TariffCostDisplay";

/** A connector as far as the display reads it. */
function fakeConnector(transaction: Partial<Transaction> | null) {
  const connector = {
    transaction: transaction as Transaction | null,
    patchTransaction(fields: Partial<Transaction>) {
      if (connector.transaction) Object.assign(connector.transaction, fields);
    },
  };
  return connector;
}

function setup(transaction: Partial<Transaction> | null = null) {
  const connector = fakeConnector(transaction);
  const connectors = new Map([[1, connector as unknown as Connector]]);
  const events = new EventEmitter<ChargePointEvents>();
  const changes: Array<ChargePointEvents["tariffCostChange"]> = [];
  events.on("tariffCostChange", (e) => changes.push(e));
  const station = new StationState();
  const display = new TariffCostDisplay({
    stationState: () => station,
    connectors: () => connectors,
    events: () => events,
    nowDate: () => new Date("2026-12-24T00:00:00.000Z"),
    logger: () => new Logger(),
  });
  display.wire();
  return { display, connector, events, changes, station };
}

const ascii = (content: string) => ({ format: "ASCII", content });

const exchange = (
  eventType: string,
  response: object,
  offline?: boolean,
  transactionId = "tx-1",
) => ({
  request: {
    eventType,
    ...(offline !== undefined ? { offline } : {}),
    transactionInfo: { transactionId },
  },
  response,
});

describe("TariffCostDisplay (OCPP 2.x block I)", () => {
  it("starts the token's transaction with its Authorize tariff (I01.FR.03)", () => {
    const { display, connector, changes } = setup();
    display.noteAuthorize("TAG", ascii("0.25/kWh"));
    expect(changes).toEqual([
      expect.objectContaining({
        change: "tariff",
        connectorId: null,
        idToken: "TAG",
        tariff: expect.objectContaining({ content: "0.25/kWh" }),
      }),
    ]);
    connector.transaction = {
      tagId: "TAG",
      cpTransactionId: "tx-1",
    } as Transaction;
    const view = display.view(1);
    expect(view?.tariff).toMatchObject({
      content: "0.25/kWh",
      source: "Authorize",
    });
    // Written onto the transaction, which persists it.
    expect(connector.transaction.tariffCost).toEqual(view!);
  });

  it("drops an Authorize tariff a later answer without one withdraws (I04 case)", () => {
    const { display, connector } = setup();
    display.noteAuthorize("TAG", ascii("0.25/kWh"));
    display.noteAuthorize("TAG", undefined);
    connector.transaction = {
      tagId: "TAG",
      cpTransactionId: "tx-1",
    } as Transaction;
    expect(display.view(1)).toBeNull();
  });

  it("replaces the tariff with personalMessage, then updatedPersonalMessage (I06.FR.03)", () => {
    const { display, changes } = setup({ tagId: "T", cpTransactionId: "tx-1" });
    display.noteTransactionEvent(
      exchange("Started", {
        idTokenInfo: { status: "Accepted", personalMessage: ascii("A") },
      }),
    );
    expect(display.view(1)?.tariff).toMatchObject({
      content: "A",
      source: "TransactionEvent",
    });
    display.noteTransactionEvent(
      exchange("Updated", {
        updatedPersonalMessage: { ...ascii("B"), language: "en" },
      }),
    );
    expect(display.view(1)?.tariff).toMatchObject({
      content: "B",
      language: "en",
      source: "UpdatedPersonalMessage",
    });
    expect(changes.map((c) => c.change)).toEqual(["tariff", "tariff"]);
  });

  it("takes a running cost from an Updated answer's totalCost (I02.FR.04)", () => {
    const { display } = setup({ tagId: "T", cpTransactionId: "tx-1" });
    display.noteTransactionEvent(exchange("Updated", { totalCost: 0.75 }));
    expect(display.view(1)?.runningCost).toMatchObject({
      amount: 0.75,
      source: "TransactionEvent",
    });
    expect(display.view(1)?.finalCost).toBeNull();
  });

  it("keeps the ended transaction on display for its final cost (I03.FR.03)", () => {
    const { display, connector, events } = setup({
      tagId: "T",
      cpTransactionId: "tx-1",
    });
    events.emit("transactionStopped", { connectorId: 1, transactionId: 0 });
    connector.transaction = null;
    display.noteTransactionEvent(exchange("Ended", { totalCost: 0 }));
    // I03.FR.04: 0.00 is a free transaction, still a final cost.
    expect(display.view(1)?.finalCost).toEqual({
      amount: 0,
      at: "2026-12-24T00:00:00.000Z",
      stoppedOffline: false,
    });
  });

  it("marks a final cost that answers an Ended event queued offline", () => {
    const { display, connector, events } = setup({
      tagId: "T",
      cpTransactionId: "tx-1",
    });
    events.emit("transactionStopped", { connectorId: 1, transactionId: 0 });
    connector.transaction = null;
    display.noteTransactionEvent(exchange("Ended", { totalCost: 4 }, true));
    expect(display.view(1)?.finalCost?.stoppedOffline).toBe(true);
  });

  it("drops the previous transaction's view when a new one starts", () => {
    const { display, connector, events } = setup({
      tagId: "T",
      cpTransactionId: "tx-1",
    });
    display.noteCostUpdated("tx-1", 2);
    events.emit("transactionStopped", { connectorId: 1, transactionId: 0 });
    connector.transaction = {
      tagId: "T",
      cpTransactionId: "tx-2",
    } as Transaction;
    events.emit("transactionStarted", {
      connectorId: 1,
      transactionId: 0,
      tagId: "T",
    });
    expect(display.view(1)).toBeNull();
    // An answer for the old transaction no longer finds it.
    expect(display.noteCostUpdated("tx-1", 3)).toBe(false);
  });

  it("shows a transaction restored with its view", () => {
    const restored = {
      transactionId: "tx-9",
      tariff: null,
      runningCost: { amount: 5, source: "CostUpdated" as const, at: "x" },
      finalCost: null,
    };
    const { display } = setup({
      tagId: "T",
      cpTransactionId: "tx-9",
      tariffCost: restored,
    });
    expect(display.view(1)).toEqual(restored);
  });

  it("reports a CostUpdated for an unknown transaction (I02.FR.02 answer unchanged)", () => {
    const { display, changes } = setup();
    expect(display.noteCostUpdated("nope", 1)).toBe(false);
    expect(changes).toEqual([
      {
        connectorId: null,
        transactionId: "nope",
        change: "unknownTransaction",
        view: null,
        totalCost: 1,
      },
    ]);
  });

  it("ignores an answer that carries nothing for block I", () => {
    const { display, changes } = setup({ tagId: "T", cpTransactionId: "tx-1" });
    display.noteTransactionEvent(
      exchange("Updated", { idTokenInfo: { status: "Accepted" } }),
    );
    expect(changes).toEqual([]);
    expect(display.view(1)).toBeNull();
  });
});
