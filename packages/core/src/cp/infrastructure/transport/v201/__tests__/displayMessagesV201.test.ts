import { describe, expect, it } from "vitest";
import type { ChargePoint } from "../../../../domain/charge-point/ChargePoint";
import { DefaultBootNotification } from "../../../../domain/types/OcppTypes";
import { Logger } from "../../../../shared/Logger";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import {
  DISPLAY_MESSAGES_PER_PART,
  handleClearDisplayMessageV201,
  handleGetDisplayMessagesV201,
  handleSetDisplayMessageV201,
} from "../displayMessagesV201";
import type { V201InboundContext } from "../inboundRegistryV201";
import { payloadGuard } from "../../../../shared/ocppPayloads";

const isValidClearDisplayMessageResponseV201 = payloadGuard(
  "2.0.1",
  "ClearDisplayMessage",
  "response",
);
const isValidGetDisplayMessagesResponseV201 = payloadGuard(
  "2.0.1",
  "GetDisplayMessages",
  "response",
);
const isValidNotifyDisplayMessagesRequestV201 = payloadGuard(
  "2.0.1",
  "NotifyDisplayMessages",
  "request",
);
const isValidSetDisplayMessageResponseV201 = payloadGuard(
  "2.0.1",
  "SetDisplayMessage",
  "response",
);
const isValidNotifyDisplayMessagesRequestV21 = payloadGuard(
  "2.1",
  "NotifyDisplayMessages",
  "request",
);
const isValidSetDisplayMessageRequestV21 = payloadGuard(
  "2.1",
  "SetDisplayMessage",
  "request",
);

type Sent = { action: string; payload: unknown };

function station(version: string, withDisplay = true): ChargePoint {
  return createChargePoint(
    `cp-display-${version}`,
    DefaultBootNotification,
    1,
    "ws://localhost:8080",
    null,
    null,
    null,
    {},
    [],
    version,
    withDisplay
      ? { chargerCapabilities: { connectors: [], displayMessages: {} } }
      : {},
  );
}

function context(chargePoint: ChargePoint, sent: Sent[] = []) {
  return {
    chargePoint,
    logger: new Logger(),
    sendCall: (action, payload) => sent.push({ action, payload }),
  } satisfies V201InboundContext;
}

const message = (id: number, rest: Record<string, unknown> = {}) => ({
  message: {
    id,
    priority: "NormalCycle",
    message: { format: "UTF8", language: "en", content: `Hello ${id}` },
    ...rest,
  },
});

function startTransaction(cp: ChargePoint, txId: string): void {
  cp.getConnector(1)!.beginTransaction({
    id: 0,
    connectorId: 1,
    tagId: "TAG",
    meterStart: 0,
    meterStop: null,
    startTime: new Date("2026-11-08T00:00:00.000Z"),
    stopTime: null,
    meterSent: false,
    cpTransactionId: txId,
  });
}

