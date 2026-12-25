import { describe, expect, it } from "vitest";
import { EventEmitter } from "../../../shared/EventEmitter";
import { Logger } from "../../../shared/Logger";
import type { Connector } from "../../connector/Connector";
import type { Transaction } from "../../connector/Transaction";
import type { ChargePointEvents } from "../ChargePointEvents";
import { StationState } from "../../services/StationState";
import { chargerCapabilitiesProblem } from "../ChargerCapabilities";
import { ConfigurationStore } from "../ConfigurationStore";
import { TariffCostDisplay } from "../TariffCostDisplay";
import {
  defineTariffCostKeys,
  TARIFF_COST_KEYS,
  type TariffCostCapability,
} from "../tariffCostKeys";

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

function setup(
  transaction: Partial<Transaction> | null = null,
  options: { tariffCost?: TariffCostCapability; online?: boolean } = {},
) {
  const configuration = new ConfigurationStore([]);
  if (options.tariffCost)
    defineTariffCostKeys(configuration, options.tariffCost);
  let online = options.online ?? true;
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
    configuration: () => configuration,
    isOnline: () => online,
  });
  display.wire();
  const setOnline = (value: boolean) => {
    online = value;
  };
  return {
    display,
    connector,
    events,
    changes,
    configuration,
    setOnline,
    station,
  };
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

describe("TariffCostDisplay with TariffCostCtrlr (I04, I05)", () => {
  const capability = {
    currency: "JPY",
    tariffFallbackMessage: "40 JPY/kWh",
    totalCostFallbackMessage: "Cost on your invoice",
  };
  const start = (
    s: ReturnType<typeof setup>,
    transaction: Partial<Transaction>,
  ) => {
    s.connector.transaction = transaction as Transaction;
    s.events.emit("transactionStarted", {
      connectorId: 1,
      transactionId: 0,
      tagId: transaction.tagId ?? "",
    });
  };

  it("shows TariffFallbackMessage for a transaction without a driver tariff (I04.FR.01)", () => {
    const s = setup(null, { tariffCost: capability });
    start(s, { tagId: "T", cpTransactionId: "tx-1" });
    expect(s.display.view(1)?.tariff).toMatchObject({
      content: "40 JPY/kWh",
      source: "TariffFallbackMessage",
    });
    expect(s.changes.map((c) => c.change)).toEqual(["tariff"]);
  });

  it("prefers the Authorize tariff over the fallback (I01.FR.03)", () => {
    const s = setup(null, { tariffCost: capability });
    s.display.noteAuthorize("T", ascii("0.25/kWh"));
    start(s, { tagId: "T", cpTransactionId: "tx-1" });
    expect(s.display.view(1)?.tariff?.source).toBe("Authorize");
  });

  it("shows no fallback on a station without TariffCostCtrlr", () => {
    const s = setup(null, { online: false });
    start(s, { tagId: "T", cpTransactionId: "tx-1" });
    s.events.emit("transactionStopped", { connectorId: 1, transactionId: 0 });
    expect(s.display.view(1)).toEqual({
      transactionId: "tx-1",
      tariff: null,
      runningCost: null,
      finalCost: null,
    });
    expect(s.changes).toEqual([]);
  });

  it("shows TotalCostFallbackMessage when the transaction ends offline (I05.FR.02)", () => {
    const s = setup(null, { tariffCost: capability });
    start(s, { tagId: "T", cpTransactionId: "tx-1" });
    s.setOnline(false);
    s.events.emit("transactionStopped", { connectorId: 1, transactionId: 0 });
    expect(s.display.view(1)?.totalCostFallback).toEqual({
      content: "Cost on your invoice",
      at: "2026-12-24T00:00:00.000Z",
    });
    expect(s.changes.at(-1)?.change).toBe("totalCostFallback");
  });

  it("shows no total-cost fallback when the transaction ends online", () => {
    const s = setup(null, { tariffCost: capability });
    start(s, { tagId: "T", cpTransactionId: "tx-1" });
    s.events.emit("transactionStopped", { connectorId: 1, transactionId: 0 });
    expect(s.display.view(1)?.totalCostFallback).toBeUndefined();
  });

  it("adds Currency to the running and the final cost", () => {
    const s = setup(
      { tagId: "T", cpTransactionId: "tx-1" },
      { tariffCost: capability },
    );
    s.display.noteCostUpdated("tx-1", 120);
    expect(s.display.view(1)?.runningCost?.currency).toBe("JPY");
    s.configuration.applyChange(TARIFF_COST_KEYS.currency, "EUR");
    s.display.noteTransactionEvent(exchange("Ended", { totalCost: 3 }));
    expect(s.display.view(1)?.finalCost?.currency).toBe("EUR");
  });

  it("refuses a Currency that is not an ISO 4217 code and a message over 255 characters", () => {
    const s = setup(null, { tariffCost: {} });
    const k = TARIFF_COST_KEYS;
    expect(s.configuration.getString(k.currency)).toBe("EUR");
    expect(s.configuration.applyChange(k.currency, "euro")).toBe("Rejected");
    expect(s.configuration.applyChange(k.currency, "USD")).toBe("Accepted");
    expect(
      s.configuration.applyChange(k.tariffFallbackMessage, "x".repeat(256)),
    ).toBe("Rejected");
    expect(
      s.configuration.applyChange(k.tariffFallbackMessage, "x".repeat(255)),
    ).toBe("Accepted");
    expect(s.configuration.getBoolean(k.tariffEnabled)).toBe(true);
    expect(s.configuration.applyChange(k.tariffEnabled, "false")).toBe(
      "Rejected",
    );
  });
});

describe("chargerCapabilities.tariffCost", () => {
  it("accepts the option and names what is wrong", () => {
    const caps = (tariffCost: unknown) =>
      chargerCapabilitiesProblem({ connectors: [], tariffCost });
    expect(caps({})).toBeNull();
    expect(caps({ currency: "JPY", tariffFallbackMessage: "x" })).toBeNull();
    expect(caps({ currency: "jpy" })).toMatch(/ISO 4217/);
    expect(caps({ totalCostFallbackMessage: "x".repeat(256) })).toMatch(
      /at most 255/,
    );
    expect(caps("on")).toMatch(/must be an object/);
  });
});
