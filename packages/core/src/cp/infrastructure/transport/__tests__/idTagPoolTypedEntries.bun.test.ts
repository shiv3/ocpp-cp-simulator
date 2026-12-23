import { describe, expect, it } from "bun:test";
import { startMockCsms, type MockCsms } from "./mockCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import type { IdTagTypes } from "../../../domain/auth/IdTagPool";

/** NEED-34: a pool token with a declared type presents it on 2.x. */

async function bootAccepted(csms: MockCsms, version: string): Promise<void> {
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-06-24T00:00:00.000Z",
    interval: 300,
  });
  if (version === "OCPP-1.6J") {
    // The mock answers only the 2.x StatusNotification shape; on 1.6 the
    // serial CALL queue waits for each answer (connector 0, then 1).
    for (const connectorId of [0, 1]) {
      const frame = await csms.waitForFrame(
        (f) =>
          f[0] === 2 &&
          f[2] === "StatusNotification" &&
          (f[3] as { connectorId?: number }).connectorId === connectorId,
      );
      csms.replyCallResult(frame[1] as string, {});
    }
    return;
  }
  await csms.waitForFrame(
    (f) =>
      f[0] === 2 &&
      f[2] === "StatusNotification" &&
      (f[3] as { connectorStatus?: string }).connectorStatus === "Available",
  );
}

async function authorizeDrawn(
  version: string,
  tags: string[],
  types: IdTagTypes | undefined,
  draws: number,
): Promise<{ idToken: unknown }[]> {
  const csms = startMockCsms({ answerCalls: true });
  const cp = createChargePoint(
    "CP-POOL",
    DefaultBootNotification,
    1,
    csms.url,
    null,
    null,
    null,
    {},
    [],
    version,
    {
      idTags: tags,
      idTagDistribution: "round-robin",
      ...(types ? { idTagTypes: types } : {}),
    },
  );
  cp.events.on("error", () => undefined);
  try {
    cp.connect();
    await bootAccepted(csms, version);
    const sent: { idToken: unknown }[] = [];
    for (let i = 0; i < draws; i++) {
      // The draw is what a control-plane `authorize` without a tagId does.
      cp.authorize(cp.resolveIdTag(undefined, 1));
      const call = await csms.waitForCall("Authorize");
      sent.push(call.payload as { idToken: unknown });
      csms.replyCallResult(call.messageId, {
        idTokenInfo: { status: "Accepted" },
      });
      csms.received.length = 0;
    }
    return sent;
  } finally {
    cp.disconnect();
    await csms.stop();
  }
}

describe("typed id-tag pool entries (NEED-34)", () => {
  it("sends the entry's type in a 2.0.1 Authorize and the default for a bare string", async () => {
    const sent = await authorizeDrawn(
      "OCPP-2.0.1",
      ["EMAID-1", "CARD-1"],
      { "EMAID-1": "eMAID" },
      2,
    );
    expect(sent.map((p) => p.idToken)).toEqual([
      { idToken: "EMAID-1", type: "eMAID" },
      { idToken: "CARD-1", type: "ISO14443" },
    ]);
  });

  it("changes nothing for a pool of strings", async () => {
    const sent = await authorizeDrawn("OCPP-2.0.1", ["A", "B"], undefined, 2);
    expect(sent.map((p) => p.idToken)).toEqual([
      { idToken: "A", type: "ISO14443" },
      { idToken: "B", type: "ISO14443" },
    ]);
  });

  it("uses only the string on 1.6", async () => {
    const sent = await authorizeDrawn(
      "OCPP-1.6J",
      ["EMAID-1"],
      { "EMAID-1": "eMAID" },
      1,
    );
    expect(sent).toEqual([{ idTag: "EMAID-1" } as never]);
  });
});