describe("OCPP 2.0.1 display messages (O01-O06)", () => {
  it("accepts a message and reports it on GetDisplayMessages (O01, O03.FR.01-02, FR.05)", () => {
    const cp = station("OCPP-2.0.1");
    const set = handleSetDisplayMessageV201(message(1), context(cp));
    expect(set.response).toEqual({ status: "Accepted" });
    expect(isValidSetDisplayMessageResponseV201(set.response)).toBe(true);

    const sent: Sent[] = [];
    const get = handleGetDisplayMessagesV201(
      { requestId: 42 },
      context(cp, sent),
    );
    expect(get.response).toEqual({ status: "Accepted" });
    expect(isValidGetDisplayMessagesResponseV201(get.response)).toBe(true);
    expect(sent).toEqual([]); // only after the CALLRESULT
    get.afterResult?.();
    expect(sent).toEqual([
      {
        action: "NotifyDisplayMessages",
        payload: {
          requestId: 42,
          messageInfo: [message(1).message],
          tbc: false,
        },
      },
    ]);
    expect(isValidNotifyDisplayMessagesRequestV201(sent[0].payload)).toBe(true);
  });

  it("answers Unknown and sends nothing when no message is configured (O03.FR.06, O04.FR.07)", () => {
    const sent: Sent[] = [];
    const get = handleGetDisplayMessagesV201(
      { requestId: 1 },
      context(station("OCPP-2.0.1"), sent),
    );
    expect(get.response).toEqual({ status: "Unknown" });
    expect(get.afterResult).toBeUndefined();
  });

  it("filters by id, priority and state, and answers Unknown when nothing matches (O04.FR.01-03)", () => {
    const cp = station("OCPP-2.0.1");
    handleSetDisplayMessageV201(message(1, { state: "Idle" }), context(cp));
    handleSetDisplayMessageV201(
      message(2, { priority: "InFront", state: "Charging" }),
      context(cp),
    );
    const reported = (req: Record<string, unknown>) => {
      const sent: Sent[] = [];
      const get = handleGetDisplayMessagesV201(
        { requestId: 7, ...req },
        context(cp, sent),
      );
      get.afterResult?.();
      return {
        status: (get.response as { status: string }).status,
        ids: sent.flatMap((s) =>
          (s.payload as { messageInfo: { id: number }[] }).messageInfo.map(
            (m) => m.id,
          ),
        ),
      };
    };
    expect(reported({ id: [2] })).toEqual({ status: "Accepted", ids: [2] });
    expect(reported({ priority: "NormalCycle" })).toEqual({
      status: "Accepted",
      ids: [1],
    });
    expect(reported({ state: "Charging" })).toEqual({
      status: "Accepted",
      ids: [2],
    });
    expect(reported({ id: [1], state: "Charging" })).toEqual({
      status: "Unknown",
      ids: [],
    });
  });

  it("splits a long report with tbc on every part but the last (O03.FR.03-05)", () => {
    const cp = station("OCPP-2.0.1");
    const count = DISPLAY_MESSAGES_PER_PART + 1;
    for (let id = 1; id <= count; id++) {
      handleSetDisplayMessageV201(message(id), context(cp));
    }
    const sent: Sent[] = [];
    handleGetDisplayMessagesV201(
      { requestId: 3 },
      context(cp, sent),
    ).afterResult?.();
    expect(
      sent.map((s) => {
        const p = s.payload as {
          requestId: number;
          tbc: boolean;
          messageInfo: unknown[];
        };
        return [p.requestId, p.tbc, p.messageInfo.length];
      }),
    ).toEqual([
      [3, true, DISPLAY_MESSAGES_PER_PART],
      [3, false, 1],
    ]);
  });

  it("clears a message and answers Unknown for an unknown id (O05.FR.01, FR.02)", () => {
    const cp = station("OCPP-2.0.1");
    handleSetDisplayMessageV201(message(12), context(cp));
    const first = handleClearDisplayMessageV201({ id: 12 }, context(cp));
    expect(first.response).toEqual({ status: "Accepted" });
    expect(isValidClearDisplayMessageResponseV201(first.response)).toBe(true);
    expect(
      handleClearDisplayMessageV201({ id: 12 }, context(cp)).response,
    ).toEqual({ status: "Unknown" });
  });

  it("replaces a message with the same id (O06.FR.01)", () => {
    const cp = station("OCPP-2.0.1");
    handleSetDisplayMessageV201(message(15), context(cp));
    const replacement = message(15, {
      priority: "InFront",
      message: { format: "ASCII", content: "Replaced" },
    });
    expect(
      handleSetDisplayMessageV201(replacement, context(cp)).response,
    ).toEqual({ status: "Accepted" });
    expect(cp.displayMessages.list()).toEqual([replacement.message]);
  });

  it("binds a message to a running transaction and drops it when the transaction ends (O02.FR.01, FR.02)", () => {
    const cp = station("OCPP-2.0.1");
    expect(
      handleSetDisplayMessageV201(
        message(5, { transactionId: "tx-1" }),
        context(cp),
      ).response,
    ).toEqual({ status: "UnknownTransaction" });

    startTransaction(cp, "tx-1");
    expect(
      handleSetDisplayMessageV201(
        message(5, { transactionId: "tx-1" }),
        context(cp),
      ).response,
    ).toEqual({ status: "Accepted" });
    handleSetDisplayMessageV201(message(6), context(cp));

    cp.getConnector(1)!.stopTransaction();
    expect(cp.displayMessages.list().map((m) => m.id)).toEqual([6]);
  });

  it("rejects a message for a display the station does not have (O01.FR.22)", () => {
    const cp = station("OCPP-2.0.1");
    expect(
      handleSetDisplayMessageV201(
        message(1, { display: { name: "Display", instance: "rear" } }),
        context(cp),
      ).response,
    ).toEqual({ status: "Rejected" });
    expect(
      handleSetDisplayMessageV201(
        message(2, { display: { name: "Display" } }),
        context(cp),
      ).response,
    ).toEqual({ status: "Accepted" });
  });
});

describe("OCPP 2.1 display messages", () => {
  it("accepts the 2.1 QRCODE format and messageExtra, and reports them back whole", () => {
    const cp = station("OCPP-2.1");
    const req = message(1, {
      state: "Suspended",
      message: { format: "QRCODE", content: "https://pay.example/1" },
      messageExtra: [{ format: "UTF8", language: "fr", content: "Bonjour" }],
    });
    expect(isValidSetDisplayMessageRequestV21(req)).toBe(true);
    expect(handleSetDisplayMessageV201(req, context(cp)).response).toEqual({
      status: "Accepted",
    });
    const sent: Sent[] = [];
    handleGetDisplayMessagesV201(
      { requestId: 9 },
      context(cp, sent),
    ).afterResult?.();
    expect(sent[0].payload).toEqual({
      requestId: 9,
      messageInfo: [req.message],
      tbc: false,
    });
    expect(isValidNotifyDisplayMessagesRequestV21(sent[0].payload)).toBe(true);
  });

  it("refuses the 2.1-only format on a 2.0.1 station (O01.FR.03)", () => {
    const cp = station("OCPP-2.0.1");
    // A 2.0.1 schema refuses QRCODE before the handler; the store answers
    // for a request that reaches it anyway (an expert call, a relaxed schema).
    expect(
      handleSetDisplayMessageV201(
        message(1, { message: { format: "QRCODE", content: "x" } }),
        context(cp),
      ).response,
    ).toEqual({ status: "NotSupportedMessageFormat" });
  });
});

describe("a station without the displayMessages capability", () => {
  it("answers as a station with no display: Rejected, Unknown, Unknown", () => {
    const cp = station("OCPP-2.0.1", false);
    expect(
      handleSetDisplayMessageV201({ message: message(1) }, context(cp))
        .response,
    ).toEqual({ status: "Rejected" });
    expect(
      handleGetDisplayMessagesV201({ requestId: 1 }, context(cp)).response,
    ).toEqual({ status: "Unknown" });
    expect(
      handleClearDisplayMessageV201({ id: 1 }, context(cp)).response,
    ).toEqual({ status: "Unknown" });
    expect(cp.displayMessages.list()).toEqual([]);
  });

  it("has no DisplayMessageCtrlr configuration key", () => {
    const cp = station("OCPP-2.0.1", false);
    for (const name of [
      "DisplayMessageEnabled",
      "DisplayMessageSupportedFormats",
      "DisplayMessageSupportedPriorities",
    ]) {
      expect(cp.configuration.get(name)).toBeUndefined();
    }
  });
});
