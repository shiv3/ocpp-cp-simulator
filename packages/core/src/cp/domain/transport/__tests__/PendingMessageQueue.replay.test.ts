import { describe, expect, it, vi } from "vitest";

import type {
  PendingMessageRepository,
  StoredPendingMessage,
} from "../../persistence/PendingMessageRepository";
import { stationStoreWith } from "../../persistence/noDatabaseRepositories";
import { OCPPAction } from "../../types/OcppTypes";
import {
  PendingMessageQueue,
  type PendingMessage,
} from "../PendingMessageQueue";

class Rows implements PendingMessageRepository {
  rows: StoredPendingMessage[] = [];
  attemptsUpdates: Array<[string, number]> = [];
  loadAll() {
    return this.rows.map((r) => ({ ...r }));
  }
  insert(m: StoredPendingMessage) {
    this.rows.push({ ...m });
  }
  delete(id: string) {
    this.rows = this.rows.filter((r) => r.messageId !== id);
  }
  updateAttempts(id: string, attempts: number) {
    this.attemptsUpdates.push([id, attempts]);
    this.rows = this.rows.map((r) =>
      r.messageId === id ? { ...r, attempts } : r,
    );
  }
  clear() {
    this.rows = [];
  }
}

const QUEUED = new Set<OCPPAction>([
  OCPPAction.StartTransaction,
  OCPPAction.StopTransaction,
  OCPPAction.MeterValues,
]);

function queue(repo: PendingMessageRepository = new Rows()) {
  return new PendingMessageQueue(
    stationStoreWith({ pendingMessages: repo }),
    QUEUED,
    { now: () => 1_000 } as never,
  );
}

// 1.6 §4.10 and errata 3.18: transaction-related messages are kept until the
// CSMS has answered them, and delivered in order.
describe("PendingMessageQueue replay (#554)", () => {
  it("replays every idle row in order and counts what went through", () => {
    const q = queue();
    q.enqueue({ action: OCPPAction.StartTransaction, payload: { n: 1 } });
    q.enqueue({ action: OCPPAction.MeterValues, payload: { n: 2 } });
    const seen: unknown[] = [];
    const sent = q.replay((m) => {
      seen.push(m.payload);
      return true;
    });
    expect(sent).toBe(2);
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
    // The rows stay until the CSMS answers them.
    expect(q.size()).toBe(2);
  });

  it("stops at the first refused send and leaves that row and the rest idle", () => {
    const q = queue();
    q.enqueue({ action: OCPPAction.StartTransaction, payload: 1 });
    q.enqueue({ action: OCPPAction.StopTransaction, payload: 2 });
    q.enqueue({ action: OCPPAction.MeterValues, payload: 3 });
    let calls = 0;
    const sent = q.replay(() => ++calls < 2);
    expect(sent).toBe(1);
    expect(calls).toBe(2);
    expect(q.size()).toBe(3);
  });

  it("skips a row that is awaiting its answer, until it is released", () => {
    const q = queue();
    const first = q.enqueue({
      action: OCPPAction.StartTransaction,
      payload: 1,
    });
    q.enqueue({ action: OCPPAction.MeterValues, payload: 2 });
    q.markDelivering(first);
    const seen: unknown[] = [];
    q.replay((m) => {
      seen.push(m.payload);
      return true;
    });
    expect(seen).toEqual([2]);
    expect(q.release(first)).toBe(true);
    const again: unknown[] = [];
    q.replay((m) => {
      again.push(m.payload);
      return true;
    });
    expect(again).toEqual([1, 2]);
  });

  it("does not mark a row that is not queued, and says a missing row cannot be released", () => {
    const q = queue();
    q.markDelivering("nope");
    expect(q.idleRows(OCPPAction.StartTransaction)).toEqual([]);
    expect(q.release("nope")).toBe(false);
  });

  it("does not send a row the callback removed before the pass reached it", () => {
    const q = queue();
    const a = q.enqueue({ action: OCPPAction.StartTransaction, payload: "a" });
    const b = q.enqueue({ action: OCPPAction.StopTransaction, payload: "b" });
    const seen: string[] = [];
    q.replay((m, id) => {
      seen.push(m.payload as string);
      if (id === a) q.remove(b);
      return true;
    });
    expect(seen).toEqual(["a"]);
  });

  it("hands the callback the row id and no storage columns", () => {
    const q = queue();
    const id = q.enqueue({
      action: OCPPAction.StartTransaction,
      payload: 1,
      connectorId: 2,
    });
    q.replay((m, rowId) => {
      expect(rowId).toBe(id);
      expect(Object.keys(m).sort()).toEqual([
        "action",
        "attempts",
        "connectorId",
        "payload",
        "queuedAt",
      ]);
      return true;
    });
  });
});

