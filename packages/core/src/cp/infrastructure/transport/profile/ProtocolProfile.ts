import type { OcppVersion } from "../../../domain/types/OcppVersion";
import type { ProtocolTraits } from "../../../domain/protocol/ProtocolTraits";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Logger } from "../../../shared/Logger";
import type { IChargePointMessageHandler } from "../../../domain/transport/IChargePointMessageHandler";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import type { OcppSubprotocol } from "./subprotocols";

export interface ProtocolCodec {
  /** Warn-only outbound validation: warning string if invalid, else null. */
  outgoingWarning(action: string, payload: unknown): string | null;
}

export interface ProtocolProfile {
  readonly version: OcppVersion;
  readonly subprotocol: OcppSubprotocol;
  readonly codec: ProtocolCodec;
  /** Named version rules (ARCH-02); not read by any call site yet. */
  readonly traits: ProtocolTraits;
  createMessageHandler(
    chargePoint: ChargePoint,
    webSocket: OCPPWebSocket,
    logger: Logger,
  ): IChargePointMessageHandler;
}
