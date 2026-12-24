// Domain-facing outbound seam. Delegates to the version-specific message
// handler; ordering, boot-gate, and version-encoding will migrate here in
// later 0b increments.
import type { IChargePointMessageHandler } from "./IChargePointMessageHandler";
import type { OCPPStatus } from "../types/OcppTypes";
import type { TransactionLifecycleEvent } from "./TransactionLifecycleEvent";

export class Outbox implements IChargePointMessageHandler {
  constructor(private readonly handler: IChargePointMessageHandler) {}

  sendBootNotification(
    bootPayload: Parameters<
      IChargePointMessageHandler["sendBootNotification"]
    >[0],
    reason?: Parameters<IChargePointMessageHandler["sendBootNotification"]>[1],
  ): ReturnType<IChargePointMessageHandler["sendBootNotification"]> {
    return this.handler.sendBootNotification(bootPayload, reason);
  }

  sendHeartbeat(): ReturnType<IChargePointMessageHandler["sendHeartbeat"]> {
    return this.handler.sendHeartbeat();
  }

  sendStatusNotification(
    connectorId: Parameters<
      IChargePointMessageHandler["sendStatusNotification"]
    >[0],
    status: Parameters<IChargePointMessageHandler["sendStatusNotification"]>[1],
    opts?: Parameters<IChargePointMessageHandler["sendStatusNotification"]>[2],
  ): ReturnType<IChargePointMessageHandler["sendStatusNotification"]> {
    return this.handler.sendStatusNotification(connectorId, status, opts);
  }

  sendChargingState(connectorId: number, stated?: OCPPStatus): void {
    this.handler.sendChargingState?.(connectorId, stated);
  }

  authorize(
    ...args: Parameters<IChargePointMessageHandler["authorize"]>
  ): ReturnType<IChargePointMessageHandler["authorize"]> {
    return this.handler.authorize(...args);
  }

  sendTransactionEvent(
    event: TransactionLifecycleEvent,
  ): ReturnType<IChargePointMessageHandler["sendTransactionEvent"]> {
    return this.handler.sendTransactionEvent(event);
  }

  sendTransactionUpdate(
    connectorId: Parameters<
      IChargePointMessageHandler["sendTransactionUpdate"]
    >[0],
    options: Parameters<IChargePointMessageHandler["sendTransactionUpdate"]>[1],
  ): ReturnType<IChargePointMessageHandler["sendTransactionUpdate"]> {
    return this.handler.sendTransactionUpdate(connectorId, options);
  }

  sendMeterValue(
    transactionId: Parameters<IChargePointMessageHandler["sendMeterValue"]>[0],
    connectorId: Parameters<IChargePointMessageHandler["sendMeterValue"]>[1],
    context?: Parameters<IChargePointMessageHandler["sendMeterValue"]>[2],
    overrides?: Parameters<IChargePointMessageHandler["sendMeterValue"]>[3],
  ): ReturnType<IChargePointMessageHandler["sendMeterValue"]> {
    return this.handler.sendMeterValue(
      transactionId,
      connectorId,
      context,
      overrides,
    );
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

  sendSecurityEventNotification(
    type: Parameters<
      IChargePointMessageHandler["sendSecurityEventNotification"]
    >[0],
    techInfo?: Parameters<
      IChargePointMessageHandler["sendSecurityEventNotification"]
    >[1],
  ): ReturnType<IChargePointMessageHandler["sendSecurityEventNotification"]> {
    return this.handler.sendSecurityEventNotification(type, techInfo);
  }

  queueSecurityEventNotification(type: string, techInfo?: string): void {
    this.handler.queueSecurityEventNotification?.(type, techInfo);
  }

  flushQueuedSecurityEvents(): void {
    this.handler.flushQueuedSecurityEvents?.();
  }

  sendSignCertificate(
    csr?: Parameters<IChargePointMessageHandler["sendSignCertificate"]>[0],
  ): ReturnType<IChargePointMessageHandler["sendSignCertificate"]> {
    return this.handler.sendSignCertificate(csr);
  }

  sendDiagnosticsStatusNotification(
    status: Parameters<
      IChargePointMessageHandler["sendDiagnosticsStatusNotification"]
    >[0],
  ): ReturnType<
    IChargePointMessageHandler["sendDiagnosticsStatusNotification"]
  > {
    return this.handler.sendDiagnosticsStatusNotification(status);
  }

  sendFirmwareStatusNotification(
    status: Parameters<
      IChargePointMessageHandler["sendFirmwareStatusNotification"]
    >[0],
    requestId?: Parameters<
      IChargePointMessageHandler["sendFirmwareStatusNotification"]
    >[1],
  ): ReturnType<IChargePointMessageHandler["sendFirmwareStatusNotification"]> {
    return this.handler.sendFirmwareStatusNotification(status, requestId);
  }

  sendLogStatusNotification(
    status: Parameters<
      IChargePointMessageHandler["sendLogStatusNotification"]
    >[0],
    requestId?: Parameters<
      IChargePointMessageHandler["sendLogStatusNotification"]
    >[1],
  ): ReturnType<IChargePointMessageHandler["sendLogStatusNotification"]> {
    return this.handler.sendLogStatusNotification(status, requestId);
  }

  sendSignedFirmwareStatusNotification(
    status: Parameters<
      IChargePointMessageHandler["sendSignedFirmwareStatusNotification"]
    >[0],
    requestId?: Parameters<
      IChargePointMessageHandler["sendSignedFirmwareStatusNotification"]
    >[1],
  ): ReturnType<
    IChargePointMessageHandler["sendSignedFirmwareStatusNotification"]
  > {
    return this.handler.sendSignedFirmwareStatusNotification(status, requestId);
  }

  sendReservationStatusUpdate(
    reservationId: number,
    status: "Expired" | "Removed",
  ): void {
    this.handler.sendReservationStatusUpdate?.(reservationId, status);
  }

  sendNotifyEvent(
    events: Parameters<IChargePointMessageHandler["sendNotifyEvent"]>[0],
  ): ReturnType<IChargePointMessageHandler["sendNotifyEvent"]> {
    return this.handler.sendNotifyEvent(events);
  }

  queueNotifyEvent(
    events: Parameters<IChargePointMessageHandler["queueNotifyEvent"]>[0],
  ): ReturnType<IChargePointMessageHandler["queueNotifyEvent"]> {
    return this.handler.queueNotifyEvent(events);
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

  hasTransactionMessagesInFlight(): boolean {
    return this.handler.hasTransactionMessagesInFlight?.() ?? false;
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