describe("PendingMessageQueue row queries (#554)", () => {
  it("lists the idle rows of one action, oldest first, honouring a payload filter", () => {
    const q = queue();
    const a = q.enqueue({ action: OCPPAction.MeterValues, payload: { tx: 1 } });
    q.enqueue({ action: OCPPAction.StartTransaction, payload: { tx: 1 } });
    const c = q.enqueue({ action: OCPPAction.MeterValues, payload: { tx: 2 } });
    expect(q.idleRows(OCPPAction.MeterValues)).toEqual([a, c]);
    expect(
      q.idleRows(OCPPAction.MeterValues, (p) => (p as { tx: number }).tx === 2),
    ).toEqual([c]);
    q.markDelivering(a);
    expect(q.idleRows(OCPPAction.MeterValues)).toEqual([c]);
  });

  it("reads a row's payload, the payloads of an action and its count", () => {
    const q = queue();
    const a = q.enqueue({ action: OCPPAction.MeterValues, payload: "x" });
    q.enqueue({ action: OCPPAction.MeterValues, payload: "y" });
    q.enqueue({ action: OCPPAction.StopTransaction, payload: "z" });
    expect(q.payloadOfRow(a)).toBe("x");
    expect(q.payloadOfRow("nope")).toBeUndefined();
    expect(q.payloadsOf(OCPPAction.MeterValues)).toEqual(["x", "y"]);
    expect(q.countOf(OCPPAction.MeterValues)).toBe(2);
    expect(q.countOf(OCPPAction.StartTransaction)).toBe(0);
  });

  it("includes delivering rows in the payloads and the count", () => {
    const q = queue();
    const a = q.enqueue({ action: OCPPAction.MeterValues, payload: "x" });
    q.markDelivering(a);
    expect(q.payloadsOf(OCPPAction.MeterValues)).toEqual(["x"]);
    expect(q.countOf(OCPPAction.MeterValues)).toBe(1);
  });

  it("removes a row wherever it stands, also from the stored copy", () => {
    const repo = new Rows();
    const q = queue(repo);
    const a = q.enqueue({ action: OCPPAction.StartTransaction, payload: 1 });
    q.markDelivering(a);
    expect(q.remove(a)).toBe(true);
    expect(q.remove(a)).toBe(false);
    expect(q.size()).toBe(0);
    expect(repo.rows).toEqual([]);
    expect(q.release(a)).toBe(false);
  });
});

// 1.6 errata 3.18: after TransactionMessageAttempts failed attempts the
// message is dropped.
describe("PendingMessageQueue.flush", () => {
  it("drops a head that has used its attempts and goes on to the next", () => {
    const repo = new Rows();
    const q = queue(repo);
    q.enqueue({
      action: OCPPAction.StartTransaction,
      payload: "old",
      attempts: 2,
    });
    q.enqueue({ action: OCPPAction.StopTransaction, payload: "next" });
    const sent: unknown[] = [];
    const delivered = q.flush((m) => {
      sent.push(m.payload);
      return m.payload === "next";
    }, 3);
    expect(sent).toEqual(["old", "next"]);
    expect(delivered).toBe(1);
    expect(q.size()).toBe(0);
    expect(repo.rows).toEqual([]);
  });

  it("keeps a failing head with its attempts persisted and stops the pass", () => {
    const repo = new Rows();
    const q = queue(repo);
    const id = q.enqueue({ action: OCPPAction.StartTransaction, payload: "a" });
    q.enqueue({ action: OCPPAction.StopTransaction, payload: "b" });
    const send = vi.fn(() => false);
    expect(q.flush(send, 3)).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(q.all()[0].attempts).toBe(1);
    expect(repo.attemptsUpdates).toEqual([[id, 1]]);
    expect(q.size()).toBe(2);
  });

  it("ends after one pass when the send queues every message again", () => {
    // A replay while the socket is down or the boot gate is closed.
    const q = queue(new Rows());
    q.enqueue({ action: OCPPAction.StartTransaction, payload: "a" });
    q.enqueue({ action: OCPPAction.StopTransaction, payload: "b" });
    const send = vi.fn((m: PendingMessage) => {
      q.enqueue({ action: m.action, payload: m.payload });
      return true;
    });
    q.flush(send, 3);
    expect(send).toHaveBeenCalledTimes(2);
    expect(q.all().map((m) => m.payload)).toEqual(["a", "b"]);
  });
});

describe("PendingMessageQueue storage failures", () => {
  it("keeps queueing in memory when the repository throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = () => {
      throw new Error("db down");
    };
    const q = queue({
      loadAll: boom,
      insert: boom,
      delete: boom,
      updateAttempts: boom,
      clear: () => {},
    });
    const id = q.enqueue({ action: OCPPAction.StartTransaction, payload: 1 });
    expect(q.size()).toBe(1);
    expect(q.flush(() => false, 5)).toBe(0);
    expect(q.all()[0].attempts).toBe(1);
    expect(q.remove(id)).toBe(true);
    expect(q.size()).toBe(0);
  });

  it("drops a stored row whose payload is not JSON", () => {
    const repo = new Rows();
    repo.insert({
      messageId: "m1",
      action: OCPPAction.StartTransaction,
      connectorId: null,
      payload: "{broken",
      attempts: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      seq: 1,
    });
    const q = queue(repo);
    expect(q.payloadOfRow("m1")).toBeUndefined();
    expect(q.size()).toBe(0);
  });
});
