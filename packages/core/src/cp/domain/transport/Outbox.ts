// Domain-facing outbound seam. Delegates to the version-specific message
// handler; ordering, boot-gate, and version-encoding will migrate here in
// later 0b increments.
import type { IChargePointMessageHandler } from "./IChargePointMessageHandler";
import type { StoredPendingMessage } from "../persistence/PendingMessageRepository";
import type { SecurityEventRaised, StationEvent } from "./StationEvent";

export class Outbox implements IChargePointMessageHandler {
  constructor(private readonly handler: IChargePointMessageHandler) {}

  pendingRows(): StoredPendingMessage[] {
    return this.handler.pendingRows?.() ?? [];
  }

  sendDataTransfer(
    vendorId: Parameters<IChargePointMessageHandler["sendDataTransfer"]>[0],
    messageId: Parameters<IChargePointMessageHandler["sendDataTransfer"]>[1],
    data?: Parameters<IChargePointMessageHandler["sendDataTransfer"]>[2],
  ): ReturnType<IChargePointMessageHandler["sendDataTransfer"]> {
    return this.handler.sendDataTransfer(vendorId, messageId, data);
  }

  sendOcppCall(
    request: Parameters<IChargePointMessageHandler["sendOcppCall"]>[0],
  ): ReturnType<IChargePointMessageHandler["sendOcppCall"]> {
    return this.handler.sendOcppCall(request);
  }

  publish(event: SecurityEventRaised): Promise<void>;
  publish(event: StationEvent): void;
  publish(event: StationEvent): Promise<void> | void {
    return this.handler.publish(event);
  }

  sendSignCertificate(
    csr?: Parameters<IChargePointMessageHandler["sendSignCertificate"]>[0],
  ): ReturnType<IChargePointMessageHandler["sendSignCertificate"]> {
    return this.handler.sendSignCertificate(csr);
  }

  highestQueuedNotifyEventId(): ReturnType<
    IChargePointMessageHandler["highestQueuedNotifyEventId"]
  > {
    return this.handler.highestQueuedNotifyEventId();
  }

  setBootStatus(
    status: Parameters<IChargePointMessageHandler["setBootStatus"]>[0],
  ): ReturnType<IChargePointMessageHandler["setBootStatus"]> {
    return this.handler.setBootStatus(status);
  }

  runTriggered<T>(fn: () => T): T {
    return this.handler.runTriggered ? this.handler.runTriggered(fn) : fn();
  }

  getDataTransferHandler(): ReturnType<
    IChargePointMessageHandler["getDataTransferHandler"]
  > {
    return this.handler.getDataTransferHandler();
  }

  queueUnansweredTransactionCall(): boolean {
    return this.handler.queueUnansweredTransactionCall?.() ?? false;
  }

  onTransactionCallSettled(done: (how: "settled" | "closed") => void): boolean {
    return this.handler.onTransactionCallSettled?.(done) ?? false;
  }

  hasTransactionMessagesInFlight(): boolean {
    return this.handler.hasTransactionMessagesInFlight?.() ?? false;
  }

  callsAwaitingAnswer(): readonly string[] {
    return this.handler.callsAwaitingAnswer?.() ?? [];
  }

  hasUnsettledMessages(): boolean {
    return this.handler.hasUnsettledMessages?.() ?? false;
  }

  onWebSocketClosed(): ReturnType<
    IChargePointMessageHandler["onWebSocketClosed"]
  > {
    return this.handler.onWebSocketClosed();
  }

  flushPendingQueue(): ReturnType<
    IChargePointMessageHandler["flushPendingQueue"]
  > {
    return this.handler.flushPendingQueue();
  }
}
