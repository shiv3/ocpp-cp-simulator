import { vi } from "vitest";
import { OCPPMessageHandler } from "../OCPPMessageHandler";
import { OCPPMessageType, OCPPStatus } from "../../../domain/types/OcppTypes";
import { Logger, LogLevel } from "../../../shared/Logger";
import type { ProtocolCodec } from "../profile/ProtocolProfile";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { ChargePointEvents } from "../../../domain/charge-point/ChargePointEvents";
import type { Transaction } from "../../../domain/connector/Transaction";
import type { GenerationToken, Settlement } from "../network-sim";

/**
 * #527, OCPP 1.6 Part 2 §3.7.1: a CALLERROR answering a transaction-related
 * message is a failure to process it. The station sends the message again,
 * waiting `TransactionMessageRetryInterval` seconds times the number of
 * preceding transmissions, until `TransactionMessageAttempts` transmissions
 * failed, then discards it. The transaction keeps running. Driven by fake
 * timers; the end-to-end cases against a mock CSMS are in
 * v16TransactionMessageCallError.bun.test.ts.
 */
export class FakeSocket {
  readonly written: Array<{ id: string; action: string; payload: unknown }> =
    [];
  incoming: ((...args: unknown[]) => void) | null = null;
  connected = true;
  private readonly gen: GenerationToken = { gen: 0, closeCause: null };

  setMessageHandler(handler: (...args: unknown[]) => void): void {
    this.incoming = handler;
  }
  currentGeneration(): GenerationToken {
    return this.gen;
  }
  isConnected(): boolean {
    return this.connected;
  }
  sendAction(
    id: string,
    action: string,
    payload: unknown,
    _gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): boolean {
    if (!this.connected) return false;
    this.written.push({ id, action, payload });
    onSettled?.({ outcome: "written" });
    return true;
  }
  last() {
    return this.written[this.written.length - 1]!;
  }
  callError(id: string, errorCode = "InternalError"): void {
    this.incoming?.(OCPPMessageType.CALLERROR, id, undefined, {
      errorCode,
      errorDescription: "boom",
      errorDetails: {},
    });
  }
  callResult(id: string, payload: unknown): void {
    this.incoming?.(OCPPMessageType.CALLRESULT, id, undefined, payload);
  }
  of(action: string) {
    return this.written.filter((w) => w.action === action);
  }
}

export function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 0,
    connectorId: 1,
    tagId: "TAG-527",
    meterStart: 0,
    meterStop: null,
    startTime: new Date("2026-10-30T10:00:00.000Z"),
    stopTime: null,
    meterSent: false,
    ...overrides,
  } as Transaction;
}

export function setup(config: { attempts?: number; interval?: number } = {}) {
  const socket = new FakeSocket();
  const connector = {
    id: 1,
    status: OCPPStatus.Preparing,
    transaction: transaction() as Transaction | null,
    transactionId: undefined as number | undefined,
    assignTransactionId(id: number) {
      this.transactionId = id;
    },
    markStartCallError() {
      if (this.transaction) this.transaction.startCallError = true;
    },
  };
  const connector2 = {
    ...connector,
    id: 2,
    transaction: transaction({ connectorId: 2 }) as Transaction | null,
    assignTransactionId(id: number) {
      this.transactionId = id;
    },
    markStartCallError() {
      if (this.transaction) this.transaction.startCallError = true;
    },
  };
  const rejected: Array<ChargePointEvents["transactionMessageRejected"]> = [];
  const discarded: Array<ChargePointEvents["transactionMessageDiscarded"]> = [];
  const chargePoint = {
    id: "CP-527",
    connectors: new Map([
      [1, connector],
      [2, connector2],
    ]),
    getConnector: vi.fn((id?: number) => (id === 2 ? connector2 : connector)),
    // Typed: a bare vi.fn() is Mock<Procedure>, and vitest does not export
    // Procedure, so the exported setup's type could not be named (TS2742).
    notifyOutgoingCall: vi.fn<(...args: unknown[]) => unknown>(),
    recordAuthorizationResult: vi.fn<(...args: unknown[]) => unknown>(),
    signedMeterFor: vi.fn(() => null),
    updateConnectorStatus: vi.fn((_id: number, status: OCPPStatus) => {
      connector.status = status;
    }),
    cleanTransaction: vi.fn<(...args: unknown[]) => unknown>(),
    notifyTransactionMessageRejected: vi.fn(
      (e: ChargePointEvents["transactionMessageRejected"]) => rejected.push(e),
    ),
    notifyTransactionMessageDiscarded: vi.fn(
      (e: ChargePointEvents["transactionMessageDiscarded"]) =>
        discarded.push(e),
    ),
    configuration: {
      transactionMessageAttempts: vi.fn(() => config.attempts ?? 3),
      transactionMessageRetryInterval: vi.fn(() => config.interval ?? 60),
      stopTxnSampledData: vi.fn(() => []),
      stopTxnAlignedData: vi.fn(() => []),
    },
  };
  const codec: ProtocolCodec = { outgoingWarning: () => null };
  const handler = new OCPPMessageHandler(
    chargePoint as unknown as ChargePoint,
    socket as unknown as OCPPWebSocket,
    new Logger(LogLevel.ERROR),
    codec,
  );
  handler.setBootStatus({ status: "Accepted" });
  return {
    socket,
    connector,
    connector2,
    chargePoint,
    handler,
    rejected,
    discarded,
  };
}
