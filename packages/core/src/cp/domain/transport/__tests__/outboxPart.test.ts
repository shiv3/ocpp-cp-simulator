import { describe, expect, it } from "vitest";
import { outboxPart } from "../outboxPart";

const row = (messageId: string, seq: number, payload: string) => ({
  messageId,
  action: "StartTransaction",
  connectorId: 1,
  payload,
  attempts: 2,
  createdAt: "2030-01-01T00:00:00.000Z",
  seq,
});

describe("the outbox part of a snapshot", () => {
  it("keeps the stored order and carries each payload as JSON", () => {
    const part = outboxPart([row("b", 5, '{"n":1}'), row("a", 9, '{"n":2}')]);
    expect(part.v).toBe(1);
    expect(part.data).toEqual([
      { ...row("b", 5, ""), payload: { n: 1 } },
      { ...row("a", 9, ""), payload: { n: 2 } },
    ]);
  });

  it("leaves out a row whose payload is not JSON, as the queue drops it", () => {
    expect(outboxPart([row("x", 1, "{oops")]).data).toEqual([]);
  });
});
